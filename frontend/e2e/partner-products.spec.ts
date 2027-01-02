import { test, expect, signIn } from './fixtures'
import type { Page } from '@playwright/test'
import { mkdirSync } from 'node:fs'

/**
 * Products first: a distributor's and a dealer's login open on the products, at their own prices. They can
 * search, open a product, put it in the cart and send the order; the Overview is one press away; at 390 px
 * nothing scrolls sideways. Set SHOP_SHOTS to a folder to keep the pictures.
 */
const SHOTS = process.env.SHOP_SHOTS || ''

async function shot(page: Page, name: string) {
  if (!SHOTS) return
  mkdirSync(SHOTS, { recursive: true })
  await page.screenshot({ path: `${SHOTS}/${name}.png` })
}
async function noSideways(page: Page, what: string) {
  const { scroll, client } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }))
  expect(scroll, `${what} is ${scroll}px wide in a ${client}px window`).toBeLessThanOrEqual(client + 1)
}

for (const [who, size] of [['distributor', { width: 1440, height: 900 }], ['dealer', { width: 390, height: 844 }]] as const) {
  test(`a ${who} lands on the products and orders one from there`, async ({ page, problems }) => {
    void problems
    await page.setViewportSize(size)
    await page.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, (r) => r.fulfill({ status: 200, contentType: 'text/css', body: '' }))
    await signIn(page, `${who}@demo.local`)
    await expect(page.getByRole('heading', { level: 1, name: 'Products' })).toBeVisible()
    const first = page.getByRole('button', { name: /^Add .* to cart$/ }).first()
    await expect(first).toBeVisible()
    await noSideways(page, 'Products')
    await shot(page, `${who}-1-products`)

    const name = (await first.getAttribute('aria-label'))!.replace(/^Add (.*) to cart$/, '$1')
    await page.getByRole('searchbox', { name: 'Search products' }).fill(name)
    await page.getByRole('link', { name: new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) }).first().click()
    await expect(page.getByRole('heading', { level: 1, name })).toBeVisible()
    await expect(page.getByText(/^Your price from /).first()).toBeVisible()
    await page.getByRole('button', { name: `One more of ${name}` }).click()
    await page.getByRole('button', { name: 'Add to cart' }).click()
    await noSideways(page, 'the product page')
    await shot(page, `${who}-2-product`)

    await page.getByRole('button', { name: 'Cart (1)' }).click()
    const cart = page.getByRole('dialog', { name: 'Your cart' })
    await expect(cart.getByRole('spinbutton', { name: `Quantity of ${name}` })).toHaveValue('2')
    await noSideways(page, 'the cart')
    await shot(page, `${who}-3-cart`)
    const sent = page.waitForResponse((r) => r.url().endsWith('/api/v1/portal/trade/orders') && r.request().method() === 'POST')
    await cart.getByRole('button', { name: 'Send order' }).click()
    expect((await sent).status()).toBe(201)
    await expect(cart).toBeHidden()
    await expect(page.getByRole('button', { name: /^Cart \(/ })).toHaveCount(0)

    await page.getByRole('navigation').getByRole('link', { name: 'Overview', exact: true }).filter({ visible: true }).first().click()
    await expect(page).toHaveURL(/\/portal\/overview$/)
  })
}
