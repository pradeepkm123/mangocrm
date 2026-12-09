import { test, expect, signIn } from './fixtures'
import type { APIRequestContext, Page, Response } from '@playwright/test'

/**
 * Service Flow: status cards, list and pipeline, the engineers pop-up and the office billing stage.
 * Numbers are read from the API responses the page loaded, never hardcoded. Tickets this spec makes
 * for itself (one to assign, one to bill) are deleted at the end, so the demo data stays as it was.
 */

type Counts = Record<string, number>
type Stage = { key: string; label: string; count: number; items: { id: string; ticketNo: number }[] }
type Engineer = { id: string; name: string; state: 'free' | 'busy' | 'away'; jobs: unknown[] }
type Board = { engineers: Engineer[]; counts: { free: number; busy: number; away: number; all: number } }

const path = (r: Response) => new URL(r.url()).pathname
const isCounts = (r: Response) => path(r) === '/api/v1/services/counts' && r.ok()
const CARD_KEYS: [string, string][] = [
  ['all', 'All'], ['unassigned', 'Not assigned'], ['new', 'New'], ['assigned', 'Assigned'], ['in_progress', 'On-process'],
  ['pending', 'Pending'], ['billing', 'Billing'], ['payment', 'Payment'], ['resolved', 'Resolved'], ['cancelled', 'Cancelled'],
]
const card = (page: Page, label: string) => page.locator('.stat-tab').filter({ has: page.locator('small', { hasText: new RegExp(`^${label}$`) }) })

async function newTicket(req: APIRequestContext, authorization: string, data: Record<string, unknown>) {
  const r = await req.post('/api/v1/services', { headers: { authorization }, data: { customer: { name: `E2E Flow ${Date.now()}`, phone: `9${String(Date.now()).slice(-9)}` }, issueType: 'Repair', ...data } })
  expect(r.status()).toBe(201)
  return (await r.json()).data as { id: string; ticketNo: number }
}

