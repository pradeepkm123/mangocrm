import { test, expect, PASSWORD, signIn } from './fixtures'
import type { Browser, Locator, Page } from '@playwright/test'
import { mkdirSync } from 'node:fs'

/**
 * The company's tax invoice for a sale, from three places (unit U6b): a distributor or a dealer opens it from the page of the sale it bought from the
 * company (View invoice, Print, Download PDF); company staff open the "Partner's copy" of a sale and read exactly what the partner sees; and the company's
 * Buying tab shows an invoice the vendor made in its portal, with Print invoice, the reason the vendor typed for a price that is not the order's, and a
 * warning when the bank line typed on it is not the bank saved for the vendor.
 *
 * Everything is made up: the product, the vendor "Harbor Components" with its GSTIN (its check character passes) and bank, the prices. The company's own
 * details, and the distributor and dealer, are the seeded demo's. Six sign-ins (the Super Admin, a distributor, a dealer, the dealer's Sales employee, the
 * vendor's administrator and a technician). The screens are also looked at on a 390, 768 and 1440 px screen, light and dark: nothing runs off the side of
 * the page, the new buttons are at least 36 px high (32 px with a mouse), every button has a name. Set PINV_SHOTS to a folder to keep the pictures.
 */

const SHOTS = process.env.PINV_SHOTS || ''
const FONTS = /^https:\/\/fonts\.(googleapis|gstatic)\.com\//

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

async function person(browser: Browser, email: string) {
  // The first sign-in after the server starts can be slow: one more try in a fresh browser before giving up.
  for (let attempt = 1; ; attempt++) {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
    await ctx.addInitScript(() => { try { sessionStorage.setItem('backup:later', '1') } catch { /* private mode */ } })
    await ctx.route(FONTS, (r) => r.fulfill({ status: 200, contentType: 'text/css', body: '' }))
    const page = await ctx.newPage()
    const authed = page.waitForRequest((r) => r.url().includes('/api/v1/') && !!r.headers().authorization, { timeout: 60_000 })
    try {
      await signIn(page, email)
      const auth = { authorization: (await authed).headers().authorization }
      return { ctx, page, auth }
    } catch (e) {
      authed.catch(() => null)
      await ctx.close()
      if (attempt >= 2) throw e
    }
  }
}
type Who = Awaited<ReturnType<typeof person>>
type Method = 'get' | 'post' | 'patch' | 'put'

const stamp = Date.now()
const digits = String(stamp).slice(-4)
const PAN = `HARBO${digits}P`
const VENDOR_GSTIN = gstinOf('29', PAN) // Karnataka: the company is in Tamil Nadu, so the vendor's tax is IGST
const VENDOR = { name: `Hari ${stamp}`, company: 'Harbor Components Pvt Ltd' }
const VENDOR_EMAIL = `hari.${stamp}@example.com`
const SAVED_BANK = { holder: 'Harbor Components Pvt Ltd', accountNo: '50100123455678', ifsc: 'EXMP0000001', bankName: 'Example Bank' } // saved by the company: ends 5678
const BANK_LINE_SAME = 'Example Bank, A/c 50100123455678, IFSC EXMP0000001' // ends with the saved four digits: nothing to warn about
const BANK_LINE_OTHER = 'Example Bank, A/c 99900011122233, IFSC EXMP0000001' // ends with other digits: staff are told to look
const NO_A = `HC/26-27/${digits}A`
const NO_B = `HC/26-27/${digits}B`
const WHY = 'Price agreed by phone'
const WARNING = "The bank line on the invoice is not the vendor's saved bank: check it before paying."
const ORDER_PRICE = 1800
const ORDER_QTY = 10

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')

let admin: Who
let dist: Who
let dealer: Who
let salesman: Who // the dealer's Sales employee: may see what it bought, not the money
let kiran: Who
let tech: Who
let product = { id: '', name: '' }
let distP = { id: '', name: '' }
let dealerP = { id: '', name: '' }
type Sale = { id: string; number: string; invoice: { id: string; number: string; status: string } | null }
let saleDealer: Sale // the company's sale to the dealer: dispatched
let saleCancelled: Sale // another of the company's sales to the dealer, cancelled
let saleDist: Sale // the company's sale to the distributor: received
let saleD2D: Sale // the distributor's own sale to the dealer: no tax invoice
let vendorId = ''
let poA = { id: '', number: '' }
let poB = { id: '', number: '' }
let shipA = ''
let shipB = ''
let companyGstinWas: string | null = null // null: not changed by this spec

