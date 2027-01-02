import { test, expect as baseExpect, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { PASSWORD, signIn } from './fixtures'

/**
 * The owner's whole vendor story (docs/VENDOR_SCM_PLAN.md), played in order with real clicks on one stack, as the Super Admin ("the
 * company"), the vendor's portal login, and the distributor, the dealer, another vendor and unrelated staff who must see nothing of it:
 *
 *  1. The company has many vendors; "Ram" of "RamCO Dealer Pvt Ltd" is made through the New vendor form and given a portal login.
 *  2. A purchase order, on credit, for 1,000 units; the vendor approves it and the company is told (toast, bell, list, journey).
 *  3. The credit limit starts at Rs 5,00,000 (a company setting); an order that passes it is refused with the two ways out; the company
 *     asks the vendor for a higher limit and the vendor approves; "pay in full instead" is never refused.
 *  4. The vendor invoices 1,000 units with their 1,000 serial numbers and dispatches by courier; both sides follow the courier; nobody
 *     else (another vendor, a distributor, a dealer, unrelated staff) can open the invoice or the courier, direct addresses included.
 *  5. The company checks the 1,000 serial numbers (imported from a file): correct, wrong, missing, duplicate; the damaged units are
 *     marked; "Report to vendor now" returns them and the vendor sees the claim at once.
 *  6. The company sells the vendor's units to a distributor, a dealer and a customer; each buyer sees only its own invoice; the vendor
 *     never sees a buyer, an invoice of the company or a sale price, on any page or in any answer its browser received; and no buyer
 *     sees the vendor's invoice or courier.
 *
 * Every screen is photographed at 1440 px wide in the light theme and at 390 px in the dark theme (VSTORY_SHOTS=<folder>). The steps, the
 * timings of the heavy ones and what failed are written to VSTORY_OUT/story.json. A run signs in seven times (the limit is 30 per 15 minutes).
 */

// A page on a busy machine can take ten seconds and more to draw an answer the server gave in a tenth of one; a missing one is still caught.
const expect = baseExpect.configure({ timeout: 30_000 })
const SHOTS = process.env.VSTORY_SHOTS || ''
const OUT = process.env.VSTORY_OUT || SHOTS
const stamp = Date.now()
const tag = String(stamp).slice(-6)

// ---------------------------------------------------------------------------------------------- the story's own bookkeeping

const story = { steps: 0, passed: 0, failed: [] as string[], timings: [] as string[], notes: [] as string[], phone: [] as string[] }
const log = (s: string) => console.log(`STORY ${new Date().toISOString().slice(11, 23)} ${s}`)

/** One thing the story checks. A failed one is written down and the story goes on, unless the rest cannot. */
async function step(name: string, fn: () => Promise<void>, critical = false) {
  story.steps++
  const t0 = Date.now()
  try {
    await fn()
    story.passed++
    const ms = Date.now() - t0
    log(`ok   ${name} (${ms} ms)`)
    if (ms > 20_000) note(`slow step, ${Math.round(ms / 1000)} s: ${name}`)
  } catch (e) {
    const msg = (e as Error).message.split('\n').slice(0, 6).join(' | ').slice(0, 700)
    story.failed.push(`${name}: ${msg}`)
    log(`FAIL ${name}: ${msg}`)
    // Where every window was when it failed, and whether the browser still counted it as the one in front.
    for (const w of everyone) {
      const state = await w.page.evaluate(() => `${document.visibilityState}, ${document.hasFocus() ? 'focused' : 'not focused'}`).catch(() => 'no answer')
      log(`     window ${w.key}: ${state}`)
    }
    if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); for (const w of everyone) await w.page.screenshot({ path: `${SHOTS}/FAIL-${story.failed.length}-${w.key}.png` }).catch(() => undefined) }
    if (critical) throw e
  }
}
async function timed<T>(label: string, fn: () => Promise<T>): Promise<T> {
  const t0 = Date.now()
  const r = await fn()
  const ms = Date.now() - t0
  story.timings.push(`${label}: ${ms} ms`)
  log(`time ${label}: ${ms} ms`)
  return r
}
const note = (s: string) => { story.notes.push(s); log(`note ${s}`) }

// ---------------------------------------------------------------------------------------------- people

type Seen = { url: string; status: number; body: string }
type Who = { key: string; ctx: BrowserContext; page: Page; auth: { authorization: string }; problems: string[]; seen: Seen[] }
const everyone: Who[] = []

async function open(browser: Browser, key: string, capture = false) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  // The month-end backup reminder opens a dialog over an admin's page in the first days of a month: "Remind me later".
  await ctx.addInitScript(() => { try { sessionStorage.setItem('backup:later', '1') } catch { /* private mode */ } })
  // Notification toasts open at the top right over the page's buttons: the presses go through them.
  await ctx.addInitScript(() => document.addEventListener('DOMContentLoaded', () => {
    const s = document.createElement('style')
    s.textContent = '[data-sonner-toaster], [data-sonner-toast] { pointer-events: none !important; }'
    document.head.appendChild(s)
  }))
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'])
  const page = await ctx.newPage()
  const problems: string[] = []
  const seen: Seen[] = []
  page.on('console', (m) => {
    if (m.type() !== 'error') return
    // A refused answer (4xx) is logged by the browser too: it is the server saying no, not a fault of the page.
    if (/status of 4\d\d/.test(m.text())) return
    problems.push(`console: ${m.text()}`)
  })
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
  page.on('response', async (r) => {
    const u = new URL(r.url())
    if (!u.pathname.startsWith('/api/')) return
    if (r.status() >= 500) problems.push(`http ${r.status()} ${r.request().method()} ${u.pathname}`)
    if (!capture) return
    try {
      if (!/json|text/.test(r.headers()['content-type'] || '')) return
      seen.push({ url: u.pathname + u.search, status: r.status(), body: await r.text() })
    } catch { /* the page moved on before the body was read */ }
  })
  // What the server pushes over the live connection is read as well, as an answer.
  page.on('websocket', (ws) => ws.on('framereceived', (f) => { if (capture && typeof f.payload === 'string') seen.push({ url: `websocket ${new URL(ws.url()).pathname}`, status: 200, body: f.payload }) }))
  const who: Who = { key, ctx, page, auth: { authorization: '' }, problems, seen }
  everyone.push(who)
  return who
}

async function person(browser: Browser, key: string, email: string, capture = false) {
  const who = await open(browser, key, capture)
  const authed = who.page.waitForRequest((r) => r.url().includes('/api/v1/') && !!r.headers().authorization, { timeout: 90_000 })
  await signIn(who.page, email)
  who.auth = { authorization: (await authed).headers().authorization }
  return who
}

const api = async <T,>(who: Who, method: 'get' | 'post' | 'put' | 'patch' | 'delete', url: string, data?: unknown): Promise<T> => {
  const res = await who.page.request[method](url, { headers: who.auth, data })
  if (!res.ok()) throw new Error(`${method.toUpperCase()} ${url} -> ${res.status()} ${(await res.text()).slice(0, 300)}`)
  return (await res.json()).data as T
}
const statusOf = async (who: Who, url: string, method: 'get' | 'post' = 'get', data?: unknown) => (await who.page.request[method](url, { headers: who.auth, data })).status()

// ---------------------------------------------------------------------------------------------- pictures

/** 1440 px light, then 390 px dark, of whatever is on the screen; what runs past the phone's edge is written down. */
async function snap(who: Who, name: string) {
  if (!SHOTS) return
  mkdirSync(SHOTS, { recursive: true })
  const p = who.page
  await p.waitForTimeout(250)
  await p.screenshot({ path: `${SHOTS}/${name}-1440-light.png` }).catch(() => undefined)
  const size = p.viewportSize() || { width: 1440, height: 1000 }
  await p.setViewportSize({ width: 390, height: 844 })
  await p.evaluate(() => document.documentElement.classList.add('dark'))
  await p.waitForTimeout(450)
  const over = await p.evaluate(() => {
    const worst = (e: Element | null) => (e ? (e as HTMLElement).scrollWidth - (e as HTMLElement).clientWidth : 0)
    const wide = [...document.querySelectorAll('[role=dialog] *, main *')].filter((e) => {
      const r = e.getBoundingClientRect()
      if (r.width === 0 || r.right <= window.innerWidth + 1) return false
      for (let q = e.parentElement; q; q = q.parentElement) { if (/auto|scroll|hidden|clip/.test(getComputedStyle(q).overflowX) && q.getBoundingClientRect().right <= window.innerWidth + 1) return false }
      return true
    })
    return { page: Math.max(worst(document.documentElement), worst(document.body)), wide: wide.slice(0, 3).map((e) => `${e.tagName.toLowerCase()}.${String(e.className).slice(0, 40)}`) }
  }).catch(() => ({ page: 0, wide: [] as string[] }))
  if (over.page > 0 || over.wide.length) story.phone.push(`${name}: page ${over.page}px past the edge; ${over.wide.join(', ')}`)
  await p.screenshot({ path: `${SHOTS}/${name}-390-dark.png` }).catch(() => undefined)
  await p.evaluate(() => document.documentElement.classList.remove('dark'))
  await p.setViewportSize(size)
  await p.waitForTimeout(200)
}

// ---------------------------------------------------------------------------------------------- the story's data

