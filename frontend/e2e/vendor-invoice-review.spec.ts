import { test, expect, PASSWORD, signIn } from './fixtures'
import type { Browser } from '@playwright/test'

/**
 * What the independent review of the vendor's invoice screens added: a vendor inside the company's own state (CGST and SGST, never IGST), a save with
 * no connection or refused by the server says so in plain words and keeps what was typed, the primary buttons are 44 px high on a phone, the company's
 * check of the typed bank line is not in the vendor's view, and the page is read-only once the company bills it. Made-up data only.
 */
const FONTS = /^https:\/\/fonts\.(googleapis|gstatic)\.com\//
const CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'
function gstinOf(state: string, pan: string) {
  const first14 = `${state}${pan}1Z`
  let sum = 0
  for (let i = 0; i < 14; i++) {
    const p = CHARS.indexOf(first14[i]) * (i % 2 ? 2 : 1)
    sum += Math.floor(p / 36) + (p % 36)
  }
  return first14 + CHARS[(36 - (sum % 36)) % 36]
}
async function person(browser: Browser, email: string) {
  for (let attempt = 1; ; attempt++) {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
    await ctx.addInitScript(() => { try { sessionStorage.setItem('backup:later', '1') } catch { /* private mode */ } })
    await ctx.route(FONTS, (r) => r.fulfill({ status: 200, contentType: 'text/css', body: '' }))
    const page = await ctx.newPage()
    const authed = page.waitForRequest((r) => r.url().includes('/api/v1/') && !!r.headers().authorization, { timeout: 60_000 })
    try {
      await signIn(page, email)
      return { ctx, page, auth: { authorization: (await authed).headers().authorization } }
    } catch (e) {
      authed.catch(() => null)
      await ctx.close()
      if (attempt >= 2) throw e
    }
  }
}
type Who = Awaited<ReturnType<typeof person>>
const api = async <T,>(who: Who, method: 'get' | 'post' | 'patch', url: string, data?: unknown): Promise<T> => {
  const res = await who.page.request[method](url, { headers: who.auth, data })
  if (!res.ok()) throw new Error(`${method.toUpperCase()} ${url} → ${res.status()} ${await res.text()}`)
  return (await res.json()).data as T
}
const stamp = Date.now()
const digits = String(stamp).slice(-4)
const EMAIL = `tern.${stamp}@example.com`
const pagePath = (o: string, s: string) => `/portal/orders/${o}/dispatches/${s}/invoice`
let admin: Who
let tern: Who
let vendorId = ''
let po = { id: '', number: '' }
let ship = ''
let companyGstinWas: string | null = null