const api = async <T,>(who: Who, method: Method, url: string, data?: unknown): Promise<T> => {
  const res = await who.page.request[method](url, { headers: who.auth, data })
  if (!res.ok()) throw new Error(`${method.toUpperCase()} ${url} → ${res.status()} ${await res.text()}`)
  return (await res.json()).data as T
}
const statusOf = async (who: Who, url: string) => (await who.page.request.get(url, { headers: who.auth })).status()
const invoiceUrl = (orderId: string, shipmentId: string) => `/api/v1/portal/vendor/orders/${orderId}/shipments/${shipmentId}/invoice`
const paper = (page: Page) => page.locator('[data-sp-root]')
const squash = (s: string) => s.replace(/\s+/g, ' ').trim()
const groupOf = (page: Page, sale: Sale) => page.getByRole('group', { name: new RegExp(`^The company's invoice ${esc(sale.invoice!.number)}$`) })

/** What the audits found, screen by screen: the last test of the file says them all. */
const AUDIT: string[] = []

/** The widths and looks a screen is read at. */
const LOOKS = [
  { w: 390, h: 844, scheme: 'light' }, { w: 390, h: 844, scheme: 'dark' }, { w: 768, h: 1024, scheme: 'light' }, { w: 768, h: 1024, scheme: 'dark' },
  { w: 1440, h: 900, scheme: 'light' }, { w: 1440, h: 900, scheme: 'dark' },
] as const

/** The scope that means "the dialog on top" (a dialog opened from a side sheet is the last one in the page). */
const TOP_DIALOG = '@top-dialog'

/**
 * What is wrong with the new controls on the screen as it is now: a page that scrolls sideways, a button too short to touch (36 px on a phone or a tablet; 32 px
 * with a mouse, the height of the design's small buttons), a button with no name, a box with no label, a word like "undefined". `scopes` are the places the
 * unit's own controls are in (CSS, or TOP_DIALOG); the rest of a screen belongs to other screens. The dialogs' own cross (aria-label "Close", 32 px from 640 px up)
 * is the shared dialog component's, not measured here.
 */
const audit = (page: Page, scopes: string[]) => page.evaluate(({ scopes, TOP }) => {
  const bad: string[] = []
  const least = window.innerWidth >= 1024 ? 31.5 : 35.5
  const shown = (e: Element) => {
    const r = e.getBoundingClientRect()
    const s = getComputedStyle(e)
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'
  }
  const text = (e: Element | null) => ((e as HTMLElement | null)?.innerText ?? '').trim()
  const name = (e: Element) => (e.getAttribute('aria-label') || text(e) || text(document.getElementById(e.getAttribute('aria-labelledby') ?? '')) || e.getAttribute('title') || '').trim()
  const describe = (e: Element) => `${e.tagName.toLowerCase()} "${name(e).slice(0, 40)}" ${Math.round(e.getBoundingClientRect().width)}x${Math.round(e.getBoundingClientRect().height)}`
  const looksLikeButton = (e: Element) => {
    const s = getComputedStyle(e)
    return parseFloat(s.borderTopWidth) > 0 || (s.backgroundColor !== 'rgba(0, 0, 0, 0)' && s.backgroundColor !== 'transparent')
  }
  const CONTROLS = 'button, a.inline-flex, input, select, textarea, [role=button]'
  const dialogs = [...document.querySelectorAll('[role=dialog]')]
  const roots = scopes.flatMap((s) => (s === TOP ? dialogs.slice(-1) : [...document.querySelectorAll(s)]))
  if (!roots.length) bad.push(`nothing to measure: ${scopes.join(', ')} is not on the screen`)
  for (const root of roots) {
    for (const e of [...(root.matches(CONTROLS) ? [root] : []), ...root.querySelectorAll(CONTROLS)]) {
      if (e.closest('[data-sp-root]') || !shown(e) || e.getAttribute('aria-label') === 'Close') continue
      const input = e as HTMLInputElement
      if (e.tagName === 'INPUT' && input.type === 'file') continue
      if (e.tagName === 'A' && !looksLikeButton(e)) continue
      if (e.getBoundingClientRect().height < least) bad.push(`too short: ${describe(e)}`)
      if ((e.tagName === 'BUTTON' || e.tagName === 'A') && !name(e)) bad.push(`no name: ${describe(e)}`)
      if (['INPUT', 'SELECT', 'TEXTAREA'].includes(e.tagName) && !(input.labels?.length || e.getAttribute('aria-label'))) bad.push(`no label: ${describe(e)}`)
    }
  }
  if (document.documentElement.scrollWidth > window.innerWidth) bad.push(`the page scrolls sideways (${document.documentElement.scrollWidth} px in ${window.innerWidth} px)`)
  if (/\bundefined\b|\bNaN\b|\[object /.test(document.body.innerText)) bad.push('the page says undefined, NaN or [object]')
  return bad
}, { scopes, TOP: TOP_DIALOG })

/** Reads the screen at every width, light and dark: audits it and keeps a picture when PINV_SHOTS is set. Puts the page back at 1440 px, light. */
async function fit(page: Page, name: string, scopes: string[], looks: readonly (typeof LOOKS)[number][] = LOOKS, reveal?: Locator) {
  const problems: string[] = []
  for (const l of looks) {
    await page.setViewportSize({ width: l.w, height: l.h })
    await page.emulateMedia({ colorScheme: l.scheme })
    await page.waitForTimeout(250)
    await reveal?.scrollIntoViewIfNeeded() // a dialog scrolls inside itself: bring the part under test into the picture
    // a box still opening or changing colour is a fraction of a pixel off its size: read the screen once its transitions are over (a spinner goes on for ever: not waited for)
    await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().endTime !== Infinity).map((a) => a.finished.catch(() => undefined))))
    for (const p of await audit(page, scopes)) problems.push(`${name} ${l.w}px ${l.scheme}: ${p}`)
    if (SHOTS) {
      mkdirSync(SHOTS, { recursive: true })
      await page.screenshot({ path: `${SHOTS}/${name}-${l.w}-${l.scheme}.png`, fullPage: true })
    }
  }
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.emulateMedia({ colorScheme: 'light' })
  AUDIT.push(...problems)
}

