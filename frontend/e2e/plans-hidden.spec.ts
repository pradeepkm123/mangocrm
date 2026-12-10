import { test, expect, signIn } from './fixtures'

/**
 * The CRM runs one company for now: plans & billing are off on the platform (the default), so the
 * company's admin meets no Plan & billing page, trial strip, plan card or plan link, and has the
 * whole CRM. The platform owner turns plans on under Companies → Sign-up & plans when selling
 * starts; plan.spec covers that half.
 */
test('a company admin sees no Plan & billing while plans are off', async ({ page, problems }) => {
  void problems
  const login = page.waitForResponse((r) => r.url().endsWith('/api/v1/auth/login') && r.ok())
  const me = page.waitForResponse((r) => r.url().endsWith('/api/v1/auth/me') && r.ok())
  await signIn(page, 'admin@demo.local')
  const auth = { authorization: `Bearer ${(await (await login).json()).data.accessToken}` }
  const profile = (await (await me).json()).data
  expect(profile.plans, 'plans & billing should be off on this platform').toBe(false)
  expect(profile.subscription.kind).toBe('unlimited')

  // No trial strip or "Choose your plan" card on the dashboard, and no menu entry.
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  await expect(page.getByRole('status').filter({ hasText: /Free trial|Your plan/ })).toHaveCount(0)
  await expect(page.getByText('Choose your plan')).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Plan & billing' })).toHaveCount(0)

  // Settings has no plan line, and an old link to the plan page goes home.
  await page.goto('/settings')
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible()
  await expect(page.getByText('Company details, GST, branches, lists and backups')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Plan & billing' })).toHaveCount(0)
  await page.goto('/plan')
  await expect(page).not.toHaveURL(/\/plan/)

  // The server agrees: the plan API is gone.
  expect((await page.request.get('/api/v1/subscription', { headers: auth })).status()).toBe(404)
})

// The platform owner's login (backend SUPERADMIN_EMAIL / SUPERADMIN_PASSWORD). Without it this half is skipped.
const OWNER_EMAIL = process.env.E2E_OWNER_EMAIL || ''
const OWNER_PASSWORD = process.env.E2E_OWNER_PASSWORD || ''

test('the platform owner sees no plan column, and the plans switch holds the prices', async ({ page, problems }) => {
  void problems
  test.skip(!OWNER_EMAIL || !OWNER_PASSWORD, 'Set E2E_OWNER_EMAIL and E2E_OWNER_PASSWORD to the platform owner login')
  await page.goto('/login')
  await page.getByLabel('Email').fill(OWNER_EMAIL)
  await page.getByLabel('Password').and(page.locator('input')).fill(OWNER_PASSWORD)
  await page.getByRole('button', { name: /sign in/i }).click()
  await expect(page).not.toHaveURL(/\/login/)
  await page.getByRole('link', { name: 'Companies' }).click()
  await expect(page.getByText('Every company on the platform — users and status.')).toBeVisible()
  await expect(page.getByRole('columnheader', { name: 'Users' })).toBeVisible()
  await expect(page.getByRole('columnheader', { name: 'Plan' })).toHaveCount(0)
  await expect(page.getByText('Paid companies')).toHaveCount(0)

  // The switch is off, so prices and the invoice seller stay out of the way until it is turned on.
  await page.getByRole('button', { name: 'Sign-up & plans' }).click()
  const sheet = page.getByRole('dialog', { name: 'Sign-up & plans' })
  const selling = sheet.getByRole('switch', { name: /Sell plans to companies/ })
  await expect(selling).toHaveAttribute('aria-checked', 'false')
  await expect(sheet.getByLabel('Whole CRM (₹)')).toHaveCount(0)
  await selling.click()
  await expect(sheet.getByLabel('Whole CRM (₹)')).toBeVisible()
  await expect(sheet.getByText('Seller on invoices')).toBeVisible()
  // Closed without saving: plans stay off.
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()
})