test('Service Flow: cards from the API, list and pipeline, search, engineers and assigning', async ({ page, problems }) => {
  void problems
  test.setTimeout(90_000)
  const authed = page.waitForRequest((r) => r.url().includes('/api/v1/') && !!r.headers().authorization)
  await signIn(page, 'admin@demo.local')
  const authorization = (await authed).headers().authorization
  let made: { id: string; ticketNo: number } | null = null

  try {
    let counts: Counts = {}
    let board: Board = { engineers: [], counts: { free: 0, busy: 0, away: 0, all: 0 } }
    await test.step('each status card shows the count the API returned for this month', async () => {
      const res = page.waitForResponse(isCounts)
      const eng = page.waitForResponse((r) => path(r) === '/api/v1/crew/engineers' && r.ok())
      await page.goto('/services')
      await expect(page.getByRole('heading', { name: 'Service Flow' })).toBeVisible()
      counts = (await (await res).json()).data as Counts
      expect(new URL((await res).url()).searchParams.get('period')).toBe('month')
      for (const [key, label] of CARD_KEYS) await expect(card(page, label).locator('b')).toHaveText(String(counts[key]))
      board = (await (await eng).json()).data as Board
      await expect(card(page, 'Free engineers').locator('b')).toHaveText(String(board.counts.free))
      // The list shows the first page of "All".
      await expect(page.getByTestId('ticket-card')).toHaveCount(Math.min(counts.all, 24))
    })

    await test.step('a card filters the list to its stage', async () => {
      for (const [key, label] of [['billing', 'Billing'], ['payment', 'Payment']] as const) {
        const list = page.waitForResponse((r) => path(r) === '/api/v1/services' && new URL(r.url()).searchParams.get('tab') === key && r.ok())
        await card(page, label).click()
        const rows = ((await (await list).json()).data as unknown[]).length
        expect(rows).toBe(Math.min(counts[key], 24))
        await expect(page.getByTestId('ticket-card')).toHaveCount(rows)
        if (rows) await expect(page.locator(`[data-testid="ticket-card"]:not([data-stage="${key}"])`)).toHaveCount(0)
        await expect(card(page, label)).toHaveAttribute('data-on', 'true')
      }
    })

    await test.step('the pipeline has one column per stage with the same numbers', async () => {
      const res = page.waitForResponse((r) => path(r) === '/api/v1/services/pipeline' && r.ok())
      await page.getByRole('radio', { name: 'Pipeline' }).click()
      const stages = ((await (await res).json()).data.stages) as Stage[]
      expect(stages.map((s) => s.key)).toEqual(['new', 'assigned', 'in_progress', 'pending', 'billing', 'payment', 'resolved', 'cancelled'])
      for (const s of stages) {
        expect(s.count).toBe(counts[s.key])
        const col = page.getByRole('region', { name: `${s.label}: ${s.count}` })
        await expect(col).toBeVisible()
        await expect(col.getByTestId('ticket-card')).toHaveCount(s.items.length)
      }
      await page.getByRole('radio', { name: 'List' }).click()
    })

    await test.step('search by ticket number finds a ticket made for this test, unassigned', async () => {
      made = await newTicket(page.request, authorization, { description: 'E2E: assign me from the engineers pop-up' })
      await card(page, 'All').click()
      const res = page.waitForResponse((r) => path(r) === '/api/v1/services' && new URL(r.url()).searchParams.get('q') === `#${made!.ticketNo}` && r.ok())
      await page.getByLabel('Search tickets').fill(`#${made.ticketNo}`)
      await res
      const found = page.getByTestId('ticket-card')
      await expect(found).toHaveCount(1)
      await expect(found).toContainText(`#${made.ticketNo}`)
      await expect(found.getByRole('button', { name: /Unassigned · tap to assign/ })).toBeVisible()
      await page.getByLabel('Search tickets').fill('')
    })

    await test.step('the engineers pop-up groups people and assigns a not-assigned ticket', async () => {
      // The pop-up shows the board the page already loaded (the "Free engineers" card's number).
      await card(page, 'Free engineers').click()
      const dialog = page.getByRole('dialog', { name: 'Service engineers' })
      await expect(dialog).toBeVisible()
      await expect(dialog.getByRole('radio', { name: `Free now ${board.counts.free}` })).toBeChecked()
      await dialog.getByRole('radio', { name: /All engineers/ }).click()
      await expect(dialog.getByTestId('engineer-row')).toHaveCount(board.counts.all)
      for (const st of ['free', 'busy', 'away'] as const) {
        await expect(dialog.locator(`[data-testid="engineer-row"][data-state="${st}"]`)).toHaveCount(board.counts[st])
      }
      // Assign to the least busy engineer who is not away; a busy one gets the open-jobs warning.
      const who = board.engineers.find((e) => e.state === 'free') || board.engineers.find((e) => e.state === 'busy')!
      const row = dialog.getByTestId('engineer-row').filter({ hasText: who.name })
      await row.getByRole('button', { name: 'Assign' }).click()
      const picker = page.getByRole('dialog', { name: `Assign to ${who.name}` })
      await expect(picker).toBeVisible()
      if (who.jobs.length) await expect(picker.getByRole('status')).toContainText(`already has ${who.jobs.length} open job`)
      const item = picker.getByRole('listitem').filter({ hasText: `#${made!.ticketNo}` })
      const assigned = page.waitForResponse((r) => path(r) === `/api/v1/services/${made!.id}/assign` && r.request().method() === 'POST')
      await item.getByRole('button', { name: 'Assign' }).click()
      expect((await assigned).status()).toBe(200)
      await expect(page.getByText(`#${made!.ticketNo} assigned to ${who.name}`)).toBeVisible()
      const t = (await (await page.request.get(`/api/v1/services/${made!.id}`, { headers: { authorization } })).json()).data
      expect(t.technicianId.id).toBe(who.id)
      expect(t.status).toBe('Assigned')
    })
  } finally {
    if (made) expect((await page.request.delete(`/api/v1/services/${(made as { id: string }).id}`, { headers: { authorization } })).status()).toBe(204)
  }
})

