import type { Locator, Page } from '@playwright/test'
import { test, expect, signIn, PASSWORD } from './fixtures'

/**
 * Settings > Business & GST details: the boxes a tax invoice and a ledger print about the company (PIN code, second phone, PAN, CIN and
 * Udyam number). Typed, saved and read back after a reload; a wrong one is said in plain words before anything is sent (and a refusal from the
 * server is shown on its box too); the boxes are reachable by keyboard and fit a 390 px phone and the dark theme.
 * Made-up numbers only. Set UI_SHOTS to a folder to keep screenshots of each state.
 */
const SHOTS = process.env.UI_SHOTS

const CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'
/** A made-up GSTIN with its check character (the same scheme as the server's). */
function gstinOf(state: string, pan: string) {
  const first14 = `${state}${pan}1Z`
  let sum = 0
  for (let i = 0; i < 14; i++) {
    const p = CHARS.indexOf(first14[i]) * (i % 2 ? 2 : 1)
    sum += Math.floor(p / 36) + (p % 36)
  }
  return first14 + CHARS[(36 - (sum % 36)) % 36]
}
const PAN = 'MADUP1234F'
const OTHER_PAN = 'NOTAS5678K'
const GSTIN = gstinOf('33', PAN)

type Settings = Record<string, string | undefined>
const KEYS = ['gstin', 'pincode', 'altPhone', 'pan', 'cin', 'udyam'] as const

async function setUp(page: Page) {
  await page.addInitScript(() => { try { sessionStorage.setItem('backup:later', '1') } catch { /* private mode */ } })
  await page.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, (r) => r.fulfill({ status: 200, contentType: 'text/css', body: '' }))
}
const boxes = (page: Page) => ({
  pin: page.getByLabel('PIN code'), phone2: page.getByLabel('Second phone'), pan: page.getByLabel('PAN', { exact: true }), cin: page.getByLabel('CIN', { exact: true }),
  udyam: page.getByLabel('Udyam number'), gstin: page.getByLabel('GSTIN', { exact: true }),
})
const save = (page: Page) => page.getByRole('button', { name: 'Save settings' })
/** A picture of what is on the screen with this box in the middle (the page scrolls inside itself, so a full-page picture would be cut). */
const shot = async (page: Page, name: string, centre: Locator) => {
  if (!SHOTS) return
  await centre.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await page.screenshot({ path: `${SHOTS}/${name}.png` })
}

