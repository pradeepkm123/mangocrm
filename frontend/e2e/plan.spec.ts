import { test, expect } from './fixtures'

// The platform owner's login (backend SUPERADMIN_EMAIL / SUPERADMIN_PASSWORD). Without it the owner half is skipped.
const OWNER_EMAIL = process.env.E2E_OWNER_EMAIL || ''
const OWNER_PASSWORD = process.env.E2E_OWNER_PASSWORD || ''

test.describe('plan & billing', () => {
  test('a new organization starts a trial, asks to renew, and gets a paid plan with an invoice', async ({ page, browser, problems }) => {
    void problems
    test.skip(!OWNER_EMAIL || !OWNER_PASSWORD, 'Set E2E_OWNER_EMAIL and E2E_OWNER_PASSWORD to the platform owner login')
    const org = `E2E Plan ${Date.now() % 1e6}`
    // Self sign-up and plans & billing are off unless the platform owner turns them on: turn both
    // on for this run, then put them back.
    const login = await page.request.post('/api/v1/auth/login', { data: { email: OWNER_EMAIL, password: OWNER_PASSWORD } })
    const ownerAuth = { authorization: `Bearer ${(await login.json()).data.accessToken}` }
    const config = async (data?: object) => (await (data ? page.request.put('/api/v1/platform/plan-config', { headers: ownerAuth, data }) : page.request.get('/api/v1/platform/plan-config', { headers: ownerAuth }))).json()
    const was = (await config()).data as { selfSignup: boolean; plans: boolean }
    await config({ selfSignup: true, plans: true })
    try {
      await page.goto('/register')
      await page.getByLabel('Business name').fill(org)
      await page.getByLabel('Your name').fill('Plan Tester')
      await page.getByLabel('Work email').fill(`plan-${Date.now()}@example.com`)
      await page.getByLabel('Password').and(page.locator('input')).fill('Passw0rd!e2e')
      await page.getByRole('button', { name: 'Create organization' }).click()
      await expect(page).toHaveURL(/dashboard/)

      // Trial strip, then the renewal dialog with a server-priced summary.
      const strip = page.getByRole('status').filter({ hasText: 'Free trial' })
      await expect(strip).toContainText('days left')
      await strip.getByRole('link', { name: 'Choose plan' }).click()
      const dialog = page.getByRole('dialog', { name: 'Choose your plan' })
      await expect(dialog).toBeVisible()
      await dialog.getByLabel('Users').fill('3')
      await dialog.getByLabel('Pay for').selectOption('3')
      await expect(dialog.getByText(/3 users × ₹\d/)).toBeVisible()
      await dialog.getByRole('button', { name: 'Send renewal request' }).click()
      await expect(dialog).toBeHidden()
      await expect(page.getByText('Renewal requested')).toBeVisible()

      // The platform owner records the payment.
      const ownerCtx = await browser.newContext()
      const owner = await ownerCtx.newPage()
      await owner.goto('/login')
      await owner.getByLabel('Email').fill(OWNER_EMAIL)
      await owner.getByLabel('Password').and(owner.locator('input')).fill(OWNER_PASSWORD)
      await owner.getByRole('button', { name: /sign in/i }).click()
      await expect(owner).not.toHaveURL(/\/login/)
      await owner.getByRole('link', { name: 'Companies' }).click()
      const row = owner.locator('li', { hasText: org })
      await row.getByRole('button', { name: 'Record payment' }).click()
      const rec = owner.getByRole('dialog')
      await expect(rec.getByLabel(/Amount received/)).not.toHaveValue('')
      await rec.getByLabel('Reference').fill('E2E-UTR-1')
      await rec.getByRole('button', { name: 'Record and extend' }).click()
      await expect(rec).toBeHidden()
      await ownerCtx.close()

      // Back in the organization: paid plan, invoice available.
      await page.reload()
      await expect(page.getByRole('heading', { name: 'Paid plan' })).toBeVisible()
      await expect(page.getByText(/Paid till/)).toBeVisible()
      await page.getByRole('link', { name: 'View' }).first().click()
      await expect(page.getByText('CRM subscription — Whole CRM')).toBeVisible()
      await expect(page.getByText('Total paid')).toBeVisible()
    } finally {
      await config({ selfSignup: was.selfSignup, plans: was.plans })
    }
  })
})