test('Office billing: work done goes to Billing, the quotation becomes a bill and the ticket moves to Payment', async ({ page, problems }) => {
  void problems
  const authed = page.waitForRequest((r) => r.url().includes('/api/v1/') && !!r.headers().authorization)
  await signIn(page, 'admin@demo.local')
  const authorization = (await authed).headers().authorization
  const h = { headers: { authorization } }
  let made: { id: string; ticketNo: number } | null = null

  try {
    await test.step('work done with office billing puts the ticket in the Billing stage', async () => {
      const techs = (await (await page.request.get('/api/v1/services/technicians', h)).json()).data as { id: string }[]
      made = await newTicket(page.request, authorization, { technicianId: techs[0].id, charges: 500, description: 'E2E: office billing' })
      expect((await page.request.post(`/api/v1/services/${made.id}/start`, { ...h, data: {} })).status()).toBe(200)
      const done = await page.request.post(`/api/v1/services/${made.id}/done`, { ...h, data: { resolution: 'E2E work done', billing: 'office' } })
      expect((await done.json()).data.status).toBe('Awaiting Payment')

      await page.goto(`/services?tab=billing&q=%23${made.ticketNo}`)
      const found = page.getByTestId('ticket-card')
      await expect(found).toHaveCount(1)
      await expect(found).toHaveAttribute('data-stage', 'billing')
      await expect(found).toContainText('Office billing')
    })

    await test.step('the office edits the quotation, saves it and converts it to a bill', async () => {
      await page.getByTestId('ticket-card').getByRole('button', { name: new RegExp(`Ticket #${made!.ticketNo}`) }).click()
      const sheet = page.getByRole('dialog').filter({ hasText: `Ticket #${made!.ticketNo}` })
      const bill = sheet.getByRole('region', { name: 'Bill & quotation' })
      await expect(bill.getByText('Waiting for the office bill')).toBeVisible()
      // Starts from the ticket's charges: one line of ₹500.
      await expect(bill.getByLabel('Line 1 rate in rupees, GST included')).toHaveValue('500')
      await bill.getByRole('button', { name: 'Add line' }).click()
      await bill.getByLabel('Line 2 item').fill('Power adaptor 12V 2A')
      await bill.getByLabel('Line 2 quantity').fill('2')
      await bill.getByLabel('Line 2 rate in rupees, GST included').fill('350')
      await expect(bill.getByText('₹1,200.00').last()).toBeVisible()

      const saved = page.waitForResponse((r) => path(r) === `/api/v1/services/${made!.id}/quote` && r.request().method() === 'PUT')
      await bill.getByRole('button', { name: 'Save quotation' }).click()
      expect((await saved).status()).toBe(200)
      await expect(bill.getByText(/^Saved by /)).toBeVisible()

      const made2 = page.waitForResponse((r) => path(r) === `/api/v1/services/${made!.id}/bill` && r.request().method() === 'POST')
      await bill.getByRole('button', { name: 'Convert to bill' }).click()
      await page.getByRole('dialog', { name: /Make the bill for ₹1,200.00/ }).getByRole('button', { name: 'Convert to bill' }).click()
      const res = await made2
      expect(res.status()).toBe(201)
      const { bill: b } = (await res.json()).data as { bill: { no: number; total: number } }
      expect(b.total).toBe(120000)
      await expect(bill.getByText(`Bill #${b.no}`)).toBeVisible()
      await expect(bill.getByRole('link', { name: 'Print bill' })).toHaveAttribute('href', `/services/${made!.id}/print?doc=bill`)
      // Charges follow the bill and are locked.
      const tiles = sheet.getByTestId('payment-tiles')
      await expect(tiles).toContainText('₹1,200')
      await expect(sheet.getByRole('button', { name: 'Extra charge' })).toHaveCount(0)
      await page.keyboard.press('Escape')
    })

    await test.step('the ticket now sits in Payment, not Billing', async () => {
      await page.goto(`/services?tab=payment&q=%23${made!.ticketNo}`)
      await expect(page.getByTestId('ticket-card')).toHaveAttribute('data-stage', 'payment')
      await expect(page.getByTestId('ticket-card')).toContainText('Due ₹1,200')
      const t = (await (await page.request.get(`/api/v1/services/${made!.id}`, h)).json()).data
      expect(t).toMatchObject({ charges: 120000, status: 'Awaiting Payment' })
    })

    await test.step('the bill prints with its lines', async () => {
      await page.goto(`/services/${made!.id}/print?doc=bill`)
      await expect(page.getByRole('heading', { name: /^Bill #\d+$/ })).toBeVisible()
      await expect(page.getByRole('cell', { name: 'Power adaptor 12V 2A' })).toBeVisible()
    })
  } finally {
    if (made) expect((await page.request.delete(`/api/v1/services/${(made as { id: string }).id}`, h)).status()).toBe(204)
  }
})