test('the company identity boxes: typed, refused in plain words, saved, read back after a reload, and cleared', async ({ page, problems }) => {
  test.setTimeout(150_000)
  await setUp(page)
  const authed = page.waitForRequest((r) => r.url().includes('/api/v1/') && !!r.headers().authorization)
  await signIn(page, 'admin@demo.local')
  const auth = { headers: { authorization: (await authed).headers().authorization } }
  const read = async () => ((await (await page.request.get('/api/v1/settings/organization', auth)).json()).data.settings as Settings)
  const original = await read()
  try {
    await page.goto('/settings')
    const b = boxes(page)
    await expect(page.getByRole('heading', { name: 'Business & GST details' })).toBeVisible()
    await expect(b.pin).toBeVisible()

    // Nothing is sent while a box is wrong: a PIN that is not 6 digits, a PAN that is not the GSTIN's.
    const sent: string[] = []
    page.on('request', (r) => { if (r.method() === 'PATCH' && r.url().includes('/settings/organization')) sent.push(r.url()) })
    await b.gstin.fill(GSTIN)
    await b.pin.fill('12345')
    await b.pan.fill(OTHER_PAN.toLowerCase())
    await expect(b.pan).toHaveValue(OTHER_PAN) // kept in capitals as it is typed
    await b.cin.fill('U123')
    await b.udyam.fill('UDYAM-1')
    await save(page).click()
    await expect(page.getByText('Enter a 6-digit PIN code that does not start with 0, like 600001')).toBeVisible()
    await expect(page.getByText(`Does not match the GSTIN (its PAN part is ${PAN})`)).toBeVisible()
    await expect(page.getByText('Enter the 21-character CIN, like U12345TN2010PTC123456')).toBeVisible()
    await expect(page.getByText('Enter the Udyam number like UDYAM-TN-00-0000000').first()).toBeVisible()
    await expect(b.pin).toHaveAttribute('aria-invalid', 'true')
    await expect(b.pin).toBeFocused() // the cursor goes to the first wrong box
    await shot(page, 'settings-errors-light', b.pan)
    expect(sent).toEqual([])

    // A box that is edited loses its old message.
    await b.pin.fill('600001')
    await expect(page.getByText('Enter a 6-digit PIN code that does not start with 0, like 600001')).toHaveCount(0)
    // An empty PAN is allowed while a GSTIN is saved: the box says which one is printed.
    await b.pan.fill('')
    await expect(b.pan).toHaveAttribute('placeholder', PAN)
    await expect(page.getByText(`Leave empty to use the PAN inside the GSTIN (${PAN})`)).toBeVisible()

    // Right ones are saved and survive a reload, in capitals.
    await b.pan.fill(PAN.toLowerCase())
    await b.phone2.fill('+91 90000 22222')
    await b.cin.fill('u12345tn2010ptc123456')
    await b.udyam.fill('udyam-tn-02-0012345')
    const saved = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes('/settings/organization'))
    await save(page).click()
    expect((await saved).status()).toBe(200)
    await expect(page.getByText('Settings saved')).toBeVisible()
    expect(sent).toHaveLength(1)
    expect(await read()).toMatchObject({ gstin: GSTIN, pincode: '600001', altPhone: '+91 90000 22222', pan: PAN, cin: 'U12345TN2010PTC123456', udyam: 'UDYAM-TN-02-0012345' })
    await page.reload()
    await expect(b.pin).toHaveValue('600001')
    await expect(b.phone2).toHaveValue('+91 90000 22222')
    await expect(b.pan).toHaveValue(PAN)
    await expect(b.cin).toHaveValue('U12345TN2010PTC123456')
    await expect(b.udyam).toHaveValue('UDYAM-TN-02-0012345')
    await shot(page, 'settings-saved-light', b.pan)

    // A refusal that comes from the server lands on its own box (here a made-up answer: the boxes above already agree with the server's rules).
    await page.route('**/api/v1/settings/organization', async (route) => {
      if (route.request().method() !== 'PATCH') return route.fallback()
      return route.fulfill({ status: 422, contentType: 'application/json', body: JSON.stringify({ error: { code: 'VALIDATION_ERROR', message: 'Please check the highlighted fields', details: { formErrors: [], fieldErrors: { cin: ['Enter the 21-character CIN, like U12345TN2010PTC123456'] } } } }) })
    })
    await b.cin.fill('U99999TN2010PTC123456')
    await save(page).click()
    await expect(page.getByText('Enter the 21-character CIN, like U12345TN2010PTC123456')).toBeVisible()
    await expect(b.cin).toHaveAttribute('aria-invalid', 'true')
    await page.unroute('**/api/v1/settings/organization')
    // the browser logs a refused request as a console error: this one was asked for
    for (let i = problems.length - 1; i >= 0; i--) if (/status of 422/.test(problems[i])) problems.splice(i, 1)

    // Emptied boxes clear the details, and they stay cleared after a reload.
    await page.reload()
    for (const box of [b.pin, b.phone2, b.pan, b.cin, b.udyam]) await box.fill('')
    const cleared = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes('/settings/organization'))
    await save(page).click()
    expect((await cleared).status()).toBe(200)
    const after = await read()
    for (const k of ['pincode', 'altPhone', 'pan', 'cin', 'udyam'] as const) expect(after[k] || '', k).toBe('')
    expect(after.gstin).toBe(GSTIN)
    await page.reload()
    for (const box of [b.pin, b.phone2, b.pan, b.cin, b.udyam]) await expect(box).toHaveValue('')
  } finally {
    // the company is left as it was found
    await page.request.patch('/api/v1/settings/organization', { ...auth, data: Object.fromEntries(KEYS.map((k) => [k, original[k] || ''])) })
  }
})

test('the boxes are reached by keyboard in reading order, and fit a 390 px phone in the light and the dark theme', async ({ page, problems }) => {
  void problems
  test.setTimeout(120_000)
  expect(PASSWORD).toBeTruthy()
  await setUp(page)
  await signIn(page, 'admin@demo.local')
  await page.goto('/settings')
  const b = boxes(page)
  await expect(b.pin).toBeVisible()

  // From the address, Tab goes PIN code > Second phone > PAN > CIN > Udyam number > Default invoice terms, and a label names each box.
  await page.getByLabel('Address', { exact: true }).focus()
  for (const next of [b.pin, b.phone2, b.pan, b.cin, b.udyam, page.getByLabel('Default invoice terms')]) {
    await page.keyboard.press('Tab')
    await expect(next).toBeFocused()
  }

  // A phone: every new box is on the screen and nothing makes the page scroll sideways.
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/settings')
  await expect(b.pin).toBeVisible()
  for (const box of [b.pin, b.phone2, b.pan, b.cin, b.udyam]) {
    await box.scrollIntoViewIfNeeded()
    const r = (await box.boundingBox())!
    expect(r.x, 'inside the screen, left').toBeGreaterThanOrEqual(0)
    expect(r.x + r.width, 'inside the screen, right').toBeLessThanOrEqual(390)
    expect(r.height, 'a finger can press it').toBeGreaterThanOrEqual(40)
  }
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow, 'no sideways scroll').toBeLessThanOrEqual(1)
  await shot(page, 'settings-phone-light', b.pan)

  await page.emulateMedia({ colorScheme: 'dark' })
  await page.reload()
  await expect(b.pin).toBeVisible()
  await b.pan.fill('ABC')
  await save(page).click()
  await expect(page.getByText('Enter a valid PAN: 5 letters, 4 digits and 1 letter, like ABCDE1234F')).toBeVisible()
  await shot(page, 'settings-phone-dark-error', b.pan)
  await page.setViewportSize({ width: 1440, height: 900 })
  await shot(page, 'settings-desktop-dark', b.pan)
})