/** Print opens the server's PDF in a new tab: a real PDF comes back and a tab opens for it. */
async function printOpensPdf(page: Page, button: Locator, path: RegExp) {
  const pdf = page.waitForResponse((r) => path.test(r.url()) && !r.url().includes('download=1'))
  const popup = page.waitForEvent('popup')
  await button.click()
  const res = await pdf
  expect(res.status()).toBe(200)
  expect(res.headers()['content-type']).toContain('application/pdf')
  expect((await res.body()).subarray(0, 4).toString()).toBe('%PDF')
  await (await popup).close()
}
async function downloadIsPdf(page: Page, button: Locator) {
  const saved = page.waitForEvent('download')
  await button.click()
  expect((await saved).suggestedFilename()).toMatch(/\.pdf$/i)
}

test.describe("The company's invoice for a sale: the partner's buttons, the staff's partner's copy, and the vendor's made invoice in Buying", () => {
  test.describe.configure({ mode: 'serial' })
  test.use({ actionTimeout: 15_000 })

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(120_000)
    admin = await person(browser, 'admin@demo.local')
    // A tax invoice needs the company's GSTIN: the demo company has one, and if this server's has not, a made-up one is saved and put back after.
    const org = await api<{ settings: { gstin?: string } }>(admin, 'get', '/api/v1/settings/organization')
    if (!org.settings.gstin) {
      companyGstinWas = ''
      await api(admin, 'patch', '/api/v1/settings/organization', { gstin: gstinOf('33', `MADEC${digits}C`) })
    }
  })
  test.afterAll(async () => {
    if (companyGstinWas !== null) await api(admin, 'patch', '/api/v1/settings/organization', { gstin: companyGstinWas }).catch(() => undefined)
    for (const w of [admin, dist, dealer, salesman, kiran, tech]) await w?.ctx.close()
  })

  test("the company sells to the distributor and to the dealer, and the distributor sells on to the dealer: made-up sales of a made-up product", async ({ browser }) => {
    test.setTimeout(240_000)
    dist = await person(browser, 'distributor@demo.local')
    dealer = await person(browser, 'dealer@demo.local')
    distP = (await api<{ partner: { id: string; name: string } }>(dist, 'get', '/api/v1/portal/me')).partner
    dealerP = (await api<{ partner: { id: string; name: string } }>(dealer, 'get', '/api/v1/portal/me')).partner
    // The distributor's own sale below is to the seeded dealer it is linked to. A spec that moves that dealer away must put it back (ledger-format.spec.ts does):
    // if one did not, say so here, not as the sale's 400 "This dealer is not one of yours".
    const linked = await api<{ items: { dealer: { id: string }; active: boolean }[] }>(dist, 'get', '/api/v1/portal/trade/dealers')
    expect(linked.items.some((l) => l.dealer.id === dealerP.id && l.active), "the demo dealer is the demo distributor's dealer: a spec run before this one on the same server moved it away and did not put it back").toBe(true)
    product = await api<{ id: string; name: string }>(admin, 'post', '/api/v1/products', { name: `Harbor Bracket ${stamp}`, price: 2500, purchasePrice: ORDER_PRICE, gstRate: 18, trackStock: true, openingStock: 60 })
    const send = (buyerId: string, qty: number, rate: number) => api<Sale>(admin, 'post', '/api/v1/partners/transfers', { buyerId, payment: 'full', lines: [{ productId: product.id, qty, rate }] })
    const dispatch = (s: Sale) => api(admin, 'post', `/api/v1/partners/transfers/${s.id}/dispatch`, { courier: 'Road transport' })

    // To the distributor, who receives it (so it has stock to sell on).
    saleDist = await send(distP.id, 6, 2400)
    await dispatch(saleDist)
    await api(dist, 'post', `/api/v1/portal/trade/transfers/${saleDist.id}/receive`, {})
    // To the dealer: one dispatched; one packed and then cancelled.
    saleDealer = await send(dealerP.id, 2, 2500)
    await dispatch(saleDealer)
    saleCancelled = await send(dealerP.id, 1, 2500)
    await api(admin, 'post', `/api/v1/partners/transfers/${saleCancelled.id}/cancel`)
    // The distributor's own sale to the dealer.
    saleD2D = await api<Sale>(dist, 'post', '/api/v1/portal/trade/sales', { buyerId: dealerP.id, lines: [{ productId: product.id, qty: 1, rate: 2600 }] })
    await api(dist, 'post', `/api/v1/portal/trade/sales/${saleD2D.id}/dispatch`, { courier: 'City courier' })

    expect(saleDealer.invoice?.number, 'a company sale has its invoice').toBeTruthy()
    expect(saleDist.invoice?.number).toBeTruthy()
    expect(saleD2D.invoice, 'a sale between a distributor and its dealer has no tax invoice').toBeNull()

    // The dealer's Sales employee: may see what the dealer bought, not its money.
    const team = await api<{ roles: { id: string; key?: string; name: string }[] }>(dealer, 'get', '/api/v1/portal/team')
    const role = team.roles.find((r) => r.key === 'sales' || /^sales/i.test(r.name))
    expect(role, 'the dealer side has a Sales employee role').toBeTruthy()
    const email = `sunil.${stamp}@example.com`
    const member = await api<{ devInviteLink: string }>(dealer, 'post', '/api/v1/portal/team', { name: 'Sunil at the dealer', email, roleId: role!.id })
    const fresh = await browser.newContext()
    expect((await fresh.request.post('/api/v1/auth/accept-invite', { data: { token: new URL(member.devInviteLink).searchParams.get('token'), password: PASSWORD } })).ok()).toBeTruthy()
    await fresh.close()
    salesman = await person(browser, email)
  })

  test("a dealer opens the invoice of a company sale: View invoice shows the paper, Print opens the PDF, Download PDF saves it; by keyboard too", async () => {
    test.setTimeout(180_000)
    const { page } = dealer
    await page.goto(`/portal/buying/${saleDealer.id}`)
    await expect(page.getByRole('heading', { name: saleDealer.number, level: 1 })).toBeVisible()
    const group = groupOf(page, saleDealer)
    await expect(group).toBeVisible()
    const view = group.getByRole('link', { name: `View invoice ${saleDealer.invoice!.number}` })
    await expect(view).toHaveAttribute('href', `/portal/invoice/transfer/${saleDealer.id}`)
    await expect(group.getByRole('button', { name: `Print invoice ${saleDealer.invoice!.number}` })).toBeVisible()
    await expect(group.getByRole('button', { name: `Download PDF of invoice ${saleDealer.invoice!.number}` })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Invoice PDF' })).toHaveCount(0) // the old button, which hit the bill's PDF, is gone
    await fit(page, 'dealer-sale-buttons', ['[role=group][aria-label^="The company"]'])

    // Print and Download PDF from the sale's own PDF route.
    const pdf = new RegExp(`/portal/trade/transfers/${saleDealer.id}/pdf`)
    await printOpensPdf(page, group.getByRole('button', { name: `Print invoice ${saleDealer.invoice!.number}` }), pdf)
    await downloadIsPdf(page, group.getByRole('button', { name: `Download PDF of invoice ${saleDealer.invoice!.number}` }))

    // By keyboard: the link takes Enter and opens the paper of the company's invoice.
    await view.focus()
    await expect(view).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(new RegExp(`/portal/invoice/transfer/${saleDealer.id}$`))
    await expect(paper(page)).toBeVisible()
    await expect(paper(page)).toContainText('TAX INVOICE')
    await expect(paper(page)).toContainText(saleDealer.invoice!.number)
    // The same PDF from the invoice page itself.
    await printOpensPdf(page, page.getByRole('button', { name: /^Print / }), pdf)
  })

  test("a cancelled company sale, and a sale the distributor made to the dealer, have no invoice buttons for the dealer; the server says so too", async () => {
    test.setTimeout(120_000)
    const { page } = dealer
    await page.goto(`/portal/buying/${saleCancelled.id}`)
    await expect(page.getByRole('heading', { name: saleCancelled.number, level: 1 })).toBeVisible()
    await expect(page.getByText('Cancelled').first()).toBeVisible()
    await expect(page.getByRole('link', { name: /^View invoice/ })).toHaveCount(0)
    await expect(page.getByRole('button', { name: /^Print invoice/ })).toHaveCount(0)
    await expect(page.getByRole('button', { name: /^Download PDF of invoice/ })).toHaveCount(0)

    await page.goto(`/portal/buying/${saleD2D.id}`)
    await expect(page.getByRole('heading', { name: saleD2D.number, level: 1 })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Mark received' })).toBeVisible() // the page is the real one (the dealer may receive it), not an empty one
    await expect(page.getByRole('link', { name: /^View invoice/ })).toHaveCount(0)
    await expect(page.getByRole('button', { name: /^Print/ })).toHaveCount(0)
    await expect(page.getByRole('button', { name: /^Download PDF/ })).toHaveCount(0)
    await expect(page.locator('[role=group][aria-label^="The company"]')).toHaveCount(0)
    expect(await statusOf(dealer, `/api/v1/portal/trade/transfers/${saleD2D.id}/invoice`)).toBe(404)
    expect(await statusOf(dealer, `/api/v1/portal/trade/transfers/${saleD2D.id}/pdf`)).toBe(404)
    expect(await statusOf(dealer, `/api/v1/portal/trade/transfers/${saleCancelled.id}/invoice`)).toBe(404)
    // Its address, opened by hand, gives a plain refusal and no paper.
    await page.goto(`/portal/invoice/transfer/${saleD2D.id}`)
    await expect(paper(page)).toHaveCount(0)
    await expect(page.locator('body')).toContainText(/no tax invoice|not found|could not/i)
  })

  test("a distributor sees the buttons on what it bought from the company and none on what it sold to its dealer", async () => {
    test.setTimeout(120_000)
    const { page } = dist
    await page.goto(`/portal/buying/${saleDist.id}`)
    await expect(page.getByRole('heading', { name: saleDist.number, level: 1 })).toBeVisible()
    const group = groupOf(page, saleDist)
    await expect(group).toBeVisible()
    await expect(group.getByRole('link', { name: `View invoice ${saleDist.invoice!.number}` })).toHaveAttribute('href', `/portal/invoice/transfer/${saleDist.id}`)
    await printOpensPdf(page, group.getByRole('button', { name: `Print invoice ${saleDist.invoice!.number}` }), new RegExp(`/portal/trade/transfers/${saleDist.id}/pdf`))
    await downloadIsPdf(page, group.getByRole('button', { name: `Download PDF of invoice ${saleDist.invoice!.number}` }))
    await fit(page, 'distributor-purchase-buttons', ['[role=group][aria-label^="The company"]'], [LOOKS[0], LOOKS[1], LOOKS[2], LOOKS[4]])

    // Its own sale to the dealer: the page is its own and shows no invoice buttons.
    await page.goto(`/portal/selling/${saleD2D.id}`)
    await expect(page.getByRole('heading', { name: saleD2D.number, level: 1 })).toBeVisible()
    await expect(page.getByText(dealerP.name).first()).toBeVisible()
    await expect(page.locator('[role=group][aria-label^="The company"]')).toHaveCount(0)
    await expect(page.getByRole('link', { name: /^View invoice/ })).toHaveCount(0)
    await expect(page.getByRole('button', { name: /^Print invoice|^Download PDF of invoice/ })).toHaveCount(0)
    expect(await statusOf(dist, `/api/v1/portal/trade/transfers/${saleD2D.id}/invoice`)).toBe(404)
    // What another partner bought is not its to open.
    expect(await statusOf(dist, `/api/v1/portal/trade/transfers/${saleDealer.id}/invoice`)).toBe(404)
  })

  test("a login that may see what was bought but not the money still gets the buttons and the PDF (the old button needed the bill's Money permission)", async () => {
    test.setTimeout(120_000)
    const { page } = salesman
    await page.goto(`/portal/buying/${saleDealer.id}`)
    const group = groupOf(page, saleDealer)
    await expect(group).toBeVisible()
    await printOpensPdf(page, group.getByRole('button', { name: `Print invoice ${saleDealer.invoice!.number}` }), new RegExp(`/portal/trade/transfers/${saleDealer.id}/pdf`))
    await downloadIsPdf(page, group.getByRole('button', { name: `Download PDF of invoice ${saleDealer.invoice!.number}` }))
    await group.getByRole('link', { name: `View invoice ${saleDealer.invoice!.number}` }).click()
    await expect(paper(page)).toBeVisible()
    // The bill's own routes stay with Money: this login is refused them, and is not offered them.
    expect(await statusOf(salesman, `/api/v1/portal/trade/bills/${saleDealer.invoice!.id}/pdf`)).toBe(403)
    expect(await statusOf(salesman, `/api/v1/portal/trade/bills/${saleDealer.invoice!.id}/invoice`)).toBe(403)
    expect(await statusOf(salesman, `/api/v1/portal/trade/transfers/${saleDealer.id}/invoice`)).toBe(200)
  })

  test("staff: Partner's copy of a company sale shows what the partner sees, with Print and Download PDF; a sale between partners has none", async () => {
    test.setTimeout(240_000)
    const { page } = admin
    await page.goto('/partners?view=sales')
    await page.getByRole('link', { name: saleDealer.number, exact: true }).click()
    const sheet = page.getByRole('dialog', { name: new RegExp(`^${esc(saleDealer.number)}`) })
    await expect(sheet).toBeVisible()
    const copy = sheet.getByRole('button', { name: "Partner's copy" })
    await expect(copy).toBeVisible()
    await expect(sheet).toContainText(`The invoice exactly as ${dealerP.name} sees it.`)
    await fit(page, 'staff-sale-sheet', ['button[aria-haspopup=dialog]'])

    // By keyboard: Enter opens the copy, Escape shuts it and the cursor is back on the button.
    await copy.focus()
    await page.keyboard.press('Enter')
    const dlg = page.getByRole('dialog', { name: `Partner's copy of ${saleDealer.invoice!.number}` })
    await expect(dlg).toBeVisible()
    await expect(dlg).toContainText(`exactly as ${dealerP.name} sees it in its portal`)
    await expect(paper(page)).toBeVisible()
    await expect(paper(page)).toContainText('TAX INVOICE')
    await expect(paper(page)).toContainText(saleDealer.invoice!.number)
    const staffSees = squash(await paper(page).innerText())
    await fit(page, 'staff-partner-copy', [TOP_DIALOG], [LOOKS[0], LOOKS[1], LOOKS[2], LOOKS[3], LOOKS[4], LOOKS[5]])

    // Print and Download PDF of that copy are the staff route's PDF.
    const pdf = new RegExp(`/partners/transfers/${saleDealer.id}/pdf`)
    await printOpensPdf(page, dlg.getByRole('button', { name: `Print invoice ${saleDealer.invoice!.number}` }), pdf)
    await downloadIsPdf(page, dlg.getByRole('button', { name: `Download PDF of invoice ${saleDealer.invoice!.number}` }))
    await page.keyboard.press('Escape')
    await expect(dlg).toBeHidden()
    await expect(sheet).toBeVisible() // the sale's own sheet is still open under it
    await expect(copy).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(sheet).toBeHidden()

    // It is what the partner sees: the same numbers on the paper the dealer opens, and the very same sheet from the two routes.
    await dealer.page.goto(`/portal/invoice/transfer/${saleDealer.id}`)
    await expect(paper(dealer.page)).toBeVisible()
    expect(squash(await paper(dealer.page).innerText())).toBe(staffSees)
    const mine = await api<{ sheet: unknown; pdf: string }>(dealer, 'get', `/api/v1/portal/trade/transfers/${saleDealer.id}/invoice`)
    const theirs = await api<{ sheet: unknown; pdf: string }>(admin, 'get', `/api/v1/partners/transfers/${saleDealer.id}/invoice`)
    expect(theirs.sheet).toEqual(mine.sheet)
    expect(mine.pdf).toBe(`/portal/trade/transfers/${saleDealer.id}/pdf`)
    expect(theirs.pdf).toBe(`/partners/transfers/${saleDealer.id}/pdf`)

    // A sale between a distributor and its dealer has no tax invoice, so no Partner's copy: the server says 404, and the sheet of such a sale (it is in the
    // Stock sent list under "All in the network", not under "From us") has no such button. A cancelled sale has none either.
    expect(await statusOf(admin, `/api/v1/partners/transfers/${saleD2D.id}/invoice`)).toBe(404)
    expect(await statusOf(admin, `/api/v1/partners/transfers/${saleD2D.id}/pdf`)).toBe(404)
    expect(await statusOf(admin, `/api/v1/partners/transfers/${saleCancelled.id}/invoice`)).toBe(404)
    await page.goto('/partners?view=sales')
    await expect(page.getByRole('link', { name: saleDealer.number, exact: true })).toBeVisible()
    await expect(page.getByRole('link', { name: saleD2D.number, exact: true })).toHaveCount(0)
    await page.getByRole('radio', { name: 'All in the network' }).click()
    const between = page.getByRole('link', { name: saleD2D.number, exact: true })
    await expect(between).toBeVisible()
    await between.click()
    const d2d = page.getByRole('dialog', { name: new RegExp(`^${esc(saleD2D.number)}`) })
    await expect(d2d).toBeVisible()
    await expect(d2d.getByRole('button', { name: "Partner's copy" })).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(d2d).toBeHidden()
    await page.goto('/partners?view=sales')
    const cancelled = page.getByRole('link', { name: saleCancelled.number, exact: true })
    await cancelled.click()
    const gone = page.getByRole('dialog', { name: new RegExp(`^${esc(saleCancelled.number)}`) })
    await expect(gone).toBeVisible()
    await expect(gone).toContainText('Cancelled')
    await expect(gone.getByRole('button', { name: "Partner's copy" })).toHaveCount(0)
    await page.keyboard.press('Escape')
  })

  test("staff without billing rights are not given the partner's copy, by the server either", async ({ browser }) => {
    test.setTimeout(120_000)
    tech = await person(browser, 'tech@demo.local')
    expect(await statusOf(tech, `/api/v1/partners/transfers/${saleDealer.id}/invoice`)).toBe(403)
    expect(await statusOf(tech, `/api/v1/partners/transfers/${saleDealer.id}/pdf`)).toBe(403)
    await tech.page.goto('/partners?view=sales')
    await expect(tech.page.getByRole('button', { name: "Partner's copy" })).toHaveCount(0)
    // A partner's own route is not for staff.
    expect(await statusOf(tech, `/api/v1/portal/trade/transfers/${saleDealer.id}/invoice`)).toBe(403)
  })

  test("the vendor makes two tax invoices through its portal: one with a price that is not the order's and its reason, one with a bank line that is not the saved bank", async ({ browser }) => {
    test.setTimeout(240_000)
    const v = await api<{ id: string }>(admin, 'post', '/api/v1/billing/vendors', {
      name: VENDOR.name, company: VENDOR.company, phone: '9840077003', state: 'Karnataka', creditDays: 30, gstin: VENDOR_GSTIN, pan: PAN, bank: SAVED_BANK,
    })
    vendorId = v.id
    const login = await api<{ devInviteLink: string }>(admin, 'post', `/api/v1/partners/vendor/${vendorId}/logins`, { name: 'Hari at Harbor', email: VENDOR_EMAIL })
    const fresh = await browser.newContext()
    expect((await fresh.request.post('/api/v1/auth/accept-invite', { data: { token: new URL(login.devInviteLink).searchParams.get('token'), password: PASSWORD } })).ok()).toBeTruthy()
    await fresh.close()
    kiran = await person(browser, VENDOR_EMAIL)
    await api(kiran, 'patch', '/api/v1/portal/vendor/invoice-details', { address: '22 Example Road, Peenya', city: 'Bengaluru', pincode: '560058', jurisdiction: 'Bengaluru', invoiceBankLine: BANK_LINE_SAME })

    const order = () => api<{ id: string; number: string }>(admin, 'post', '/api/v1/procure/orders', { vendorId, terms: 'credit', creditDays: 30, items: [{ productId: product.id, qty: ORDER_QTY, unitPrice: ORDER_PRICE, gstRate: 18 }] })
    poA = await order()
    poB = await order()

    /** The vendor accepts the order, dispatches all of it, and makes its invoice from the draft the server suggests (changing only what is named). */
    const ship = async (po: { id: string }, invoice: { number: string; price?: number; why?: string; bankLine?: string }) => {
      await api(kiran, 'post', `/api/v1/portal/vendor/orders/${po.id}/accept`)
      const o = await api<{ items: { id: string }[] }>(kiran, 'get', `/api/v1/portal/vendor/orders/${po.id}`)
      const dispatched = await api<{ shipments: { id: string }[] }>(kiran, 'post', `/api/v1/portal/vendor/orders/${po.id}/dispatch`, { carrier: 'Speed Post', trackingNo: `SP${digits}${po.id.slice(-4)}`, lines: o.items.map((i) => ({ lineId: i.id, qty: ORDER_QTY })) })
      const shipmentId = dispatched.shipments[0].id
      const view = await api<{ draft: Record<string, unknown> & { lines: { lineId: string; hsn: string; box: string; unitPrice: number; gstRate: number; why: string }[]; issuerOverride: Record<string, string> } }>(kiran, 'get', invoiceUrl(po.id, shipmentId))
      const d = view.draft
      await api(kiran, 'put', invoiceUrl(po.id, shipmentId), {
        number: invoice.number, date: d.date, time: d.time, reverseCharge: d.reverseCharge, orderNo: d.orderNo, orderDate: d.orderDate, transport: d.transport,
        eInvoice: { irn: '', ackNo: '', ackDate: '', qrFileId: '' }, roundOff: d.roundOff,
        lines: d.lines.map((l) => ({ lineId: l.lineId, hsn: l.hsn || '8302', box: l.box, unitPrice: invoice.price ?? l.unitPrice / 100, gstRate: l.gstRate, why: invoice.why ?? l.why })),
        issuerOverride: { ...d.issuerOverride, ...(invoice.bankLine ? { bankLine: invoice.bankLine } : {}) },
      })
      return shipmentId
    }
    shipA = await ship(poA, { number: NO_A, price: 2000, why: WHY }) // 10 × ₹2,000 + 18% = ₹23,600.00, against an order price of ₹1,800
    shipB = await ship(poB, { number: NO_B, bankLine: BANK_LINE_OTHER }) // 10 × ₹1,800 + 18% = ₹21,240.00, at the order's price
  })

  test("Buying: the invoice made at another price shows Print invoice and the vendor's reason, and no bank warning; Print opens the PDF", async () => {
    test.setTimeout(180_000)
    const { page } = admin
    await page.goto(`/billing?tab=buying&po=${poA.id}`)
    const dlg = page.getByRole('dialog', { name: new RegExp(`^${esc(poA.number)}`) })
    await expect(dlg).toBeVisible()
    const made = dlg.locator('section[aria-label="Invoices the vendor made"]')
    await expect(made).toBeVisible()
    await expect(made).toContainText(`Invoice ${NO_A}`)
    await expect(made).toContainText('₹23,600.00')
    await expect(made).toContainText('Speed Post')
    await expect(made.getByText(WARNING)).toHaveCount(0) // the typed bank line ends with the saved bank's last four digits
    // The reason the vendor typed is next to the flag that the price is not the order's.
    const match = dlg.locator('section[aria-label="Order, invoice and bill"]')
    await expect(match).toContainText(`of invoice ${NO_A}`)
    await expect(match).toContainText(`(${WHY})`)
    await expect(match).toContainText('The words in brackets are the reason the vendor typed on its invoice')
    await fit(page, 'buying-invoice-reason', ['section[aria-label="Invoices the vendor made"]'], [LOOKS[0], LOOKS[1], LOOKS[2], LOOKS[4], LOOKS[5]], made)
    await printOpensPdf(page, made.getByRole('button', { name: `Print invoice ${NO_A}` }), new RegExp(`/procure/orders/${poA.id}/shipments/${shipA}/invoice/pdf`))
  })

  test("Buying: a typed bank line that is not the vendor's saved bank gets the plain warning, and only that invoice does", async () => {
    test.setTimeout(180_000)
    const { page } = admin
    await page.goto(`/billing?tab=buying&po=${poB.id}`)
    const dlg = page.getByRole('dialog', { name: new RegExp(`^${esc(poB.number)}`) })
    await expect(dlg).toBeVisible()
    const made = dlg.locator('section[aria-label="Invoices the vendor made"]')
    await expect(made).toContainText(`Invoice ${NO_B}`)
    await expect(made).toContainText('₹21,240.00')
    await expect(made.getByText(WARNING)).toBeVisible()
    // At the order's price there is no reason to read.
    const match = dlg.locator('section[aria-label="Order, invoice and bill"]')
    await expect(match).not.toContainText('The words in brackets')
    await expect(match).not.toContainText(WHY)
    await fit(page, 'buying-bank-warning', ['section[aria-label="Invoices the vendor made"]'], [LOOKS[0], LOOKS[1], LOOKS[2], LOOKS[4], LOOKS[5]], made)
    await printOpensPdf(page, made.getByRole('button', { name: `Print invoice ${NO_B}` }), new RegExp(`/procure/orders/${poB.id}/shipments/${shipB}/invoice/pdf`))

    // The warning follows the bank saved for the vendor: the company saves the account the vendor typed, and the warning is gone.
    await api(admin, 'patch', `/api/v1/billing/vendors/${vendorId}`, { bank: { ...SAVED_BANK, accountNo: '99900011122233' } })
    await page.goto(`/billing?tab=buying&po=${poB.id}`)
    await expect(page.getByRole('dialog', { name: new RegExp(`^${esc(poB.number)}`) }).locator('section[aria-label="Invoices the vendor made"]')).toContainText(`Invoice ${NO_B}`)
    await expect(page.getByText(WARNING)).toHaveCount(0)
  })

  test("a login without purchasing rights is not given the vendor's invoice PDF", async () => {
    expect(await statusOf(tech, `/api/v1/procure/orders/${poA.id}/shipments/${shipA}/invoice/pdf`)).toBe(403)
    expect(await statusOf(admin, `/api/v1/procure/orders/${poA.id}/shipments/${shipA}/invoice/pdf`)).toBe(200)
  })

  test('nothing on these screens prints a password, a token or a record id', async () => {
    const { page } = dealer
    await page.goto(`/portal/buying/${saleDealer.id}`)
    await expect(groupOf(page, saleDealer)).toBeVisible()
    const text = await page.locator('body').innerText()
    expect(text).not.toContain(PASSWORD)
    expect(text).not.toMatch(/token=|Bearer /)
    expect(text).not.toContain(saleDealer.invoice!.id)
    expect(text).not.toContain(product.id)
  })

  test('every screen looked at fits: no sideways scroll, the new buttons at least 36 px (32 px with a mouse), every button named', () => {
    expect(AUDIT, AUDIT.join('\n')).toEqual([])
  })
})
