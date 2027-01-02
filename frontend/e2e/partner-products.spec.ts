import { test, expect, signIn } from './fixtures'
import type { Page } from '@playwright/test'
import { mkdirSync } from 'node:fs'

/**
 * Products first: a distributor's and a dealer's login open on the products. The Super Admin puts pictures, selling points, a
 * specification group and a PDF manual on one; the partner finds it on its series' shelf, reads the tabs, marks it a favourite,
 * takes the shared link (which shows no price) and orders it. At 390 px nothing scrolls sideways and the bar is Home, Products,
 * Scan, Support, Profile. Set SHOP_SHOTS to a folder to keep the pictures. Everything is made up.
 */
const SHOTS = process.env.SHOP_SHOTS || ''
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEklEQVR42mOQkDiBFTEMLQkAfYVPwaOnvC4AAAAASUVORK5CYII=', 'base64')
const NAME = `Harbor camera ${String(Date.now()).slice(-6)}`

async function shot(page: Page, name: string) {
  if (!SHOTS) return
  mkdirSync(SHOTS, { recursive: true })
  await page.screenshot({ path: `${SHOTS}/${name}.png` })
}
async function noSideways(page: Page, what: string) {
  const { scroll, client } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }))
  expect(scroll, `${what} is ${scroll}px wide in a ${client}px window`).toBeLessThanOrEqual(client + 1)
}
const noFonts = (page: Page) => page.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, (r) => r.fulfill({ status: 200, contentType: 'text/css', body: '' }))

test.describe.configure({ mode: 'serial' })

test('the Super Admin puts pictures, selling points, a specification and a manual on a product', async ({ page, problems }) => {
  void problems
  await noFonts(page)
  await signIn(page, 'admin@demo.local')
  await page.goto('/billing?tab=products')
  await page.getByRole('button', { name: 'Product', exact: true }).click()
  const form = page.getByRole('dialog', { name: 'New product' })
  await form.getByLabel('Name', { exact: true }).fill(NAME)
  await form.getByLabel('Selling price (₹)').fill('1500')
  await form.getByLabel('Series').fill('Harbor Series')
  await form.getByLabel('Selling points').fill('Sees at night\nBuilt-in microphone')
  await form.getByRole('button', { name: 'Add a specification' }).click()
  await form.getByLabel('Specification 1 group').fill('Power')
  await form.getByLabel('Specification 1 name').fill('Supply')
  await form.getByLabel('Specification 1 value').fill('12 V')
  for (const n of [1, 2]) {
    await form.locator('input[type=file][accept="image/*"]').setInputFiles({ name: `view${n}.png`, mimeType: 'image/png', buffer: PNG })
    await expect(form.getByRole('button', { name: /^Remove view/ })).toHaveCount(n)
  }
  await form.locator('input[type=file][accept="application/pdf"]').first().setInputFiles({ name: 'Quick guide.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 made up') })
  await expect(form.getByLabel('Name of Quick guide')).toBeVisible()
  await form.getByRole('button', { name: 'Save' }).click()
  await expect(form).toBeHidden()
})

for (const [who, size] of [['distributor', { width: 1440, height: 900 }], ['dealer', { width: 390, height: 844 }]] as const) {
  test(`a ${who} finds it on its shelf, reads it, and orders it`, async ({ page, browser, problems }) => {
    void problems
    await page.setViewportSize(size)
    await noFonts(page)
    await signIn(page, `${who}@demo.local`)
    await expect(page.getByRole('heading', { level: 1, name: 'Products' })).toBeVisible()
    await expect(page.getByRole('navigation', { name: 'Categories' })).toBeVisible()
    await expect(page.getByRole('button', { name: /^See all \d+ in Harbor Series$/ })).toBeVisible()
    await noSideways(page, 'Products')
    await shot(page, `${who}-1-products`)

    await page.getByRole('link', { name: new RegExp(NAME) }).first().click()
    await expect(page.getByRole('heading', { level: 1, name: NAME })).toBeVisible()
    await expect(page.getByRole('button', { name: /^Picture \d$/ })).toHaveCount(2)
    await expect(page.getByRole('tabpanel')).toContainText('Built-in microphone')
    await noSideways(page, 'the product page')
    await shot(page, `${who}-2-product`)
    await page.getByRole('tab', { name: 'Specifications' }).click()
    await expect(page.getByRole('tabpanel')).toContainText('Power')
    await page.getByRole('tab', { name: 'User Manual' }).click()
    await expect(page.getByRole('tabpanel').getByRole('link', { name: 'Quick guide' })).toBeVisible()
    await page.getByRole('tab', { name: 'Installation Documents' }).click()
    await expect(page.getByRole('tabpanel')).toContainText('Nothing added yet.')
    await noSideways(page, 'the tabs')
    await shot(page, `${who}-3-tabs`)

    const star = page.getByRole('button', { name: /favourites$/ })
    await star.click()
    await expect(star).toHaveAttribute('aria-pressed', 'true')

    await page.getByRole('button', { name: 'Share', exact: true }).click()
    const link = await page.getByRole('textbox', { name: 'Sharing link' }).inputValue()
    const anyone = await browser.newContext()
    const open = await anyone.newPage()
    await noFonts(open)
    await open.goto(link)
    await expect(open.getByRole('heading', { level: 1, name: NAME })).toBeVisible()
    await expect(open.getByText('₹')).toHaveCount(0)
    await anyone.close()
    await page.keyboard.press('Escape')

    await page.getByRole('button', { name: 'Add to cart' }).click()
    await page.getByRole('button', { name: 'Cart (1)' }).click()
    const cart = page.getByRole('dialog', { name: 'Your cart' })
    const sent = page.waitForResponse((r) => r.url().endsWith('/api/v1/portal/trade/orders') && r.request().method() === 'POST')
    await cart.getByRole('button', { name: 'Send order' }).click()
    expect((await sent).status()).toBe(201)
    await expect(cart).toBeHidden()

    if (size.width < 768) {
      const bar = page.getByRole('navigation', { name: 'Portal' }).filter({ visible: true })
      await expect(bar.getByRole('link')).toHaveText(['Home', 'Products', '', 'Support', 'Profile'])
      await bar.getByRole('link', { name: 'Profile' }).click()
      await expect(page.getByRole('navigation', { name: 'More pages' }).getByRole('link', { name: 'Buying' })).toBeVisible()
      await shot(page, `${who}-4-profile`)
      await noSideways(page, 'Profile')
    }
  })
}
