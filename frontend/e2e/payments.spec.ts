import { readFile } from 'node:fs/promises'
import { test, expect, signIn } from './fixtures'
import type { Page, Response } from '@playwright/test'

/**
 * Payments → Accounts & timeline. Balances and totals are read from the API responses the page
 * loaded, never hardcoded. The only change it makes is one "Money in" entry it records itself and
 * deletes again at the end; "Set account" is opened and cancelled, so the demo data stays as it was.
 */

type Account = { id: string; name: string; active: boolean; balance: number }
type Accounts = { accounts: Account[]; total: number; unassigned: { n: number; nOut?: number } }
type Totals = { in: number; out: number; net: number }
type Row = { id: string; source: string; links: { kind: string; id: string; label: string }[]; party: { kind: string; id: string | null; name: string } | null }
type Timeline = { data: Row[]; meta: { from: string; to: string; total: number; totals: Totals } }

const isTimeline = (r: Response) => r.url().includes('/api/v1/billing/timeline?') && r.request().method() === 'GET' && r.ok()
const digits = (paise: number) => (paise / 100).toFixed(2) // "995576.80", compared with the card text without ₹ and commas
const plain = async (page: Page, name: RegExp) => ((await page.getByRole('button', { name }).first().textContent()) || '').replace(/[₹,\s]/g, '')
const istToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())