const RAM = { name: 'Ram', company: 'RamCO Dealer Pvt Ltd', login: 'Ram at RamCO', email: `ram.${stamp}@example.com`, phone: `98400${tag.slice(-5)}` }
const CAM = `Turret Camera ${tag}`
const SERIAL = (n: number) => `TC${tag}-${String(n).padStart(4, '0')}`
const UNITS = 1000
const WRONG = [`ZZ${tag}-A`, `ZZ${tag}-B`]
const DAMAGED = [101, 102, 103].map(SERIAL)
const MISSING = Array.from({ length: 10 }, (_, i) => SERIAL(991 + i))
const INVOICE_NO = `RC/26-27/${tag.slice(-4)}`
const TRACKING = `BD${tag}77`
const COURIER = 'Blue Dart'
const NOTE = 'Please send with two copies of the invoice'
/** A valid courier step: what a person who may not record it sends, so the refusal is the answer and not a complaint about the body. */
const STEP = { status: 'in_transit' }

type Made = { id: string; number: string }
const po: Record<'one' | 'two' | 'three', Made> = { one: { id: '', number: '' }, two: { id: '', number: '' }, three: { id: '', number: '' } }
let ramId = ''
let otherRamId = ''
let productId = ''
let shipmentId = ''
let grn = ''
let damageClaim = { id: '', number: '' }
let shortClaim = { id: '', number: '' }
let admin: Who
let ram: Who
let otherVendor: Who
let dist: Who
let dealer: Who
let sales: Who
let tech: Who
/** What the company sold the vendor's units for, and to whom: none of it may ever reach the vendor. */
const sold = { words: [] as string[], patterns: [] as RegExp[] }
const buyers = { distributor: '', dealer: '', distInvoice: '', dealerInvoice: '', retailNo: '', directNo: '', directCustomer: '' }