test.describe('Review of the vendor invoice screens', () => {
  test.describe.configure({ mode: 'serial' })
  test.use({ actionTimeout: 15_000 })

  test.afterAll(async () => {
    if (companyGstinWas !== null) await api(admin, 'patch', '/api/v1/settings/organization', { gstin: companyGstinWas }).catch(() => undefined)
    for (const w of [admin, tern]) await w?.ctx.close()
  })

  test('set up: a vendor in the company\'s own state, its order and its dispatch', async ({ browser }) => {
    test.setTimeout(180_000)
    admin = await person(browser, 'admin@demo.local')
    const org = await api<{ settings: { gstin?: string } }>(admin, 'get', '/api/v1/settings/organization')
    let code = (org.settings.gstin || '').slice(0, 2)
    if (!org.settings.gstin) {
      companyGstinWas = ''
      await api(admin, 'patch', '/api/v1/settings/organization', { gstin: gstinOf('33', `MADEC${digits}C`) })
      code = '33'
    }
    const v = await api<{ id: string }>(admin, 'post', '/api/v1/billing/vendors', {
      name: `Tern ${stamp}`, company: 'Tern Works Pvt Ltd', phone: '9840077003', state: 'Tamil Nadu', creditDays: 30,
      gstin: gstinOf(code, `TERNW${digits}T`), pan: `TERNW${digits}T`, address: '7 Example Road\nSample Nagar', city: 'Sample City', pincode: '600010',
    })
    vendorId = v.id
    const login = await api<{ devInviteLink: string }>(admin, 'post', `/api/v1/partners/vendor/${vendorId}/logins`, { name: 'Tina at Tern', email: EMAIL })
    const fresh = await browser.newContext()
    expect((await fresh.request.post('/api/v1/auth/accept-invite', { data: { token: new URL(login.devInviteLink).searchParams.get('token'), password: PASSWORD } })).ok()).toBeTruthy()
    await fresh.close()
    const product = await api<{ id: string }>(admin, 'post', '/api/v1/products', { name: `Tern Gadget ${stamp}`, price: 4000, purchasePrice: 2500, gstRate: 18, trackStock: true, openingStock: 0 })
    po = await api(admin, 'post', '/api/v1/procure/orders', { vendorId, terms: 'credit', creditDays: 30, items: [{ productId: product.id, qty: 4, unitPrice: 2500, gstRate: 18 }] })
    tern = await person(browser, EMAIL)
    await api(tern, 'post', `/api/v1/portal/vendor/orders/${po.id}/accept`)
    const full = await api<{ items: { id: string }[] }>(tern, 'get', `/api/v1/portal/vendor/orders/${po.id}`)
    const sent = await api<{ shipments: { id: string }[] }>(tern, 'post', `/api/v1/portal/vendor/orders/${po.id}/dispatch`, { carrier: 'Sample Roadways', trackingNo: `SR${digits}`, lines: [{ lineId: full.items[0].id, qty: 4 }] })
    ship = sent.shipments[0].id
  })

  test('inside the company state: the preview and the paper say CGST and SGST, never IGST; a save with no connection or refused says so and keeps the boxes', async () => {
    test.setTimeout(150_000)
    const { page } = tern
    await page.goto(pagePath(po.id, ship))
    await expect(page.getByRole('heading', { name: 'Make the invoice', exact: true })).toBeVisible()
    const dl = page.getByLabel('Preview of the totals')
    await expect(dl).toContainText('CGST')
    await expect(dl).toContainText('SGST')
    await expect(dl).not.toContainText('IGST')
    // On a phone the two buttons of the form are 44 px high and nothing scrolls sideways; from a tablet up they keep the smaller size
    await page.setViewportSize({ width: 390, height: 844 })
    for (const name of ['Make the invoice', 'Cancel']) expect((await page.getByRole('button', { name, exact: true }).boundingBox())?.height, name).toBeGreaterThanOrEqual(43.5)
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
    await page.setViewportSize({ width: 1440, height: 1000 })
    // a price change asks why, and an empty reason is refused under the box before anything is sent
    const puts: string[] = []
    page.on('request', (r) => { if (r.method() === 'PUT') puts.push(r.url()) })
    await page.getByLabel('Price (₹)').fill('2600')
    await expect(page.getByLabel('Why is this different from the order?')).toBeVisible()
    await page.getByRole('button', { name: 'Make the invoice' }).click()
    await expect(page.getByText('Say why it differs from the order')).toBeVisible()
    expect(puts).toEqual([])
    await page.getByLabel('Why is this different from the order?').fill('Price rise on new stock')
    // Offline: the save says so in plain words and keeps everything typed
    await tern.ctx.setOffline(true)
    await page.getByRole('button', { name: 'Make the invoice' }).click()
    const alert = page.getByRole('alert').filter({ hasText: 'Nothing was saved' })
    await expect(alert).toContainText('Cannot reach the server')
    await expect(page.getByLabel('Price (₹)')).toHaveValue('2600')
    await tern.ctx.setOffline(false)
    // A server refusal with no box of its own (zod), in its own words
    await page.route('**/shipments/*/invoice', async (route) => {
      if (route.request().method() !== 'PUT') return route.continue()
      await route.fulfill({ status: 422, contentType: 'application/json', body: JSON.stringify({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid data', details: { fieldErrors: { transport: ['The e-way bill number has 12 digits'] } } } }) })
    })
    await page.getByRole('button', { name: 'Make the invoice' }).click()
    await expect(page.getByRole('alert').filter({ hasText: 'Nothing was saved' })).toContainText('The e-way bill number has 12 digits')
    // A refusal that says the page is stale offers to open it again
    await page.unroute('**/shipments/*/invoice')
    await page.route('**/shipments/*/invoice', async (route) => {
      if (route.request().method() !== 'PUT') return route.continue()
      await route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ success: false, error: { code: 'CONFLICT', message: 'This order changed a moment ago: open the page again' } }) })
    })
    await page.getByRole('button', { name: 'Make the invoice' }).click()
    await expect(page.getByRole('alert').filter({ hasText: 'Nothing was saved' })).toContainText('This order changed a moment ago')
    await expect(page.getByRole('button', { name: 'Open the invoice again' })).toBeVisible()
    await page.unroute('**/shipments/*/invoice')
    // The real save
    const preview = await page.getByTestId('preview-total').innerText()
    await page.getByRole('button', { name: 'Make the invoice' }).click()
    await expect(page.locator('[data-sp-root]')).toBeVisible({ timeout: 30_000 })
    const paper = page.locator('[data-sp-root]')
    await expect(paper).toContainText('CGST')
    await expect(paper).toContainText('SGST')
    await expect(paper).not.toContainText('IGST')
    await expect(paper).toContainText(preview.replace('₹', '').trim())
  })

  test('the vendor\'s own order view does not carry the company\'s bank-line check', async () => {
    const view = await api<{ shipments: { invoice: Record<string, unknown> | null }[] }>(tern, 'get', `/api/v1/portal/vendor/orders/${po.id}`)
    expect(view.shipments[0].invoice).toBeTruthy()
    expect(Object.keys(view.shipments[0].invoice!)).not.toContain('bankLineDiffers')
    const staff = await api<{ shipments: { invoice: Record<string, unknown> | null }[] }>(admin, 'get', `/api/v1/procure/orders/${po.id}`)
    expect(Object.keys(staff.shipments[0].invoice!)).toContain('bankLineDiffers')
  })

  test('after the company bills it: the invoice page and the dispatch card say so and the server refuses a change', async () => {
    test.setTimeout(150_000)
    const order = await api<{ items: { id: string }[]; shipments: unknown[] }>(admin, 'get', `/api/v1/procure/orders/${po.id}`)
    const inv = await api<{ invoice: { number: string } }>(tern, 'get', `/api/v1/portal/vendor/orders/${po.id}/shipments/${ship}/invoice`)
    await api(admin, 'post', `/api/v1/procure/orders/${po.id}/receive`, { shipmentId: ship, items: [{ lineId: order.items[0].id, qty: 4 }] })
    await api(admin, 'post', `/api/v1/procure/orders/${po.id}/bill`, { billNo: inv.invoice.number })
    const { page } = tern
    await page.goto(pagePath(po.id, ship))
    await expect(page.getByText('The company has billed this invoice, so it can no longer be changed here.')).toBeVisible()
    await page.goto(`/portal/orders/${po.id}`)
    await expect(page.getByRole('group', { name: `Tax invoice ${inv.invoice.number}` })).toBeVisible()
    // the server still refuses a change
    const res = await page.request.put(`/api/v1/portal/vendor/orders/${po.id}/shipments/${ship}/invoice`, { headers: tern.auth, data: { number: inv.invoice.number } })
    expect([409, 422, 400]).toContain(res.status())
  })
})
