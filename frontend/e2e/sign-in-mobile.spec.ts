import { test, expect } from './fixtures'

/**
 * Sign-in on a phone: the violet header with the logo, the form on a sheet over its foot, fields
 * that are easy to tap and do not zoom, a show-password button, and no self sign-up — accounts come
 * from the Super Admin (the platform's sign-up switch is off unless the platform owner opens it).
 */
test.describe('sign-in on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test('the header, the sheet, the fields and the show-password button', async ({ page, problems }) => {
    void problems
    await page.goto('/login')
    const main = page.locator('main')
    await expect(main.getByText('MangoFlo', { exact: true })).toBeVisible()
    await expect(main.getByText('Smarter CRM. Stronger Business.')).toBeVisible()
    await expect(main.getByText('Everything your team does, in one place.')).toBeVisible()
    await expect(page.locator('aside')).toBeHidden() // the wide-screen panel
    await expect(page.getByRole('heading', { level: 1, name: 'Welcome back.' })).toBeVisible()

    // The sheet rides over the header's rounded foot, and nothing scrolls sideways.
    const hero = (await main.locator('section').boundingBox())!
    const sheet = (await page.getByRole('heading', { level: 1 }).locator('..').boundingBox())!
    expect(sheet.y).toBeLessThan(hero.y + hero.height)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)

    // Tall fields with 16px text, so phones do not zoom in on focus.
    const email = page.getByLabel('Email')
    expect(await email.evaluate((el) => [el.getBoundingClientRect().height, getComputedStyle(el).fontSize])).toEqual([48, '16px'])

    const password = page.getByLabel('Password').and(page.locator('input'))
    await password.fill('not-a-real-password')
    const show = page.getByRole('button', { name: 'Show password' })
    await expect(password).toHaveAttribute('type', 'password')
    await show.click()
    await expect(password).toHaveAttribute('type', 'text')
    await expect(show).toHaveAttribute('aria-pressed', 'true')
    await show.click()
    await expect(password).toHaveAttribute('type', 'password')
  })

  test('no self sign-up: the Super Admin creates accounts', async ({ page, problems }) => {
    void problems
    const options = await (await page.request.get('/api/v1/auth/options')).json()
    expect(options.data.selfSignup).toBe(false)

    await page.goto('/login')
    await expect(page.getByText('Your Super Admin creates it')).toBeVisible()
    await expect(page.getByRole('link', { name: 'Create an organization' })).toHaveCount(0)

    // Going to the old address explains instead of showing the form; the server refuses it too.
    await page.goto('/register')
    await expect(page.getByRole('heading', { level: 1, name: 'Accounts come from your Super Admin' })).toBeVisible()
    await expect(page.getByLabel('Business name')).toHaveCount(0)
    const r = await page.request.post('/api/v1/auth/register', { data: {} })
    expect(r.status()).toBe(403)
    expect((await r.json()).error.code).toBe('SIGNUP_CLOSED')
    await page.getByRole('link', { name: 'Back to sign in' }).click()
    await expect(page).toHaveURL(/\/login$/)
  })

  test('when the platform owner opens sign-up, the link comes back', async ({ page, problems }) => {
    void problems
    // The switch itself is covered by the API tests; here only how the page answers to it.
    await page.route('**/api/v1/auth/options', (route) => route.fulfill({ json: { data: { selfSignup: true } } }))
    await page.goto('/login')
    await page.getByRole('link', { name: 'Create an organization' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Create your organization' })).toBeVisible()
    await expect(page.getByLabel('Business name')).toBeVisible()
  })
})

test('the wide-screen sign-in keeps its brand panel and no phone header', async ({ page, problems }) => {
  void problems
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/login')
  await expect(page.locator('aside').getByText('MangoFlo', { exact: true })).toBeVisible()
  await expect(page.locator('main').getByText('Everything your team does, in one place.')).toBeHidden()
  // The frosted sign-in card has the same tall fields as phones.
  expect(await page.getByLabel('Email').evaluate((el) => el.getBoundingClientRect().height)).toBe(48)
  await expect(page.getByText('Your connected workspace', { exact: true })).toBeVisible()
})