test('Payments: balances per account, a timeline of money in and out, filters, search, money in, set account and CSV', async ({ page, problems }) => {
  void problems
  const authed = page.waitForRequest((r) => r.url().includes('/api/v1/') && !!r.headers().authorization)
  await signIn(page, 'admin@demo.local')
  const authorization = (await authed).headers().authorization
  const party = `E2E capital ${Date.now()}`
  let entryId: string | null = null
  let accounts: Accounts

  try {
    await test.step('opens on this month with a card per account, and footer totals from the same list', async () => {
      const acc = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/billing/accounts' && r.ok())
      const tl = page.waitForResponse(isTimeline)
      await page.goto('/payments')
      await expect(page.getByRole('heading', { name: 'Accounts & timeline' })).toBeVisible()
      accounts = (await (await acc).json()).data as Accounts
      const first = (await (await tl).json()) as Timeline
      expect(first.meta.from).toBe(`${istToday().slice(0, 7)}-01`)
      await expect(page.getByLabel('From', { exact: true })).toHaveValue(first.meta.from)
      await expect(page.getByRole('button', { name: 'This month' })).toHaveAttribute('aria-pressed', 'true')
      expect(await plain(page, /^Total available funds/)).toContain(digits(accounts.total))
      for (const a of accounts.accounts.filter((x) => x.active)) expect(await plain(page, new RegExp(`^${a.name.replace(/[()]/g, '\\$&')}`))).toContain(digits(a.balance))
      const t = first.meta.totals
      const footer = async (label: string) => ((await page.getByText(label, { exact: true }).locator('xpath=ancestor::div[1]').textContent()) || '').replace(/[₹,\s]/g, '')
      expect(await footer('You received')).toContain(digits(t.in))
      expect(await footer('You gave')).toContain(digits(t.out))
    })

    await test.step('Money in records an entry that the search finds, as received, under its account', async () => {
      await page.getByRole('button', { name: 'Money in' }).click()
      const dialog = page.getByRole('dialog', { name: 'Money in' })
      await dialog.getByLabel('Amount (₹)').fill('1234.5')
      await dialog.getByLabel('Received from').fill(party)
      const posted = page.waitForResponse((r) => r.url().endsWith('/api/v1/billing/account-entries') && r.request().method() === 'POST')
      await dialog.getByRole('button', { name: 'Save' }).click()
      const res = await posted
      expect(res.status()).toBe(201)
      const entry = (await res.json()).data as { id: string; accountId: string }
      entryId = entry.id
      await expect(dialog).toBeHidden()

      const found = page.waitForResponse((r) => isTimeline(r) && r.url().includes('q=E2E'))
      await page.getByRole('searchbox', { name: /Search payment/ }).fill(party)
      const list = (await (await found).json()) as Timeline
      expect(list.data.map((r) => r.id)).toEqual([entry.id])
      const row = page.getByRole('row').filter({ hasText: party })
      await expect(row).toContainText('1,234.50')
      await expect(row).toContainText('Money in')

      // Received keeps it, Paid out drops it.
      await page.getByRole('radio', { name: /Paid out/ }).click()
      await expect(page.getByText('Nothing matches your search')).toBeVisible()
      await page.getByRole('radio', { name: /Received/ }).click()
      await expect(row).toBeVisible()
      await page.getByRole('radio', { name: 'All' }).click()

      // Its account's card narrows the list to that account; the × shows every account again.
      const name = accounts.accounts.find((a) => a.id === entry.accountId)!.name
      const narrowed = page.waitForResponse((r) => isTimeline(r) && r.url().includes(`accountId=${entry.accountId}`))
      await page.getByRole('button', { name: new RegExp(`^${name.replace(/[()]/g, '\\$&')}`) }).click()
      await narrowed
      await expect(page.getByText(`Showing only ${name}`)).toBeVisible()
      await expect(row).toBeVisible()
      await page.getByRole('button', { name: `Show all accounts, not only ${name}` }).click()
      await expect(page.getByText(`Showing only ${name}`)).toBeHidden()
    })

    await test.step('Export CSV downloads the rows on screen', async () => {
      const download = page.waitForEvent('download')
      await page.getByRole('button', { name: 'Export CSV' }).click()
      const file = await download
      expect(file.suggestedFilename()).toMatch(/^money-\d{4}-\d{2}-\d{2}-to-\d{4}-\d{2}-\d{2}\.csv$/)
      const csv = (await readFile((await file.path())!, 'utf8')).replace(/^﻿/, '').split('\r\n')
      expect(csv[0]).toBe('Date,Time,Direction,Amount,Mode,Linked,Party,Reference,Note,Account,To account,By')
      expect(csv).toHaveLength(2)
      expect(csv[1]).toContain(`,Received,1234.50,`)
      expect(csv[1]).toContain(party)
    })

    await test.step('a linked invoice, a customer and a ticket open in place, over the timeline', async () => {
      // In January "This year" is the range "This month" already shows (1 Jan to today), so the click changes nothing and clearing the search is
      // answered from the page's cache (20 s) without any request: a wait for a response would hang. Read the same page of the list from the API.
      await page.getByRole('button', { name: 'This year' }).click()
      await page.getByRole('searchbox', { name: /Search payment/ }).fill('')
      const today = istToday()
      const listed = await page.request.get(`/api/v1/billing/timeline?from=${today.slice(0, 4)}-01-01&to=${today}&page=1&limit=25`, { headers: { authorization } })
      expect(listed.ok()).toBe(true)
      const rows = ((await listed.json()) as Timeline).data
      const open = async (name: string, title: string | RegExp) => {
        await page.getByRole('main').getByRole('button', { name, exact: true }).first().click()
        const sheet = page.getByRole('dialog', { name: title })
        await expect(sheet).toBeVisible()
        await page.keyboard.press('Escape')
        await expect(sheet).toBeHidden()
      }
      const doc = rows.flatMap((r) => r.links).find((l) => l.kind === 'doc')
      if (doc) await open(doc.label, doc.label)
      const customer = rows.find((r) => r.party?.kind === 'customer')?.party
      if (customer) await open(customer.name, customer.name)
      const ticket = rows.flatMap((r) => r.links).find((l) => l.kind === 'ticket')
      if (ticket) await open(ticket.label, ticket.label)
      expect(doc || customer || ticket, 'this year has linked payments to open').toBeTruthy()
    })

    await test.step('money saved without an account is listed under "No account chosen" with "Set account"', async () => {
      if (!(accounts.unassigned.n + (accounts.unassigned.nOut || 0))) return // every payment already has an account
      const unfiled = page.waitForResponse((r) => isTimeline(r) && r.url().includes('accountId=none'))
      await page.getByRole('button', { name: /^No account chosen/ }).click()
      await unfiled
      await expect(page.getByText('Showing only No account chosen')).toBeVisible()
      // The seeded one may be older than this month, and in January (or early in the year) older than this year too: start the list a year back.
      await page.getByLabel('From', { exact: true }).fill(`${Number(istToday().slice(0, 4)) - 1}-01-01`)
      const set = page.getByRole('button', { name: 'Set account' }).first()
      await set.click()
      const dialog = page.getByRole('dialog', { name: 'Set account' })
      await expect(dialog.getByLabel('Account')).not.toHaveValue('')
      await dialog.getByRole('button', { name: 'Cancel' }).click()
      await expect(dialog).toBeHidden()
    })
  } finally {
    if (entryId) expect((await page.request.delete(`/api/v1/billing/account-entries/${entryId}`, { headers: { authorization } })).status()).toBe(204)
  }
})
