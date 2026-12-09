import { test, expect, signIn } from './fixtures'
import type { Response } from '@playwright/test'

/**
 * Customers directory: a row opens the customer pop-up (tiles and section counts from the API), the
 * row's pencil edits, a bill opens and "Duplicate" starts a pre-filled copy, and "New ticket" picks
 * the customer from a list with ticket counts, takes several issue-type chips, a visit mode and a
 * Google Maps link. Numbers come from the API, never hardcoded; the ticket made here is deleted.
 */

type Row = { id: string; name: string; phone?: string; tickets: number }
type Full = {
  customer: { id: string; name: string }
  docs: { id: string; number: string; type: string }[]
  payments: unknown[]
  services: unknown[]
  summary: { tickets: number; openTickets: number }
}

const path = (r: Response) => new URL(r.url()).pathname
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

test('Customers: the list opens the customer pop-up, Duplicate copies a bill, and a new ticket takes chips and a map link', async ({ page, problems }) => {
  void problems
  test.setTimeout(120_000)
  const authed = page.waitForRequest((r) => r.url().includes('/api/v1/') && !!r.headers().authorization)
  const list = page.waitForResponse((r) => path(r) === '/api/v1/customers' && r.ok())
  await signIn(page, 'admin@demo.local')
  await page.goto('/customers')
  const h = { headers: { authorization: (await authed).headers().authorization } }
  const api = async <T,>(url: string) => (await (await page.request.get(url, h)).json()).data as T
  let made: string | null = null

  try {
    const rows = (await (await list).json()).data as Row[]
    // A customer with a phone, tickets and at least one bill (the demo has several).
    let c: Row | undefined
    let full: Full | undefined
    for (const r of rows.filter((x) => x.phone && x.tickets > 0)) {
      const f = await api<Full>(`/api/v1/customers/${r.id}/full`)
      if (f.docs.length) {
        c = r
        full = f
        break
      }
    }
    expect(c, 'a demo customer with a phone, tickets and a bill').toBeTruthy()
    const cust = c!
    const data = full!
    const pop = page.getByRole('dialog', { name: cust.name, exact: true })

    await test.step('search by phone, then tapping the row opens the pop-up with the API’s totals and counts', async () => {
      await page.getByPlaceholder('Search name, company or phone…').fill(cust.phone!)
      const row = page.getByRole('row').filter({ hasText: cust.name }).first()
      await expect(row).toBeVisible()
      await expect(row.getByText(`${cust.tickets} ticket${cust.tickets === 1 ? '' : 's'}`)).toBeVisible()
      await row.getByText(cust.name, { exact: true }).click()
      await expect(pop).toBeVisible()
      await expect(page).toHaveURL(/\/customers(\?|$)/)
      await expect(pop.getByTestId('customer-tiles')).toContainText(`${data.summary.tickets} · ${data.summary.openTickets} open`)
      await expect(pop.getByRole('heading', { name: `Bills & quotations · ${data.docs.length}` })).toBeVisible()
      await expect(pop.getByRole('heading', { name: `Payments received · ${data.payments.length}` })).toBeVisible()
      await expect(pop.getByRole('heading', { name: `Services & jobs · ${data.services.length}` })).toBeVisible()
    })

    await test.step('a bill opens on top, and More → Duplicate starts a new one with its lines', async () => {
      const doc = data.docs.find((d) => d.type !== 'credit_note')!
      await pop.getByRole('button', { name: new RegExp(`^${esc(doc.number)}\\b`) }).click()
      const sheet = page.getByRole('dialog', { name: doc.number, exact: true })
      await expect(sheet).toBeVisible()
      await sheet.getByRole('button', { name: 'More' }).click()
      await page.getByRole('menuitem', { name: 'Duplicate' }).click()
      await expect(page).toHaveURL(new RegExp(`/billing/new\\?type=${esc(doc.type)}&copy=${doc.id}$`))
      await expect(page.getByText(`Copy of ${doc.number} · saved as a new`)).toBeVisible()
      await expect(sheet).toBeHidden()
      // Nothing is saved until Save: going back leaves no new document.
      await page.goto('/customers')
    })

    await test.step('the row’s pencil edits the customer without opening the pop-up', async () => {
      await page.getByPlaceholder('Search name, company or phone…').fill(cust.phone!)
      await page.getByRole('button', { name: `Edit ${cust.name}` }).click()
      const edit = page.getByRole('dialog', { name: 'Edit customer' })
      await expect(edit).toBeVisible()
      await expect(pop).toBeHidden()
      await edit.getByRole('button', { name: 'Cancel' }).click()
      await expect(edit).toBeHidden()
    })

    await test.step('New ticket: the customer is chosen in the list, chips pick the issue types, a map link pins the site', async () => {
      await page.getByRole('row').filter({ hasText: cust.name }).first().getByText(cust.name, { exact: true }).click()
      await expect(pop).toBeVisible()
      await pop.getByRole('button', { name: 'New ticket' }).click()
      const form = page.getByRole('dialog', { name: 'New service' })
      await expect(form).toBeVisible()
      await expect(form.getByRole('radio', { name: 'Existing customer' })).toHaveAttribute('aria-checked', 'true')
      const picked = form.getByRole('list', { name: 'Customers' }).getByRole('button', { pressed: true })
      await expect(picked).toContainText(cust.name)

      // Searching the list by phone shows the customer's ticket count from the API.
      const pick = page.waitForResponse((r) => path(r) === '/api/v1/customers/pick' && new URL(r.url()).searchParams.get('q') === cust.phone && r.ok())
      await form.getByRole('searchbox', { name: 'Search customers' }).fill(cust.phone!)
      const found = ((await (await pick).json()).data as (Row & { openTickets: number })[]).find((x) => x.id === cust.id)!
      await expect(picked).toContainText(`${found.tickets} ticket${found.tickets === 1 ? '' : 's'}`)

      const chips = form.getByRole('group', { name: /Issue type/ }).getByRole('button')
      expect(await chips.count()).toBeGreaterThanOrEqual(2)
      const types = [(await chips.nth(0).innerText()).trim(), (await chips.nth(1).innerText()).trim()]
      await chips.nth(0).click()
      await chips.nth(1).click()
      await expect(chips.nth(0)).toHaveAttribute('aria-pressed', 'true')
      await expect(chips.nth(1)).toHaveAttribute('aria-pressed', 'true')
      await form.getByRole('radio', { name: 'Carry-in' }).click()
      await form.getByRole('textbox', { name: 'Request details' }).fill('E2E: customer ticket from the customer pop-up')

      // A link that is not Google Maps is refused before anything is sent.
      const link = form.getByRole('textbox', { name: 'Google Maps link (optional)' })
      await link.fill('https://example.com/where')
      await form.getByRole('button', { name: 'Create service' }).click()
      await expect(form.getByText('Paste a Google Maps link', { exact: false })).toBeVisible()
      await link.fill('https://www.google.com/maps?q=13.0418,80.2341')

      const created = page.waitForResponse((r) => path(r) === '/api/v1/services' && r.request().method() === 'POST')
      await form.getByRole('button', { name: 'Create service' }).click()
      const res = await created
      expect(res.status()).toBe(201)
      made = ((await res.json()).data as { id: string }).id
      await expect(page).toHaveURL(new RegExp(`/services/${made}$`))
      const t = await api<{ issueType: string; visitMode: string; mapUrl: string; customerId: { id: string }; siteLocation: { lat: number; lng: number; source: string } }>(`/api/v1/services/${made}`)
      expect(t).toMatchObject({ issueType: types.join(', '), visitMode: 'carry_in', mapUrl: 'https://www.google.com/maps?q=13.0418,80.2341', customerId: { id: cust.id } })
      expect(t.siteLocation).toMatchObject({ lat: 13.0418, lng: 80.2341, source: 'link' })
    })
  } finally {
    // Leave the ticket's page before it is deleted, so nothing on screen asks for it again.
    await page.goto('/customers').catch(() => undefined)
    if (made) expect((await page.request.delete(`/api/v1/services/${made}`, h)).status()).toBe(204)
  }
})