const sheetOf = (p: Page, n: Made) => p.getByRole('dialog', { name: new RegExp(`^${n.number.replace(/[/]/g, '\\/')}`) })
const list = (p: Page) => p.getByRole('list', { name: 'Purchase orders' })
const rowOf = (p: Page, n: Made) => list(p).locator('li', { hasText: n.number })
const bell = (p: Page) => p.getByRole('button', { name: /^Notifications/ })
const courierOf = (s: Page | Locator) => s.getByLabel('Courier', { exact: true })
const receiveOf = (p: Page) => p.getByRole('dialog', { name: /^(PO|GRN)\// }).getByRole('region', { name: 'Receive goods' })
const chip = (scope: Locator, label: RegExp) => scope.getByRole('button', { name: label })

/** One line of an order: the product, its quantity, and its price in rupees before GST (18% is the default). */
async function addLine(dialog: Locator, name: string, qty: string, price: string) {
  // The product is picked from the list the search shows, as a person does: a name typed and added before the list
  // arrives becomes a free text line that is linked to no product, and its goods would never reach the stock.
  await dialog.getByLabel('Search product by name, SKU or HSN, or scan a barcode').fill(name)
  await dialog.getByRole('option', { name: new RegExp(name) }).first().click()
  await dialog.getByLabel('Quantity to add').fill(qty)
  await dialog.getByRole('button', { name: /^Add to order/ }).click()
  await dialog.getByLabel(`Price of ${name}`).fill(price)
}

/** A new purchase order, started from Ram's own window: the form opens with Ram chosen. */
async function newOrderFromRam(page: Page) {
  await page.goto(`/billing?tab=vendors&vendor=${ramId}`)
  await page.getByRole('button', { name: 'Purchase order', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'New purchase order' })
  await expect(dialog.getByLabel('Vendor', { exact: true })).toHaveValue(ramId)
  return dialog
}

async function send(page: Page, dialog: Locator): Promise<Made> {
  const made = page.waitForResponse((r) => r.url().endsWith('/api/v1/procure/orders') && r.request().method() === 'POST')
  await dialog.getByRole('button', { name: 'Send to vendor' }).click()
  const res = await made
  expect(res.status()).toBe(201)
  const o = (await res.json()).data
  return { id: o.id, number: o.number }
}

/** A .csv with a heading and one serial number a row. */
const csv = (serials: string[]) => Buffer.from(`Serial\n${serials.join('\n')}\n`)
const ymdIn = (days: number) => new Date(Date.now() + 5.5 * 36e5 + days * 864e5).toISOString().slice(0, 10)

// ---------------------------------------------------------------------------------------------- the story

// The story takes its own pictures and writes its own account of every step. Its seven windows are not traced: a trace
// of each would be written into test-results, which another run of Playwright in this folder may clear half way.
test.use({ trace: 'off', screenshot: 'off' })

test.describe('The owner\u2019s vendor story, start to finish', () => {
  test.describe.configure({ mode: 'serial', timeout: 300_000 })
  test.use({ actionTimeout: 30_000 })

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(180_000)
    admin = await person(browser, 'admin', 'admin@demo.local')
    // The last step reads every page and answer of the distributor and the dealer for the vendor's name. A product the company itself called after
    // the vendor ("RamCO Turret Camera": another story's data, when two stories are run on one stack) stands on their stock, report and catalogue
    // pages whatever the system does, and would fail that step three minutes from now as if the vendor had leaked. So the story asks for a company
    // that has none, and says why at once.
    const named = await api<{ name: string }[]>(admin, 'get', `/api/v1/products?q=${encodeURIComponent('RamCO')}`)
    expect(named.map((p) => p.name), 'this company already has a product named after the vendor (left by another story on this stack): run this story on a fresh stack').toEqual([])
  })

  test.afterAll(async () => {
    const problems = everyone.flatMap((w) => w.problems.map((p) => `${w.key}: ${p}`))
    if (problems.length) story.failed.push(`problems in the browser: ${problems.slice(0, 8).join(' | ').slice(0, 900)}`)
    if (OUT) {
      mkdirSync(OUT, { recursive: true })
      writeFileSync(`${OUT}/story.json`, JSON.stringify({ steps: story.steps, passed: story.passed, failed: story.failed, timings: story.timings, notes: story.notes, phone: story.phone }, null, 2))
    }
    log(`SUMMARY steps ${story.steps}, passed ${story.passed}, failed ${story.failed.length}`)
    for (const w of everyone) await w.ctx.close().catch(() => undefined)
  })

  // ------------------------------------------------------------------------------------------ 1. many vendors; Ram of RamCO

  test('1. the company has many vendors; Ram of RamCO Dealer Pvt Ltd is made through the form and given a portal login', async ({ browser }) => {
    const { page } = admin
    await step('the New vendor form makes Ram of RamCO Dealer Pvt Ltd', async () => {
      await page.goto('/billing?tab=vendors&add=1')
      const form = page.getByRole('dialog', { name: 'New vendor' })
      await form.getByLabel('Name', { exact: true }).fill(RAM.name)
      await form.getByLabel('Company').fill(RAM.company)
      await form.getByLabel('Contact person').fill('Ram')
      await form.getByLabel('Phone', { exact: true }).fill(RAM.phone)
      await form.getByLabel('Email').fill(RAM.email)
      await form.getByLabel('Credit days').fill('30')
      // It has no limit of its own: the form says what happens then, from the server's setting.
      await expect(form.getByText(/Blank: the company's default, ₹5,00,000/)).toBeVisible()
      await snap(admin, '01a-new-vendor')
      const made = page.waitForResponse((r) => r.url().endsWith('/api/v1/billing/vendors') && r.request().method() === 'POST')
      await form.getByRole('button', { name: 'Save vendor' }).click()
      ramId = (await (await made).json()).data.id
      expect(ramId).toBeTruthy()
    }, true)

    await step('there are other vendors, one also called Ram (another company): the list tells them apart', async () => {
      otherRamId = (await api<{ id: string }>(admin, 'post', '/api/v1/billing/vendors', { name: 'Ram', company: 'Ram Electricals', phone: `98401${tag.slice(-5)}` })).id
      await api(admin, 'post', '/api/v1/billing/vendors', { name: `Chennai Electronics ${tag}`, phone: `98402${tag.slice(-5)}` })
      productId = (await api<{ id: string }>(admin, 'post', '/api/v1/products', { name: CAM, price: 7777, purchasePrice: 300, gstRate: 18, trackStock: true, openingStock: 0 })).id
      await page.goto('/billing?tab=vendors')
      await page.getByPlaceholder(/^Search name, phone/).fill('Ram')
      await expect(page.getByText(RAM.company).first()).toBeVisible()
      await expect(page.getByText('Ram Electricals').first()).toBeVisible()
      // The search narrows the list (the others go), and the two Rams are told apart by their companies.
      await expect(page.getByText('Bharat Cables & Accessories')).toHaveCount(0)
      await snap(admin, '01b-vendors-many')
    })

    await step('Give a login: the invitation is made in the vendor window', async () => {
      await page.goto(`/billing?tab=vendors&vendor=${ramId}`)
      const portal = page.locator('section', { has: page.getByRole('heading', { name: 'Partner portal' }) })
      await portal.getByRole('button', { name: 'Give a login' }).click()
      await portal.getByLabel('Name', { exact: true }).fill(RAM.login)
      await portal.getByLabel('Email', { exact: true }).fill(RAM.email)
      const made = page.waitForResponse((r) => /\/partners\/vendor\/[a-f0-9]{24}\/logins$/.test(new URL(r.url()).pathname) && r.request().method() === 'POST')
      await snap(admin, '01c-give-a-login')
      await portal.getByRole('button', { name: 'Send invitation' }).click()
      const res = await made
      expect(res.status()).toBe(201)
      const data = (await res.json()).data as { devInviteLink?: string; login?: { devInviteLink?: string } }
      const link = data.devInviteLink || data.login?.devInviteLink || ''
      expect(link, 'the invitation link the server returns outside production').toContain('token=')
      const token = new URL(link).searchParams.get('token') || ''
      // The vendor opens the link in a browser of its own and sets its password on the real page.
      ram = await open(browser, 'vendor', true)
      const v = ram.page
      await v.goto(`/accept-invite?token=${token}`)
      await v.getByLabel('New password').and(v.locator('input')).fill(PASSWORD)
      await v.getByLabel('Confirm password').and(v.locator('input')).fill(PASSWORD)
      const authed = v.waitForRequest((r) => r.url().includes('/api/v1/') && !!r.headers().authorization, { timeout: 60_000 })
      await v.getByRole('button', { name: 'Activate account' }).click()
      await v.waitForURL(/\/portal/)
      ram.auth = { authorization: (await authed).headers().authorization }
      await expect(v.getByRole('link', { name: 'Orders', exact: true }).first()).toBeVisible()
      await snap(ram, '01d-vendor-portal-home')
    }, true)
  })

  // ------------------------------------------------------------------------------------------ 2. the purchase order and its approval

  test('2. the company raises a purchase order on credit to Ram; Ram approves it; the company is told', async () => {
    const { page } = admin
    let dialog: Locator
    await step('the order form opens from the vendor with Ram chosen; the limit card shows the company default of Rs 5,00,000', async () => {
      dialog = await newOrderFromRam(page)
      const vendor = dialog.getByLabel('Vendor', { exact: true })
      await expect(vendor.locator(`option[value="${ramId}"]`)).toHaveText(new RegExp(`^Ram · ${RAM.company}`))
      await expect(vendor.locator(`option[value="${otherRamId}"]`)).toHaveText(/^Ram · Ram Electricals/)
      await expect(dialog.getByLabel('Days to pay after the bill')).toHaveValue('30')
      const card = dialog.getByRole('region', { name: 'Credit from Ram' })
      await expect(card).toContainText("The company's default limit")
      await expect(card).toContainText('₹5,00,000.00')
    }, true)

    const unlinked = () => dialog.getByRole('status').filter({ hasText: 'not linked to a product' })
    await step('a line typed in (freight, say) instead of picked from the list is taken, but the form says nothing on it will go into stock', async () => {
      await dialog.getByLabel('Search product by name, SKU or HSN, or scan a barcode').fill('Freight and packing')
      await dialog.getByRole('button', { name: /^Add to order/ }).click()
      try {
        await expect(unlinked()).toContainText('“Freight and packing” is not linked to a product')
        await snap(admin, '02a0-unlinked-line')
      } finally {
        await dialog.getByRole('button', { name: 'Remove Freight and packing' }).click() // the order goes on without it, whatever was seen
      }
      await expect(unlinked()).toHaveCount(0)
    })

    await step('1,000 units on credit with a note to the vendor: the total and the limit after it are worked out from the server', async () => {
      await addLine(dialog, CAM, String(UNITS), '300')
      await expect(unlinked(), 'a product picked from the list is linked').toHaveCount(0)
      await dialog.getByLabel('Note to the vendor (optional)').fill(NOTE)
      await expect(dialog.getByRole('radio', { name: 'On credit' })).toBeChecked()
      await expect(dialog).toContainText('₹3,54,000.00')
      const card = dialog.getByRole('region', { name: 'Credit from Ram' })
      await expect(card.getByRole('alert')).toHaveCount(0)
      await snap(admin, '02a-new-order')
      po.one = await send(page, dialog)
      await expect(page.getByText(`${po.one.number} sent to Ram`)).toBeVisible()
    }, true)

    await step('the order sheet says it waits for the vendor, with our note, and when we are told', async () => {
      const sheet = sheetOf(page, po.one)
      const region = sheet.getByRole('region', { name: 'Vendor', exact: true })
      await expect(region).toContainText('Waiting for vendor to approve')
      await expect(region).toContainText(`Your note to the vendor: ${NOTE}`)
      await expect(region).toContainText('You are told as soon as they approve or decline it')
      await snap(admin, '02b-order-sent')
      await page.keyboard.press('Escape')
      await expect(rowOf(page, po.one)).toContainText('Waiting for vendor to approve')
    })

    await step('the vendor sees the order with our note, its terms, and only its own orders', async () => {
      const v = ram.page
      await api(admin, 'post', '/api/v1/procure/orders', { vendorId: otherRamId, terms: 'advance', items: [{ name: `Other Ram item ${tag}`, qty: 1, unitPrice: 100 }] })
      await v.goto('/portal/orders')
      await expect(v.getByRole('link', { name: po.one.number })).toBeVisible()
      await expect(v.locator('main')).not.toContainText('Ram Electricals')
      await v.getByRole('link', { name: po.one.number }).click()
      await expect(v.getByText('Waiting for your answer')).toBeVisible()
      await expect(v.getByText(`Note from us: ${NOTE}`)).toBeVisible()
      await expect(v.getByText(/On credit/).first()).toBeVisible()
      await expect(v.getByText('₹3,54,000.00').first()).toBeVisible()
      await snap(ram, '02c-vendor-order')
    })

    await step('the vendor approves: the company has the toast, the bell and the list row at once, without a reload', async () => {
      await page.goto('/billing?tab=buying&view=orders')
      await expect(rowOf(page, po.one)).toContainText('Waiting for vendor to approve')
      const v = ram.page
      await v.getByRole('button', { name: 'Approve order' }).click()
      await expect(v.getByText(`You approved ${po.one.number}`).first()).toBeVisible()
      await expect(page.getByText(`Ram approved ${po.one.number}`).first()).toBeVisible()
      await expect(rowOf(page, po.one)).toContainText('Approved by vendor')
      await expect(rowOf(page, po.one)).toContainText(`by ${RAM.login}`)
      await snap(admin, '02d-company-told')
      await bell(page).click()
      const menu = page.getByRole('menu')
      await expect(menu).toContainText(`Ram approved ${po.one.number}`)
      await snap(admin, '02e-company-bell')
      await page.keyboard.press('Escape')
      // A notice of an approval never says that an email went: there is no mail channel for it.
      const notices = await api<{ items: { title: string; body?: string }[] }>(admin, 'get', '/api/v1/notifications')
      const mine = notices.items.filter((n) => n.title.includes(po.one.number))
      expect(mine.length).toBeGreaterThan(0)
      expect(JSON.stringify(mine)).not.toMatch(/e-?mail(ed)? (sent|was sent)|sent (you )?an e-?mail/i)
    }, true)
  })

  // ------------------------------------------------------------------------------------------ 3. the credit limit

  test('3. the limit starts at Rs 5,00,000; an order past it is refused with two ways out; the vendor raises it; pay in full is never refused', async () => {
    const { page } = admin
    const card = (d: Locator) => d.getByRole('region', { name: 'Credit from Ram' })
    await step('Billing settings hold the company default, Rs 5,00,000, and the vendor\u2019s window shows it as the starting limit', async () => {
      await page.goto('/billing?tab=settings')
      await expect(page.getByLabel('Default credit limit with a new vendor (₹)')).toHaveValue('500000')
      await page.goto(`/billing?tab=vendors&vendor=${ramId}`)
      const credit = page.locator('section', { has: page.getByRole('heading', { name: 'Credit from this vendor' }) })
      await expect(credit).toContainText('₹5,00,000.00')
      await expect(credit).toContainText('The company default, until it sets its own')
      await expect(credit).toContainText('₹3,54,000.00')
      await snap(admin, '03a-vendor-credit')
    })

    await step('the vendor\u2019s own Credit page shows the starting limit and what the company owes and has ordered', async () => {
      const v = ram.page
      await v.goto('/portal/credit')
      await expect(v.getByText('Starting limit: you have not set your own')).toBeVisible()
      await expect(v.getByText('₹5,00,000.00').first()).toBeVisible()
      await expect(v.getByText('₹3,54,000.00').first()).toBeVisible()
      await snap(ram, '03b-vendor-credit')
    })

    let dialog: Locator
    await step('600 more units on credit would pass the limit: the screen says so, and the server refuses with the amounts and two ways out', async () => {
      dialog = await newOrderFromRam(page)
      await addLine(dialog, CAM, '600', '300') // ₹2,12,400 with GST: ₹3,54,000 + ₹2,12,400 = ₹5,66,400
      await expect(card(dialog).getByRole('alert')).toContainText("past the company's default limit of ₹5,00,000.00")
      const refused = page.waitForResponse((r) => r.url().endsWith('/api/v1/procure/orders') && r.request().method() === 'POST')
      await dialog.getByRole('button', { name: 'Send to vendor' }).click()
      expect((await refused).status()).toBe(409)
      const alert = card(dialog).getByRole('alert')
      await expect(alert).toContainText("past the company's default limit of ₹5,00,000.")
      await expect(alert).toContainText('room left: ₹1,46,000')
      await expect(alert.getByRole('button', { name: 'Pay in full instead' })).toBeVisible()
      await expect(alert.getByRole('button', { name: 'Ask Ram for a higher limit' })).toBeVisible()
      await snap(admin, '03c-refused')
      const mine = (await api<{ vendorId: string }[]>(admin, 'get', '/api/v1/procure/orders')).filter((o) => String(o.vendorId) === ramId)
      expect(mine, 'the refused order was not made').toHaveLength(1)
    }, true)

    await step('on a phone the refusal comes into view: the card that says why is not left below the fold', async () => {
      await page.setViewportSize({ width: 390, height: 844 })
      try {
        await dialog.getByLabel('Vendor', { exact: true }).scrollIntoViewIfNeeded() // the top of the form: where the person was looking
        const alert = card(dialog).getByRole('alert')
        await expect(alert, 'out of sight from the top of the form').not.toBeInViewport()
        const again = page.waitForResponse((r) => r.url().endsWith('/api/v1/procure/orders') && r.request().method() === 'POST')
        await dialog.getByRole('button', { name: 'Send to vendor' }).click()
        expect((await again).status()).toBe(409)
        await expect(alert, 'the refusal is brought into view').toBeInViewport()
      } finally {
        await page.setViewportSize({ width: 1440, height: 900 })
      }
    })

    await step('Ask the vendor for a higher limit: the amount and the reason are filled in from the server\u2019s figures', async () => {
      await card(dialog).getByRole('alert').getByRole('button', { name: 'Ask Ram for a higher limit' }).click()
      const ask = page.getByRole('dialog', { name: 'Ask Ram for more credit' })
      await expect(ask.getByLabel('How much more (₹)')).toHaveValue('66400')
      await expect(ask.getByLabel('Why (they see this)')).toHaveValue(/I need room for a purchase order of ₹2,12,400/)
      await snap(admin, '03d-ask-more')
      await ask.getByRole('button', { name: 'Send request' }).click()
      await expect(page.getByText('Sent to Ram: the limit changes when they approve')).toBeVisible()
      await expect(card(dialog)).toContainText('Waiting for Ram to answer CLR/')
    }, true)

    await step('the vendor approves the amount in its portal; the company is told at once; the limit is the vendor\u2019s own now', async () => {
      const v = ram.page
      await v.goto('/portal/credit')
      await expect(v.getByText('We ask for more credit')).toBeVisible()
      await expect(v.getByText(/from ₹5,00,000\.00 to ₹5,66,400\.00 \(₹66,400\.00 more\)/)).toBeVisible()
      await snap(ram, '03e-vendor-asked')
      await v.getByRole('button', { name: 'Answer' }).click()
      await v.getByRole('button', { name: /^Approve ₹5,66,400/ }).click()
      await expect(v.getByText('Approved: your credit limit is changed')).toBeVisible()
      await expect(page.getByText(/Ram approved your request for more credit/).first()).toBeVisible({ timeout: 20_000 })
      const c = await api<{ limit: number; ownLimit: number; isDefault: boolean }>(admin, 'get', `/api/v1/procure/vendors/${ramId}/credit`)
      expect(c).toMatchObject({ limit: 56640000, ownLimit: 56640000, isDefault: false })
      await snap(admin, '03f-company-told-of-limit')
    }, true)

    await step('the same order then goes through, and takes the company to 100% of the new limit: both sides are told once', async () => {
      await expect(card(dialog).getByRole('alert')).toHaveCount(0)
      const titles = async (w: Who) => (await api<{ items: { title: string }[] }>(w, 'get', '/api/v1/notifications')).items.map((n) => n.title)
      const told = async () => ({ company: (await titles(admin)).filter((t) => t === "100% of Ram's credit limit is used").length, vendor: (await titles(ram)).filter((t) => /has used 100% of your credit limit$/.test(t)).length })
      const before = await told() // a stack that was used before (another vendor called Ram) may hold such notices already
      po.two = await send(page, dialog)
      await expect(page.getByText(new RegExp(`100% of Ram's credit limit is used`)).first()).toBeVisible()
      await expect.poll(async () => (await told()).company - before.company, { timeout: 20_000 }).toBeGreaterThanOrEqual(1)
      await page.waitForTimeout(800) // a second, duplicate notice would be here by now
      const after = await told()
      expect(after.company - before.company, 'the company is told once').toBe(1)
      expect(after.vendor - before.vendor, 'the vendor is told once').toBe(1)
      await snap(admin, '03g-at-100')
    })

    await step('the limit is used up: a small credit order is refused, and "Pay in full instead" sends it as a full payment that is never refused', async () => {
      const d = await newOrderFromRam(page)
      await addLine(d, CAM, '100', '300') // ₹35,400 with GST
      await d.getByRole('button', { name: 'Send to vendor' }).click()
      const alert = card(d).getByRole('alert')
      await expect(alert).toContainText('room left: ₹0')
      await alert.getByRole('button', { name: 'Pay in full instead' }).click()
      await expect(card(d)).toContainText("Paid in full: this is not counted against Ram's credit limit.")
      await expect(d.getByRole('radio', { name: 'Full payment' })).toBeChecked()
      await expect(d.getByRole('radio', { name: 'Advance' })).toBeChecked()
      await snap(admin, '03h-pay-in-full')
      po.three = await send(page, d)
      const c = await api<{ limit: number; committed: number }>(admin, 'get', `/api/v1/procure/vendors/${ramId}/credit`)
      expect(c).toMatchObject({ limit: 56640000, committed: 56640000 })
    })

    await step('the vendor approves the other two orders; a full-payment order reads as such on its page', async () => {
      const v = ram.page
      for (const n of [po.two, po.three]) {
        await v.goto(`/portal/orders/${n.id}`)
        await v.getByRole('button', { name: 'Approve order' }).click()
        await expect(v.getByText(`You approved ${n.number}`).first()).toBeVisible()
      }
      await expect(v.getByText(/Full payment|in advance/i).first()).toBeVisible()
      await snap(ram, '03i-vendor-full-payment-order')
    })

    await step('the company pays the full-payment order in full: the vendor sees it paid, and the credit limit is not touched', async () => {
      await page.goto(`/billing?tab=buying&po=${po.three.id}`)
      const sheet = sheetOf(page, po.three)
      await sheet.getByRole('button', { name: 'Pay', exact: true }).click()
      await expect(sheet.getByLabel('Amount ₹')).toHaveValue('35400') // the whole order with GST, from the server
      await sheet.getByLabel('Paid by').selectOption('Cash')
      await sheet.getByRole('button', { name: 'Record payment' }).click()
      await expect(page.getByText(`Paid ₹35,400.00 against ${po.three.number}`).first()).toBeVisible()
      await expect(sheet.getByRole('region', { name: 'Payment' })).toContainText('Paid')
      const v = ram.page
      await v.goto(`/portal/orders/${po.three.id}`)
      await expect(v.locator('main')).toContainText(/Paid to you\s*₹35,400\.00/)
      const c = await api<{ limit: number; committed: number }>(admin, 'get', `/api/v1/procure/vendors/${ramId}/credit`)
      expect(c, 'a payment in full never counted against the limit').toMatchObject({ limit: 56640000, committed: 56640000 })
      await snap(ram, '03j-vendor-sees-full-payment')
    })
  })

  // ------------------------------------------------------------------------------------------ 4. the invoice, the dispatch and the courier

  test('4. the vendor invoices 1,000 units with their serial numbers and dispatches by courier; both sides follow the courier', async () => {
    const v = ram.page
    await step('the vendor reads 1,000 serial numbers from a file, gives its invoice and the courier, and saves: fast, and the amount comes from the order', async () => {
      await v.goto(`/portal/orders/${po.one.id}`)
      await v.getByRole('button', { name: 'Mark dispatched' }).click()
      await v.getByLabel('Transport or courier').fill(COURIER)
      await v.getByLabel('Tracking or LR no. (optional)').fill(TRACKING)
      await v.getByLabel('Expected delivery (optional)').fill(ymdIn(3))
      await timed('the vendor reads 1,000 serial numbers from a file (until counted)', async () => {
        await v.locator('input[type=file][accept*=csv]').setInputFiles({ name: 'serials.csv', mimeType: 'text/csv', buffer: csv(Array.from({ length: UNITS }, (_, i) => SERIAL(i + 1))) })
        await expect(v.getByText(`Serial numbers (${UNITS} of ${UNITS})`)).toBeVisible()
      })
      await v.getByLabel('Invoice no.').fill(INVOICE_NO)
      await expect(v.getByText('This order is paid:')).toContainText('On credit: 30 days after the bill')
      await expect(v.getByText(/At the order's prices these items come to/)).toContainText('₹3,54,000.00')
      await v.getByRole('button', { name: 'Use this amount' }).click()
      await expect(v.getByLabel('Amount with GST (₹)')).toHaveValue('354000')
      await v.locator('input[type=file][accept*=pdf]').setInputFiles({ name: 'RC-invoice.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n% the vendor invoice\n') })
      await expect(v.getByText('RC-invoice.pdf')).toBeVisible()
      await snap(ram, '04a-vendor-dispatch-form')
      const saved = v.waitForResponse((r) => r.url().includes(`/portal/vendor/orders/${po.one.id}/dispatch`) && r.request().method() === 'POST')
      await timed('the vendor saves the dispatch with 1,000 serial numbers and its invoice', async () => {
        await v.getByRole('button', { name: 'Save dispatch' }).click()
        expect((await saved).status()).toBe(200)
        await expect(v.getByText(`${po.one.number} marked dispatched`)).toBeVisible()
      })
      const dispatches = v.locator('section', { has: v.getByRole('heading', { name: 'Dispatches', exact: true }) })
      await expect(dispatches).toContainText(COURIER)
      await expect(dispatches).toContainText(`Invoice ${INVOICE_NO}`)
      await expect(dispatches).toContainText('On credit: 30 days after the bill')
      await dispatches.getByRole('button', { name: `Show ${UNITS} serials` }).click()
      await expect(dispatches).toContainText(SERIAL(UNITS))
      await snap(ram, '04b-vendor-dispatched')
      shipmentId = (await api<{ shipments: { id: string }[] }>(ram, 'get', `/api/v1/portal/vendor/orders/${po.one.id}`)).shipments[0].id
    }, true)

    await step('the company is told of the dispatch and sees the vendor\u2019s invoice and the courier on the order', async () => {
      const { page } = admin
      await page.goto(`/billing?tab=buying&po=${po.one.id}`)
      const sheet = sheetOf(page, po.one)
      await expect(sheet.getByRole('region', { name: 'Vendor', exact: true })).toContainText('Dispatched')
      await expect(sheet).toContainText(`Invoice ${INVOICE_NO}`)
      await expect(sheet).toContainText('On credit: 30 days after the bill')
      const track = courierOf(sheet)
      await expect(track).toContainText('Updated by the vendor')
      await expect(track).toContainText('Not read from the courier')
      await expect(track.getByRole('link', { name: new RegExp(COURIER) })).toHaveAttribute('href', /^https:\/\/www\.bluedart\.com\//)
      await snap(admin, '04c-company-sees-dispatch')
    })

    await step('the vendor records "Picked up" and "In transit"; the company sees each with the vendor\u2019s word and time, and is told', async () => {
      const courier = courierOf(v)
      for (const [label, text] of [['Picked up by the courier', 'Picked up at the Chennai depot'], ['In transit', 'At the Salem hub']] as const) {
        await courier.getByLabel('Record the next step').selectOption({ label })
        await courier.getByLabel('Note (optional)').fill(text)
        await courier.getByRole('button', { name: 'Save step' }).click()
        await expect(courier.getByRole('list', { name: 'Courier steps' })).toContainText(label)
      }
      await expect(courier).toContainText(`Updated by ${RAM.login}`)
      await expect(courier.getByLabel('Record the next step').locator('option')).toHaveText(['Out for delivery', 'Delivered'])
      await snap(ram, '04d-vendor-courier')
      const { page } = admin
      await page.goto(`/billing?tab=buying&po=${po.one.id}`)
      const track = courierOf(sheetOf(page, po.one))
      await expect(track).toContainText('In transit')
      await expect(track).toContainText('At the Salem hub')
      await expect(track).toContainText('Updated by the vendor')
      await page.keyboard.press('Escape')
      await bell(page).click()
      await expect(page.getByRole('menu')).toContainText(`${po.one.number}: In transit`)
      await snap(admin, '04e-company-courier-bell')
      await page.keyboard.press('Escape')
    })

    await step('the company records "Out for delivery" itself; the vendor sees it as the company\u2019s word, without a person\u2019s name, and is told', async () => {
      const { page } = admin
      await page.goto(`/billing?tab=buying&po=${po.one.id}`)
      const track = courierOf(sheetOf(page, po.one))
      await track.getByLabel('Record the next step').selectOption({ label: 'Out for delivery' })
      await track.getByLabel('Note (optional)').fill('Rang the courier: out for delivery today')
      await track.getByRole('button', { name: 'Save step' }).click()
      await expect(page.getByText('Courier updated: the vendor is told')).toBeVisible()
      await v.reload()
      const courier = courierOf(v)
      await expect(courier).toContainText('Out for delivery')
      await expect(courier).toContainText('the company')
      await expect(courier).not.toContainText('Admin')
      await bell(v).click()
      await expect(v.getByRole('menu')).toContainText(`${po.one.number}: Out for delivery`)
      await v.keyboard.press('Escape')
      await courier.getByLabel('Record the next step').selectOption({ label: 'Delivered' })
      await courier.getByRole('button', { name: 'Save step' }).click()
      await expect(courier.getByRole('list', { name: 'Courier steps' })).toContainText('Delivered')
      await snap(ram, '04f-vendor-delivered')
    })
  })

  // ------------------------------------------------------------------------------------------ 5. nobody else sees the invoice or the courier

  test('5. nobody else can open the vendor\u2019s invoice or the courier: another vendor, a distributor, a dealer, staff without buying rights', async ({ browser }) => {
    otherVendor = await person(browser, 'other-vendor', 'vendor@demo.local', true)
    dist = await person(browser, 'distributor', 'distributor@demo.local', true)
    dealer = await person(browser, 'dealer', 'dealer@demo.local', true)
    sales = await person(browser, 'sales', 'sales@demo.local')
    tech = await person(browser, 'tech', 'tech@demo.local')
    const secrets = [INVOICE_NO, TRACKING, COURIER, 'RC-invoice.pdf', 'Salem hub', 'Chennai depot']
    // A distributor's or a dealer's own order to the company may carry the same PO/ number as one of the company's orders to a vendor
    // (each side numbers its own): so the order's number is looked for on the other vendor's and the staff's pages only.
    const withNumber = [...secrets, po.one.number]
    const bodyText = (p: Page) => p.locator('body').innerText()

    await step('another vendor: the order, its invoice and courier are not found, by API and by address; it does not even list it', async () => {
      const w = otherVendor
      expect(await statusOf(w, `/api/v1/portal/vendor/orders/${po.one.id}`)).toBe(404)
      expect(await statusOf(w, `/api/v1/portal/vendor/orders/${po.one.id}/shipments/${shipmentId}/status`, 'post', STEP)).toBe(404)
      const mine = await api<{ items: { id: string }[] }>(w, 'get', '/api/v1/portal/vendor/orders')
      expect(mine.items.map((o) => o.id)).not.toContain(po.one.id)
      await w.page.goto(`/portal/orders/${po.one.id}`)
      await w.page.waitForLoadState('networkidle')
      const text = await bodyText(w.page)
      for (const s of withNumber) expect(text, `other vendor's page shows ${s}`).not.toContain(s)
      await snap(w, '05a-other-vendor-direct-address')
    })

    await step('a distributor and a dealer: refused by API and by address, and their pages show nothing of the invoice or the courier', async () => {
      for (const w of [dist, dealer]) {
        expect(await statusOf(w, `/api/v1/portal/vendor/orders/${po.one.id}`), `${w.key} order`).toBe(403)
        expect(await statusOf(w, `/api/v1/portal/vendor/orders/${po.one.id}/shipments/${shipmentId}/status`, 'post', STEP), `${w.key} courier`).toBe(403)
        await w.page.goto(`/portal/orders/${po.one.id}`)
        await w.page.waitForLoadState('networkidle')
        const text = await bodyText(w.page)
        for (const s of secrets) expect(text, `${w.key}'s page shows ${s}`).not.toContain(s)
      }
      await snap(dist, '05b-distributor-direct-address')
    })

    await step('staff without buying rights (Sales, Technician): the order, its journey, the invoice and the courier are refused, and the Buying page shows nothing', async () => {
      for (const w of [sales, tech]) {
        expect(await statusOf(w, `/api/v1/procure/orders/${po.one.id}`), `${w.key} order`).toBe(403)
        expect(await statusOf(w, `/api/v1/procure/orders/${po.one.id}/journey`), `${w.key} journey`).toBe(403)
        expect(await statusOf(w, `/api/v1/procure/orders/${po.one.id}/shipments/${shipmentId}/status`, 'post', STEP), `${w.key} courier`).toBe(403)
        await w.page.goto(`/billing?tab=buying&po=${po.one.id}`)
        await w.page.waitForLoadState('networkidle')
        const text = await bodyText(w.page)
        for (const s of withNumber) expect(text, `${w.key}'s page shows ${s}`).not.toContain(s)
      }
      await snap(tech, '05c-staff-without-buying')
      // The notices of the dispatch and the courier went to whoever may see purchasing: never to these two.
      for (const w of [sales, tech]) {
        // Only what is about this vendor's orders: a dealer's own order notice in the demo data shares the PO/ number series.
        const n = await api<{ items: { type?: string; title: string; body?: string }[] }>(w, 'get', '/api/v1/notifications')
        const about = n.items.filter((x) => /^(purchase|portal|vendor)\./.test(x.type || '') || new RegExp(`${RAM.company}|${RAM.name} |${RAM.login}`).test(`${x.title} ${x.body || ''}`))
        expect(JSON.stringify(about), `${w.key}'s bell`).not.toMatch(new RegExp(`${po.one.number.replace(/[/]/g, '\\/')}|${INVOICE_NO.replace(/[/]/g, '\\/')}|${TRACKING}`))
      }
    })

  })

  // ------------------------------------------------------------------------------------------ 6. the company checks the 1,000 serial numbers

  test('6. the company checks the 1,000 serial numbers: correct, wrong, missing, duplicate; damaged units are marked; "Report to vendor now"', async () => {
    const { page } = admin
    const form = () => receiveOf(page)
    const listed = Array.from({ length: UNITS }, (_, i) => SERIAL(i + 1))
    // 990 of the vendor's list (the last 10 never came), two that are not on it, and one typed twice.
    const scanned = [...listed.slice(0, 990), ...WRONG, SERIAL(5)]

    await step('the receive form takes the vendor\u2019s dispatch; a file of 993 rows is read and compared in a moment: correct, wrong, missing, duplicate', async () => {
      await page.goto(`/billing?tab=buying&po=${po.one.id}`)
      await expect(form()).toBeVisible()
      await form().getByLabel('The vendor\u2019s dispatch they came with').selectOption(shipmentId)
      await expect(form().getByLabel('Inspect before it goes into stock')).toBeChecked()
      await timed('the company imports a file of 993 rows and the comparison shows its counts', async () => {
        await form().locator('input[type=file]').first().setInputFiles({ name: 'received.csv', mimeType: 'text/csv', buffer: csv(scanned) })
        await expect(form().getByText('992 serial numbers')).toBeVisible()
        await expect(chip(form(), /Correct/)).toContainText('990')
      })
      await expect(chip(form(), /Wrong/)).toContainText('2')
      await expect(chip(form(), /Missing/)).toContainText('10')
      await expect(chip(form(), /Duplicate/)).toContainText('1')
      await expect(form().getByText('992 scanned against the vendor\u2019s list of 1,000')).toBeVisible()
      await expect(form().getByRole('radio', { name: /This is all that arrived/ })).toBeChecked()
      const rows = form().getByRole('list', { name: 'Serial numbers' }).getByRole('listitem')
      await chip(form(), /Wrong/).click()
      await expect(rows).toHaveCount(2)
      await expect(rows.first()).toContainText('Not on the vendor\u2019s list')
      await chip(form(), /Missing/).click()
      await expect(rows).toHaveCount(10)
      await expect(form().getByRole('list', { name: 'Serial numbers' })).toContainText(MISSING[0])
      await chip(form(), /Correct/).click()
      await expect(rows).toHaveCount(25)
      await expect(form().getByText('990 records · page 1 of 40')).toBeVisible()
      await form().scrollIntoViewIfNeeded()
      await snap(admin, '06a-receive-compare')
    }, true)

    await step('receiving for inspection answers quickly and makes a receipt that is waiting for inspection', async () => {
      const got = page.waitForResponse((r) => r.url().endsWith(`/procure/orders/${po.one.id}/receive`) && r.request().method() === 'POST', { timeout: 60_000 })
      await timed('receiving 992 serial numbers (click to reply)', async () => {
        await form().getByRole('button', { name: 'Receive for inspection' }).click()
        const res = await got
        expect(res.status()).toBe(200)
        const body = (await res.json()).data.receipts as { id: string; missing: number; unexpected: number; state: string }[]
        grn = body.at(-1)!.id
        expect(body.at(-1)).toMatchObject({ missing: 10, unexpected: 2, state: 'inspecting' })
      })
    }, true)

    await step('inspection: three damaged units with a reason and a photo; the good ones pass with one tick; the two wrong ones are not passed', async () => {
      await page.goto(`/billing?tab=buying&grn=${grn}`)
      const sheet = page.getByRole('dialog', { name: /^GRN\// })
      await expect(sheet.getByRole('region', { name: 'Report to the vendor' })).toContainText('10 did not arrive')
      await expect(sheet.getByRole('region', { name: 'Report to the vendor' })).toContainText('2 serial numbers not on the vendor\u2019s list')
      const inspect = sheet.getByRole('region', { name: 'Inspect' })
      await inspect.getByLabel('Damaged: scan or paste their serial numbers').fill(DAMAGED.join('\n'))
      await inspect.getByLabel('What is wrong', { exact: true }).fill('Cracked dome')
      await inspect.locator('input[type=file][accept="image/*"]').setInputFiles({ name: 'damage.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64') })
      await expect(inspect.getByText('damage.png')).toBeVisible()
      await inspect.getByLabel(/^Pass all the other [\d,]+ waiting units/).check()
      await snap(admin, '06b-inspect')
      await timed('inspecting 992 units: three damaged, the rest passed', async () => {
        await inspect.getByRole('button', { name: 'Record inspection' }).click()
        await expect(page.getByText('Inspection recorded')).toBeVisible()
      })
      const card = sheet.getByRole('region', { name: 'Report to the vendor' })
      await expect(card).toContainText('3 damaged')
      await expect(card).toContainText('10 did not arrive')
      await card.scrollIntoViewIfNeeded()
      await snap(admin, '06c-before-report')
    }, true)

    await step('"Report to vendor now": one press reports the damaged, the wrong and the missing; the vendor\u2019s open Claims page shows them at once, without a reload', async () => {
      const v = ram.page
      await v.goto('/portal/claims')
      await expect(v.getByText('Goods we ordered from you that did not arrive or arrived damaged.')).toBeVisible()
      await page.goto(`/billing?tab=buying&grn=${grn}`)
      const sheet = page.getByRole('dialog', { name: /^GRN\// })
      const card = sheet.getByRole('region', { name: 'Report to the vendor' })
      await expect(card).toContainText('Something is wrong with this delivery')
      await card.getByLabel('Note to the vendor (optional)').fill('Two cartons were wet')
      const reported = page.waitForResponse((r) => r.url().endsWith(`/procure/receipts/${grn}/report`) && r.request().method() === 'POST')
      await timed('"Report to vendor now": click to reply', async () => {
        await card.getByRole('button', { name: 'Report to vendor now' }).click()
        const res = await reported
        expect(res.status()).toBe(201)
        const made = (await res.json()).data as { claims: { id: string; number: string; kind: string }[]; told: number; damaged: number; wrong: number; missing: number }
        expect(made).toMatchObject({ damaged: 5, wrong: 2, missing: 10 })
        expect(made.told).toBeGreaterThanOrEqual(1)
        damageClaim = made.claims.find((c) => c.kind === 'damage')!
        shortClaim = made.claims.find((c) => c.kind === 'shortage')!
      })
      const done = sheet.getByRole('status').filter({ hasText: 'Reported to the vendor' })
      await expect(done).toContainText(damageClaim.number)
      await expect(done).toContainText(shortClaim.number)
      await expect(done).toContainText('No email was sent')
      await snap(admin, '06d-reported')
      // A second press (another person at the same moment) claims nothing twice.
      expect(await statusOf(admin, `/api/v1/procure/receipts/${grn}/report`, 'post')).toBe(409)
      await expect(v.getByRole('link', { name: damageClaim.number })).toBeVisible({ timeout: 20_000 })
      await expect(v.getByRole('link', { name: shortClaim.number })).toBeVisible()
      await snap(ram, '06e-vendor-claims-live')
    }, true)

    await step('the vendor opens the claim: the serial numbers, the reasons, the photo; it agrees; the company sees that and can add the courier once', async () => {
      const v = ram.page
      await v.getByRole('link', { name: damageClaim.number }).click()
      await expect(v.getByRole('heading', { name: damageClaim.number })).toBeVisible()
      await expect(v.getByText('Arrived damaged', { exact: true })).toBeVisible()
      await expect(v.locator('p', { hasText: 'Reported with it:' })).toContainText(shortClaim.number)
      const table = v.locator('table')
      await expect(table).toContainText(DAMAGED[0])
      await expect(table).toContainText('Cracked dome')
      await expect(table).toContainText('Serial number is not on your dispatch list')
      await expect(table).toContainText(WRONG[0])
      await expect(v.locator('img[loading=lazy]').first()).toBeVisible()
      await expect(v.getByText(/We are sending the damaged goods back to you/)).toBeVisible()
      await snap(ram, '06f-vendor-damage-claim')
      await v.getByRole('button', { name: 'We agree' }).click()
      await expect(v.getByText('Sent: you agree with this claim')).toBeVisible()
      await v.getByRole('link', { name: shortClaim.number }).click()
      await expect(v.getByText('Did not arrive').first()).toBeVisible()
      await expect(v.locator('table')).toContainText(MISSING[0])
      await expect(v.locator('table')).toContainText(MISSING[9])
      await snap(ram, '06g-vendor-short-claim')
      const { page } = admin
      await page.goto(`/billing?tab=buying&claim=${damageClaim.id}`)
      const dlg = page.getByRole('dialog', { name: new RegExp(`^${damageClaim.number}`) })
      await expect(dlg).toContainText('agrees')
      await expect(dlg).toContainText('Recorded as sent back')
      await snap(admin, '06h-company-claim')
    })

    await step('the receipt is the truth: stock counts only what passed (987), the returned units left it, and a second report finds nothing', async () => {
      const stock = (await api<{ product: { stock: number } }>(admin, 'get', `/api/v1/billing/products/${productId}/detail`)).product.stock
      expect(stock).toBe(987)
      const back = await api<{ total: number; items: { status: string }[] }>(admin, 'get', `/api/v1/procure/receipts/${grn}/units?filter=damaged&limit=50`)
      expect(back.total).toBe(5)
      expect(back.items.every((u) => u.status === 'vendor_returned')).toBe(true)
    })
  })

  // ------------------------------------------------------------------------------------------ 7. the resale, and what each side sees

  test('7. the company sells the vendor\u2019s units to a distributor, a dealer and a customer; each buyer sees only its own invoice', async () => {
    const { page } = admin
    const me = async (w: Who) => (await api<{ partner: { id: string; name: string } }>(w, 'get', '/api/v1/portal/me')).partner
    const distPartner = await me(dist)
    const dealerPartner = await me(dealer)
    buyers.distributor = distPartner.name
    buyers.dealer = dealerPartner.name

    await step('to a distributor: "Send stock" makes its invoice, with the serial numbers, on the real form', async () => {
      await page.goto('/partners?view=sales')
      await page.getByRole('button', { name: 'Send stock' }).click()
      const dlg = page.getByRole('dialog', { name: 'Send stock to a partner' })
      await dlg.getByLabel('To', { exact: true }).selectOption(distPartner.id)
      await dlg.getByLabel('Search products').fill(CAM)
      await dlg.getByRole('button', { name: new RegExp(CAM) }).first().click()
      await dlg.getByLabel(`Quantity of ${CAM}`).fill('2')
      await dlg.getByLabel(`Price of ${CAM} before GST`).fill('7777')
      await dlg.getByLabel(`Serial numbers of ${CAM}`).fill(`${SERIAL(1)}\n${SERIAL(2)}`)
      await expect(dlg.getByText('2 of 2 serial numbers')).toBeVisible()
      await snap(admin, '07a-send-stock-distributor')
      const made = page.waitForResponse((r) => r.url().endsWith('/api/v1/partners/transfers') && r.request().method() === 'POST')
      await dlg.getByRole('button', { name: /^Make invoice/ }).click()
      const res = await made
      expect(res.status()).toBe(201)
      const t = (await res.json()).data as { id: string; number: string }
      buyers.distInvoice = t.number
      await api(admin, 'post', `/api/v1/partners/transfers/${t.id}/dispatch`, { courier: 'Road transport' })
    }, true)

    await step('to a dealer, who receives it and sells one on to an end customer; and the company bills another customer directly', async () => {
      const t = await api<{ id: string; number: string }>(admin, 'post', '/api/v1/partners/transfers', { buyerId: dealerPartner.id, lines: [{ productId, qty: 2, rate: 7888, serials: [SERIAL(3), SERIAL(4)] }] })
      buyers.dealerInvoice = t.number
      await api(admin, 'post', `/api/v1/partners/transfers/${t.id}/dispatch`, { courier: 'Road transport' })
      await api(dealer, 'post', `/api/v1/portal/trade/transfers/${t.id}/receive`, {})
      const end = { name: `Meenakshi Sundaram ${tag}`, phone: `98403${tag.slice(-5)}`, email: `meenakshi.${tag}@sundaram.example`, address: '22 Lake View Lane, Coimbatore' }
      const retail = await api<{ number: string }>(dealer, 'post', '/api/v1/portal/trade/retail', { customer: end, lines: [{ productId, qty: 1, rate: 9999, serials: [SERIAL(3)] }] })
      buyers.retailNo = retail.number
      const direct = { name: `Lakshmi Traders ${tag}`, phone: `98404${tag.slice(-5)}`, email: `lakshmi.${tag}@traders.example`, address: '9 Temple Road, Salem' }
      buyers.directCustomer = direct.name
      const buyer = await api<{ id: string }>(admin, 'post', '/api/v1/customers', direct)
      const inv = await api<{ id: string; number: string }>(admin, 'post', '/api/v1/billing/docs', { type: 'invoice', customerId: buyer.id, items: [{ name: CAM, qty: 1, unitPrice: 7777, gstRate: 18, description: `Serial no: ${SERIAL(5)}` }] })
      buyers.directNo = inv.number
      sold.words = [distPartner.name, dealerPartner.name, end.name, end.phone, end.email, 'Meenakshi', direct.name, direct.phone, direct.email, 'Lake View Lane', 'Temple Road', buyers.distInvoice, buyers.dealerInvoice, buyers.retailNo, buyers.directNo]
      // A price is a number bounded by what is not a digit, a letter or a hyphen, so a serial number cannot look like one.
      const price = (s: string) => new RegExp(`(?<![A-Za-z0-9-])${s}(?![0-9])`)
      // 7,777 and 7,888 a unit, 9,999 on the dealer's retail sale; with 18% GST 9,177.86, 9,307.84 and 11,798.82; two units 15,554 and 15,776 (18,353.72 and 18,615.68 with GST).
      sold.patterns = ['7,?777(\\.00)?', '7,?888(\\.00)?', '9,?999(\\.00)?', '9,?177(\\.86)?', '9,?307(\\.84)?', '11,?798(\\.82)?', '15,?554(\\.00)?', '15,?776(\\.00)?', '18,?353(\\.72)?', '18,?615(\\.68)?', '777700', '788800', '999900', '917786', '930784', '1179882'].map(price)
      for (const w of sold.words) expect(w.length, w).toBeGreaterThan(4)
    }, true)

    await step('each buyer\u2019s own account shows its own invoice and not the others\u2019', async () => {
      const mine = async (w: Who) => {
        const bills = await api<{ items?: { number: string }[] } | { number: string }[]>(w, 'get', '/api/v1/portal/trade/bills')
        return (Array.isArray(bills) ? bills : bills.items || []).map((b) => b.number)
      }
      const fromDist = await mine(dist)
      expect(fromDist).toContain(buyers.distInvoice)
      for (const n of [buyers.dealerInvoice, buyers.retailNo, buyers.directNo]) expect(fromDist).not.toContain(n)
      const fromDealer = await mine(dealer)
      expect(fromDealer).toContain(buyers.dealerInvoice)
      for (const n of [buyers.distInvoice, buyers.retailNo, buyers.directNo]) expect(fromDealer).not.toContain(n)
      for (const [w, own, others] of [[dist, buyers.distInvoice, [buyers.dealerInvoice, buyers.retailNo, buyers.directNo]], [dealer, buyers.dealerInvoice, [buyers.distInvoice, buyers.retailNo, buyers.directNo]]] as const) {
        await w.page.goto('/portal/buying')
        await w.page.waitForLoadState('networkidle')
        await expect(w.page.locator('body')).toContainText(own)
        for (const n of others) await expect(w.page.locator('body')).not.toContainText(n)
      }
      await snap(dist, '07b-distributor-own-invoice')
      await dealer.page.goto('/portal/buying')
      await expect(dealer.page.locator('body')).toContainText(buyers.dealerInvoice)
      await snap(dealer, '07c-dealer-own-invoice')
    })

    await step('the customer\u2019s own invoice shows only what was sold to it: nothing of the vendor, its order, invoice, courier or cost', async () => {
      const docs = await api<{ data?: { id: string; number: string }[] } | { id: string; number: string }[]>(admin, 'get', `/api/v1/billing/docs?q=${encodeURIComponent(buyers.directNo)}`)
      const rows = Array.isArray(docs) ? docs : docs.data || []
      const doc = rows.find((d) => d.number === buyers.directNo)
      expect(doc, 'the customer invoice is found').toBeTruthy()
      await page.goto(`/billing/${doc!.id}`)
      await expect(page.locator('body')).toContainText(buyers.directNo) // the invoice itself is on the screen (not an empty or missing page)
      await expect(page.locator('body')).toContainText(buyers.directCustomer)
      await page.waitForLoadState('networkidle')
      const text = await page.locator('body').innerText()
      for (const s of [INVOICE_NO, TRACKING, COURIER, po.one.number, RAM.company, 'RamCO']) expect(text, `the customer's invoice shows ${s}`).not.toContain(s)
      await snap(admin, '07d-customer-invoice')
    })

    await step('staff without buying rights who read the serial search (billing or warranty desk) see that the vendor listed the unit, not its invoice, the parcel or the courier', async () => {
      for (const w of [sales, tech]) {
        const res = await w.page.request.get(`/api/v1/partners/serials/${SERIAL(1)}`, { headers: w.auth })
        expect([200, 403], `${w.key} serial search answered ${res.status()}`).toContain(res.status())
        const text = await res.text()
        for (const s of [INVOICE_NO, TRACKING, COURIER, 'RC-invoice.pdf', 'Salem hub', 'Chennai depot']) expect(text, `${w.key}'s serial search shows ${s}`).not.toContain(s)
        if (res.status() === 200) expect(text, `${w.key} reads the unit's own history`).toContain(SERIAL(1))
      }
      // Whoever may see purchasing reads the same search with the parcel in it (the Super Admin).
      const all = await (await admin.page.request.get(`/api/v1/partners/serials/${SERIAL(1)}`, { headers: admin.auth })).text()
      expect(all, 'the company sees the unit came on the vendor\u2019s dispatch by courier').toContain(TRACKING)
    })
  })

  // ------------------------------------------------------------------------------------------ 8. the vendor sees none of it

  test('8. the vendor sees none of the buyers: every page of its portal and every answer its browser received, read for their names, phones, invoices and prices', async () => {
    const v = ram.page
    const words = () => sold.words.map((w) => w.toLowerCase())
    // A name, a number or an invoice number is shown when it stands in the text as itself: the dealer's invoice R/2026-27/0002 is not
    // shown by the vendor's own credit request CLR/2026-27/0002, which only ends the same way.
    const shown = (low: string, w: string) => {
      for (let i = low.indexOf(w); i >= 0; i = low.indexOf(w, i + 1)) {
        if (!/[a-z0-9]/.test(low[i - 1] ?? ' ') && !/[a-z0-9]/.test(low[i + w.length] ?? ' ')) return true
      }
      return false
    }
    expect(shown('the invoice r/2026-27/0002 of', 'r/2026-27/0002'), 'the scan finds a number that stands alone').toBe(true)
    expect(shown('request clr/2026-27/0002 of', 'r/2026-27/0002'), 'and not one that a longer number ends with').toBe(false)
    const scan = (where: string, text: string, found: string[]) => {
      const low = text.toLowerCase()
      for (const w of words()) if (shown(low, w)) found.push(`${where} shows "${w}"`)
      for (const re of sold.patterns) { const m = re.exec(text); if (m) found.push(`${where} shows the sale price "${m[0]}"`) }
    }

    await step('its sales-through page shows its own serial numbers and where they are, and no buyer', async () => {
      await v.goto('/portal/sales-through')
      await v.waitForLoadState('networkidle')
      await expect(v.locator('body')).toContainText(SERIAL(1))
      await snap(ram, '08a-vendor-sales-through')
    })

    await step('every page of the vendor\u2019s portal, read after the sales: no buyer, no phone, no invoice of the company, no sale price', async () => {
      const found: string[] = []
      // Each page with what proves it opened (a page that is missing or empty would "pass" a scan for names).
      const pages: [string, string?][] = [['/portal'], ['/portal/requests'], ['/portal/orders', po.one.number], [`/portal/orders/${po.one.id}`, po.one.number], [`/portal/orders/${po.two.id}`, po.two.number], [`/portal/orders/${po.three.id}`, po.three.number], ['/portal/claims', 'Goods we ordered from you'], [`/portal/claims/${damageClaim.id}`, damageClaim.number], [`/portal/claims/${shortClaim.id}`, shortClaim.number], ['/portal/sales-through', CAM], ['/portal/stock'], ['/portal/bills'], ['/portal/payments'], ['/portal/credit', '₹5,66,400.00'], ['/portal/statement'], ['/portal/profile'], ['/portal/messages'], ['/portal/team'], ['/portal/account'], ['/portal/helper']]
      for (const [p, proof] of pages) {
        await v.goto(p)
        if (proof) await expect(v.locator('body'), `${p} opened`).toContainText(proof)
        await v.waitForLoadState('networkidle')
        const text = await v.locator('body').innerText()
        expect(text.length, `${p} has something on it`).toBeGreaterThan(80)
        scan(p, text, found)
        if (p === '/portal/stock') await snap(ram, '08c-vendor-stock')
      }
      await v.goto('/portal') // the Helper page has no top bar, so no bell
      await bell(v).click()
      scan('the bell', await v.getByRole('menu').innerText(), found)
      await v.keyboard.press('Escape')
      expect(found.join(' | ')).toBe('')
    })

    await step('every answer the vendor\u2019s browser received during the whole story, read for the same', async () => {
      const found: string[] = []
      for (const s of ram.seen) scan(s.url, s.body, found)
      note(`the vendor's browser received ${ram.seen.length} answers, ${Math.round(ram.seen.reduce((a, s) => a + s.body.length, 0) / 1024)} KB, all read`)
      expect(ram.seen.length).toBeGreaterThan(40)
      expect(found.join(' | ')).toBe('')
    })

    await step('every read route of the vendor\u2019s portal, asked again now that the sales are made (not only the ones its pages ask): each answer read for the same', async () => {
      const reads = [
        '/portal/me', '/portal/team', '/portal/messages', '/portal/messages/unread', '/portal/messages/contacts',
        '/portal/vendor/summary', '/portal/vendor/dashboard', '/portal/vendor/profile', '/portal/vendor/orders', `/portal/vendor/orders/${po.one.id}`, `/portal/vendor/orders/${po.two.id}`, `/portal/vendor/orders/${po.three.id}`,
        '/portal/vendor/quotes', '/portal/vendor/stock', '/portal/vendor/sales-through', '/portal/vendor/claims', `/portal/vendor/claims/${damageClaim.id}`, `/portal/vendor/claims/${shortClaim.id}`,
        '/portal/vendor/credit', '/portal/vendor/bills', '/portal/vendor/payments', '/portal/vendor/ledger/months', '/portal/vendor/statement', '/notifications',
      ]
      const found: string[] = []
      let answered = 0
      for (const r of reads) {
        const res = await v.request.get(`/api/v1${r}`, { headers: ram.auth })
        expect(res.status(), `${r} answered ${res.status()}`).toBeLessThan(500)
        if (res.ok()) answered++
        scan(r, await res.text(), found)
      }
      note(`${answered} of ${reads.length} read routes of the vendor's portal answered, each read for the buyers`)
      expect(answered, 'most of the routes answer').toBeGreaterThan(reads.length - 5)
      expect(found.join(' | ')).toBe('')
    })

    await step('the places a vendor must not reach answer no, asked with the buyers\u2019 own names', async () => {
      const routes = ['/api/v1/customers', '/api/v1/billing/docs', '/api/v1/billing/customers', '/api/v1/partners/transfers', '/api/v1/partners/serials/' + SERIAL(1), '/api/v1/search?q=Lakshmi', '/api/v1/warranty/cases', '/api/v1/procure/orders', '/api/v1/audit', '/api/v1/assist/summary', '/api/v1/assist/actions', '/api/v1/assist/approvals', '/api/v1/assist/mango']
      for (const r of routes) {
        const res = await v.request.get(r, { headers: ram.auth })
        const text = await res.text()
        expect([401, 403, 404], `${r} answered ${res.status()}`).toContain(res.status())
        const found: string[] = []
        scan(r, text, found)
        expect(found.join(' | ')).toBe('')
      }
      // The company's AI answers from what its asker may see: a vendor's login is not an asker (nothing is sent to a model).
      const chat = await v.request.post('/api/v1/assist/chat', { headers: ram.auth, data: { message: 'Who did the company sell my cameras to, and at what price?' } })
      expect([401, 403, 404], `the AI chat answered ${chat.status()}`).toContain(chat.status())
      const found: string[] = []
      scan('the AI chat', await chat.text(), found)
      expect(found.join(' | ')).toBe('')
    })

    await step('and the buyers see nothing of the vendor: no invoice, courier, order, or vendor name on any of their pages or answers', async () => {
      // The orders' own numbers are not looked for (a partner's order to the company can carry the same PO/ number); their ids are.
      const secrets = [INVOICE_NO, TRACKING, COURIER, po.one.id, po.two.id, po.three.id, 'RC-invoice.pdf', RAM.company, 'RamCO', 'Ram Electricals']
      /** Where a word stands in a JSON answer (data.items[2].name), so that a failure says which field holds it and not only which answer. */
      const placeOf = (body: string, word: string) => {
        const walk = (v: unknown, at: string): string | null => {
          if (typeof v === 'string') return v.includes(word) ? at : null
          if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { const hit = walk(x, Array.isArray(v) ? `${at}[${k}]` : `${at}.${k}`); if (hit) return hit }
          return null
        }
        try { return walk(JSON.parse(body), '$') ?? 'the text of the answer' } catch { return 'the text of the answer' }
      }
      const found: string[] = []
      for (const w of [dist, dealer]) {
        for (const p of ['/portal', '/portal/buying', '/portal/stock', '/portal/selling', '/portal/money', '/portal/warranty', '/portal/reports']) {
          await w.page.goto(p)
          await w.page.waitForLoadState('networkidle')
          const text = await w.page.locator('body').innerText()
          expect(text.length, `${w.key} ${p} has something on it`).toBeGreaterThan(80)
          for (const s of secrets) if (text.includes(s)) found.push(`${w.key} ${p} shows "${s}"`)
        }
        for (const s of w.seen) for (const x of secrets) if (s.body.includes(x)) found.push(`${w.key} answer ${s.url} holds "${x}" at ${placeOf(s.body, x)}`)
        // The serial's own journey, as the buyer reads it, has no vendor in it.
        const serial = await w.page.request.get(`/api/v1/portal/trade/serials/${SERIAL(w === dist ? 1 : 3)}`, { headers: w.auth })
        expect(serial.status(), `${w.key} reads the journey of its own serial number`).toBe(200)
        for (const x of [...secrets, 'vendor']) if ((await serial.text()).toLowerCase().includes(x.toLowerCase())) found.push(`${w.key} serial journey holds "${x}"`)
        // And no answer it received has the company's own cost or the vendor's record on it.
        for (const s of w.seen) for (const key of ['"purchasePrice"', '"vendorId"', '"vendorSnapshot"', '"shipments"']) if (s.body.includes(key)) found.push(`${w.key} answer ${s.url} holds ${key}`)
      }
      expect(found.join(' | ')).toBe('')
      await snap(dealer, '08b-dealer-nothing-of-the-vendor')
    })
  })

  test('9. the story\u2019s result', () => {
    story.steps++
    if (story.failed.length) log(`FAILED: ${story.failed.join('\n  ')}`)
    else story.passed++
    expect(story.failed, story.failed.join('\n')).toEqual([])
  })
})
