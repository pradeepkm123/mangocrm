import { test, expect, signIn, openTodo } from './fixtures'

test.describe('admin', () => {
  test.beforeEach(async ({ page }) => signIn(page, 'admin@demo.local'))

  test('every module page loads without errors', async ({ page, problems }) => {
    const pages: [string, RegExp][] = [
      ['/dashboard', /(Hi|Good (morning|afternoon|evening)), .+! What are your plans for today\?/], // MangoFlo Guide greets by the time of day once today's plan loads
      ['/todo', /Here’s your day|Looking back|Plan ahead/],
      ['/leads', /Leads/],
      ['/customers', /Customers/],
      ['/services', /Service/],
      ['/billing', /Billing|Quotations|Invoices/],
      ['/payments', /Accounts & timeline|Payments received/], // timeline with GST billing on, the payments list without
      ['/team', /Team/],
      ['/reports', /Staff report/],
      ['/settings', /Settings/],
      ['/audit', /Audit log/],
      ['/profile', /Profile/],
    ]
    for (const [path, heading] of pages) {
      if (path === '/todo') await openTodo(page) // closes yesterday's champions, which open on arrival
      else await page.goto(path)
      await expect(page.getByRole('heading', { level: 1 }).first()).toHaveText(heading)
    }
    expect(problems).toEqual([])
  })

  test('dashboard numbers come from the API', async ({ page }) => {
    // The overview itself, not /dashboard/service-desk which the page also loads.
    const res = page.waitForResponse((r) => /\/api\/v1\/dashboard(\?|$)/.test(r.url()) && r.ok())
    await page.goto('/dashboard')
    const body = await (await res).json()
    const tile = page.getByRole('button', { name: /^New leads/ })
    await expect(tile).toHaveText(`New leads${body.data.leads.created}${body.data.leads.total} total`)
  })

  test('create a lead, open it and add a note', async ({ page }) => {
    const name = `E2E ${Date.now().toString(36)}`
    await page.goto('/leads')
    await page.getByRole('button', { name: 'New lead' }).click()
    await page.getByPlaceholder('First name').fill(name)
    await page.getByLabel('Expected value (₹)').fill('25000')
    await page.getByRole('button', { name: 'Create lead' }).click()
    await expect(page.getByText(/Lead #\d+ created/)).toBeVisible()
    // A new lead opens straight away; it is also findable from the list
    await expect(page).toHaveURL(/\/leads\/[a-f0-9]{24}$/)
    await expect(page.getByRole('heading', { level: 1 })).toContainText(name)
    const lead = new URL(page.url()).pathname
    await page.getByPlaceholder(/Add a note/).fill('Customer asked for a call back on Monday')
    await page.getByRole('button', { name: 'Add', exact: true }).click()
    await expect(page.getByText('Customer asked for a call back on Monday')).toBeVisible()
    await page.goto('/leads')
    await page.getByPlaceholder(/Search name/).fill(name)
    await expect(page.getByRole('row', { name: new RegExp(name) })).toBeVisible()
    await expect(page.locator('tbody tr')).toHaveCount(1)
    // Archive it again so the demo data is left as it was.
    await page.goto(lead)
    await page.getByRole('button', { name: 'Archive lead' }).click()
    await page.getByRole('button', { name: 'Archive', exact: true }).click()
    await expect(page).toHaveURL(/\/leads$/)
  })

  test('deep links survive a full reload', async ({ page }) => {
    await page.goto('/billing?tab=invoice') // /billing opens on the Overview
    await page.locator('tbody tr').first().click()
    await expect(page).toHaveURL(/\/billing\/[a-f0-9]{24}$/)
    const url = page.url()
    await page.reload()
    await expect(page).toHaveURL(url)
    await expect(page.getByRole('button', { name: /Print/ })).toBeVisible()
  })
})

test.describe('role-based access', () => {
  test('a technician cannot see or open leads and billing', async ({ page }) => {
    await signIn(page, 'tech@demo.local')
    const nav = page.getByRole('navigation').first()
    await expect(nav.getByRole('link', { name: 'Services' })).toBeVisible()
    await expect(nav.getByRole('link', { name: 'Leads' })).toHaveCount(0)
    await expect(nav.getByRole('link', { name: 'Billing' })).toHaveCount(0)
    await page.goto('/leads')
    await expect(page.getByText('You don’t have access to this page')).toBeVisible()
    const api = await page.request.get('/api/v1/leads')
    expect(api.status()).toBe(401) // no bearer token on a raw request: the API, not the UI, is the gate
  })

  test('a sales executive only sees their own leads', async ({ page }) => {
    await signIn(page, 'sales@demo.local')
    const res = page.waitForResponse((r) => /\/api\/v1\/leads\?/.test(r.url()) && r.ok())
    await page.goto('/leads')
    const body = await (await res).json()
    const me = body.data.map((l: { assigneeId?: { name?: string } }) => l.assigneeId?.name)
    expect(new Set(me)).toEqual(new Set(['Rahul Verma']))
  })

  test('signed-out visitors are sent to the login page', async ({ page }) => {
    await page.goto('/dashboard')
    await expect(page).toHaveURL(/\/login/)
  })
})
