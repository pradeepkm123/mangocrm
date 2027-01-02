import type { Locator, Page, Route, TestInfo } from '@playwright/test'
import { test, expect, signIn } from './fixtures'

/**
 * The tax invoice (GST format) is the way an invoice looks by default, and every box of its grid has a real source. Made-up company data only
 * (the demo company, a made-up customer with a GSTIN that passes the check, made-up serial numbers and pictures). The Super Admin:
 *  - opens an existing invoice and it is already the boxed Tax Invoice (no click on "GST"); Billing > Settings shows the Tax invoice option first and chosen;
 *    a company on Classic sees the Classic look; a default for the terms of delivery and a declaration for quotations are kept;
 *  - makes an invoice with "Dispatch and reference details" and serial numbers one to a line, and the boxes show what was typed; the editor shows it again;
 *    the PDF button gives a real PDF; the days to pay are worked out when nothing is typed;
 *  - Print opens the PDF in the tax invoice format ("Save and print" too) and the page itself in the others;
 *  - the logo, signature and seal are the owner's own uploads: a PNG shows as it prints, anything else is refused in plain words, a large phone scan
 *    is shrunk and a transparent picture stays transparent;
 *  - a phone: nothing runs off the side.
 * Six sign-ins on the seeded demo; it puts the company's settings back as it found them.
 */
test.describe.configure({ mode: 'serial' })

const FONTS = /^https:\/\/fonts\.(googleapis|gstatic)\.com\//
const noFonts = (r: Route) => r.fulfill({ status: 200, contentType: 'text/css', body: '' })

test.beforeEach(async ({ page }) => {
  // The machines these runs are made on stall for about ten seconds at times: room for that.
  test.setTimeout(300_000)
  // The month-end backup reminder opens a dialog over an admin's page in the first days of a month.
  await page.addInitScript(() => { try { sessionStorage.setItem('backup:later', '1') } catch { /* private mode */ } })
  await page.route(FONTS, noFonts)
})

/** A page is there once its HTML is (the boxes wait for their own content); the load event also waits for every picture and font. */
const go = (page: Page, url: string) => page.goto(url, { waitUntil: 'domcontentloaded' })

/** The screen (or one box of it) kept as a picture with the test's results, to look at: tall enough to hold a whole page, whatever its width. */
async function shoot(page: Page, info: TestInfo, name: string, of?: Locator) {
  const was = page.viewportSize()!
  await page.setViewportSize({ width: was.width, height: 2600 })
  await info.attach(name, { body: await (of ?? page).screenshot(), contentType: 'image/png' })
  await page.setViewportSize(was)
}

/** Signs in as the Super Admin and returns the headers for the API calls that set a test up. */
async function asAdmin(page: Page) {
  const authed = page.waitForRequest((r) => r.url().includes('/api/v1/') && !!r.headers().authorization, { timeout: 90_000 })
  await signIn(page, 'admin@demo.local')
  return { headers: { authorization: (await authed).headers().authorization } }
}
type Auth = Awaited<ReturnType<typeof asAdmin>>

const CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'
/** A made-up GSTIN of Rajasthan that passes the check: state 08, a made-up PAN, entity 1, Z, and the check character. */
function madeUpGstin(stamp: number) {
  const first = `08FMTXY${String(stamp % 10000).padStart(4, '0')}Q1Z`
  let sum = 0
  for (let i = 0; i < 14; i++) {
    const p = CHARS.indexOf(first[i]) * (i % 2 ? 2 : 1)
    sum += Math.floor(p / 36) + (p % 36)
  }
  return first + CHARS[(36 - (sum % 36)) % 36]
}

/** A customer for the invoice (made up; the GSTIN makes it a Tax Invoice). */
async function madeUpCustomer(page: Page, h: Auth, stamp: number) {
  const name = `Fmt Test Traders ${stamp}`
  const res = await page.request.post('/api/v1/customers', {
    ...h,
    data: { name, phone: `9${String(stamp).slice(-9)}`, gstin: madeUpGstin(stamp), state: 'Rajasthan', address: '22 Sample Road\nTestville, Rajasthan 313205' },
  })
  expect(res.ok(), await res.text()).toBe(true)
  return { id: (await res.json()).data.id as string, name }
}

const SERIALS = ['FMT-SN-0001', 'FMT-SN-0002', 'FMT-SN-0003']
const WARRANTY = 'WARRANTY APPLICABLE FOR 2 YEARS'
const USUAL_DELIVERY = 'Ex-godown. Freight to pay by the buyer.'
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** The two boxes of the grid on the row that holds this label. */
const rowOf = (sheet: Locator, label: string) => sheet.locator('div[data-box-row]', { has: sheet.page().locator('p', { hasText: new RegExp(`^${esc(label)}$`) }) }).first()

type Settings = { template: string; termsOfDelivery?: string; declaration?: string; logo?: { id: string } | null; signature?: { id: string } | null; seal?: { id: string } | null }
/** What the company holds as settings, to put back. */
async function settingsOf(page: Page, h: Auth) {
  return (await (await page.request.get('/api/v1/billing/settings', h)).json()).data as Settings
}
async function putBack(page: Page, h: Auth, was: Settings) {
  const r = await page.request.put('/api/v1/billing/settings', {
    ...h,
    data: { template: was.template, termsOfDelivery: was.termsOfDelivery || '', declaration: was.declaration || '', logoId: was.logo?.id || null, signatureId: was.signature?.id || null, sealId: was.seal?.id || null },
  })
  expect(r.ok(), await r.text()).toBe(true)
}
const firstDoc = async (page: Page, h: Auth, type: string) => (await (await page.request.get(`/api/v1/billing/docs?type=${type}&limit=1`, h)).json()).data[0] as { id: string }

let invoiceId = ''
let madeId = ''
/** The company's own "Default terms of delivery" before the second test set one (the fifth puts it back). */
let originalTerms: string | undefined

test('an invoice opens as the boxed tax invoice with no click, and Print, PDF and the layout switch are there', async ({ page, problems }, info) => {
  void problems
  const h = await asAdmin(page)
  invoiceId = (await firstDoc(page, h, 'invoice')).id
  await go(page, `/billing/${invoiceId}`)
  const sheet = page.locator('article')
  await expect(sheet.getByRole('heading', { name: /^(Tax Invoice|Invoice|Bill of Supply)$/ })).toBeVisible()
  for (const label of ['Consignee (Ship to)', 'Buyer (Bill to)', 'Delivery Note', 'Mode/Terms of Payment', 'Reference No. & Date.', 'Other References', "Buyer's Order No.", 'Dispatch Doc No.', 'Delivery Note Date', 'Dispatched through', 'Destination', 'Terms of Delivery', 'Description of Goods', 'HSN/SAC', 'Amount Chargeable (in words)']) {
    await expect(sheet.getByText(label, { exact: true }).first(), label).toBeVisible()
  }
  await expect(sheet.getByText(/Authorised Signatory/)).toBeVisible()
  await shoot(page, info, 'invoice-page-1440')
  // The layout switch starts on the tax invoice (first), and the other four (Supplier format, Classic, Modern, Thermal) are one click away.
  const layout = page.getByRole('radiogroup', { name: 'Print layout' })
  await expect(layout.getByRole('radio')).toHaveCount(5)
  await expect(layout.getByRole('radio').first()).toHaveAccessibleName('Tax invoice')
  await expect(layout.getByRole('radio', { name: 'Tax invoice' })).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByRole('button', { name: 'Print' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'PDF' })).toBeVisible()
  // The quick view of an invoice, in its full view: the same format.
  await go(page, '/billing?tab=invoice')
  await page.getByRole('button', { name: /^View \S+/ }).first().click()
  const quick = page.getByRole('dialog')
  await quick.getByRole('radio', { name: 'Full view' }).click()
  await expect(quick.getByRole('radio', { name: 'Tax invoice' })).toHaveAttribute('aria-checked', 'true')
  await expect(quick.getByText('Consignee (Ship to)')).toBeVisible()
  await shoot(page, info, 'quick-view-full')
})

test('Billing > Settings: the tax invoice option is first and chosen, the terms of delivery and declaration are kept, and Classic still shows the Classic look', async ({ page, problems }, info) => {
  void problems
  const h = await asAdmin(page)
  const was = await settingsOf(page, h)
  originalTerms = was.termsOfDelivery || ''
  const save = async () => {
    await page.getByRole('button', { name: 'Save billing settings' }).click()
    await expect(page.getByText('Billing settings saved').last()).toBeVisible()
  }
  try {
    await go(page, '/billing?tab=settings')
    const group = page.getByRole('radiogroup', { name: 'Print template' })
    await expect(group.getByRole('radio').first()).toHaveAccessibleName('Tax invoice (GST format)')
    await expect(group.getByRole('radio', { name: 'Tax invoice (GST format)' })).toHaveAttribute('aria-checked', 'true')
    await expect(page.getByText(/Print opens the PDF/)).toBeVisible()
    await shoot(page, info, 'settings-1440')
    // A default for the "Terms of Delivery" box, and the company's own Declaration for quotations and proformas, kept.
    await page.getByLabel('Default terms of delivery').fill(USUAL_DELIVERY)
    await page.getByLabel('Declaration on quotations and proformas').fill('Made-up declaration for the format test.')
    await save()
    await page.reload({ waitUntil: 'domcontentloaded' })
    await expect(page.getByLabel('Default terms of delivery')).toHaveValue(USUAL_DELIVERY)
    await expect(page.getByLabel('Declaration on quotations and proformas')).toHaveValue('Made-up declaration for the format test.')
    const kept = await settingsOf(page, h)
    expect(kept.termsOfDelivery).toBe(USUAL_DELIVERY)
    expect(kept.declaration).toBe('Made-up declaration for the format test.')
    // A quotation prints the company's declaration in the price sheet.
    await go(page, `/billing/${(await firstDoc(page, h, 'quotation')).id}`)
    await expect(page.locator('article').getByText('Made-up declaration for the format test.')).toBeVisible()
    // The first layout button of a quotation is not called "Tax invoice" (it is not one): it is the company's GST format, a price sheet.
    await expect(page.getByRole('radio', { name: 'GST format' })).toHaveAttribute('aria-checked', 'true')
    await expect(page.getByRole('radio', { name: 'Tax invoice' })).toHaveCount(0)
    await shoot(page, info, 'quotation-price-sheet')
    // A company that chooses Classic sees the Classic look, and nothing else changes for it.
    await go(page, '/billing?tab=settings')
    await group.getByRole('radio', { name: 'Classic' }).click()
    await save()
    await go(page, `/billing/${invoiceId}`)
    await expect(page.getByRole('radio', { name: 'Classic' })).toHaveAttribute('aria-checked', 'true')
    await expect(page.locator('article').getByText('Bill to', { exact: true })).toBeVisible()
    await expect(page.getByText('Consignee (Ship to)')).toHaveCount(0)
    await shoot(page, info, 'invoice-classic')
    // Back to the tax invoice.
    await go(page, '/billing?tab=settings')
    await group.getByRole('radio', { name: 'Tax invoice (GST format)' }).click()
    await save()
    await go(page, `/billing/${invoiceId}`)
    await expect(page.getByText('Consignee (Ship to)')).toBeVisible()
  } finally {
    // The terms of delivery stay for the next tests, which start a new invoice from them (the fifth test puts every setting back).
    await putBack(page, h, { ...was, termsOfDelivery: USUAL_DELIVERY })
  }
})

test('a new invoice: dispatch and reference details start from the default, print in the boxes, come back in the editor, and the PDF is a real one', async ({ page, problems }, info) => {
  void problems
  const h = await asAdmin(page)
  const stamp = Date.now()
  const cust = await madeUpCustomer(page, h, stamp)
  await go(page, `/billing/new?type=invoice&customer=${cust.id}`)
  await expect(page.getByText(cust.name).first()).toBeVisible()
  await page.getByRole('button', { name: 'Type a line' }).click()
  await page.getByLabel('Item 1', { exact: true }).fill('Fmt camera 4MP')
  await page.getByLabel('HSN or SAC of item 1').fill('85258900')
  await page.getByLabel('Quantity of item 1').fill('3')
  await page.getByLabel('Rate of item 1', { exact: true }).fill('2500')
  await page.getByRole('button', { name: '+ Description (serial numbers, warranty)' }).click()
  await page.getByLabel('Description of item 1').fill([...SERIALS, WARRANTY].join('\n'))
  await page.getByRole('group', { name: 'Due in' }).getByRole('button', { name: '15 days' }).click()

  // "Dispatch and reference details": it opens by itself because the company has a default for the terms of delivery, which starts in its box.
  const panel = page.getByRole('region', { name: 'Dispatch and reference details' })
  await expect(panel.getByRole('button', { name: /Dispatch and reference details/ })).toHaveAttribute('aria-expanded', 'true')
  await expect(panel.getByLabel('Terms of Delivery', { exact: true })).toHaveValue(USUAL_DELIVERY)
  for (const label of ['Delivery Note', 'Delivery Note Date', 'Mode/Terms of Payment', 'Reference Date', 'Other References', "Buyer's Order No.", "Buyer's Order Date", 'Dispatch Doc No.', 'Dispatched through', 'Destination', 'Terms of Delivery']) {
    await expect(panel.getByLabel(label, { exact: true }), label).toBeVisible()
  }
  await panel.getByLabel('Delivery Note', { exact: true }).fill('DN-FMT-77')
  await panel.getByLabel('Delivery Note Date', { exact: true }).fill('2026-12-12')
  await panel.getByLabel('Mode/Terms of Payment', { exact: true }).fill('50% advance, balance on delivery')
  await panel.getByLabel("Buyer's Order No.", { exact: true }).fill('PO-FMT-4512')
  await panel.getByLabel("Buyer's Order Date", { exact: true }).fill('2026-12-10')
  await panel.getByLabel('Dispatch Doc No.', { exact: true }).fill('LR-FMT-9001')
  await panel.getByLabel('Dispatched through', { exact: true }).fill('Fmt Express Cargo')
  await panel.getByLabel('Destination', { exact: true }).fill('Jodhpur')
  await panel.getByLabel('Terms of Delivery', { exact: true }).fill('Door delivery within 7 days.\nFreight to pay by the buyer.')
  await shoot(page, info, 'editor-section-filled')
  await page.getByRole('button', { name: 'Save', exact: true }).first().click()
  await expect(page).toHaveURL(/\/billing\/[a-f\d]{24}$/)
  madeId = page.url().split('/').pop()!

  // The boxes of the tax invoice show what was typed, each in its own place.
  const sheet = page.locator('article')
  await expect(sheet.getByRole('heading', { name: 'Tax Invoice' })).toBeVisible()
  await expect(rowOf(sheet, 'Delivery Note')).toContainText('DN-FMT-77')
  await expect(rowOf(sheet, 'Delivery Note')).toContainText('50% advance, balance on delivery')
  await expect(rowOf(sheet, 'Delivery Note')).not.toContainText('15 Days')
  await expect(rowOf(sheet, "Buyer's Order No.")).toContainText('PO-FMT-4512')
  await expect(rowOf(sheet, "Buyer's Order No.")).toContainText('10-Dec-26')
  await expect(rowOf(sheet, 'Dispatch Doc No.')).toContainText('LR-FMT-9001')
  await expect(rowOf(sheet, 'Dispatch Doc No.')).toContainText('12-Dec-26')
  await expect(rowOf(sheet, 'Dispatched through')).toContainText('Fmt Express Cargo')
  await expect(rowOf(sheet, 'Dispatched through')).toContainText('Jodhpur')
  await expect(sheet.locator('div', { has: page.locator('p', { hasText: /^Terms of Delivery$/ }) }).last()).toContainText('Door delivery within 7 days.')
  await expect(sheet.getByText(cust.name).first()).toBeVisible()
  // The serial numbers are one to a line under the item, and the warranty line after them.
  const item = sheet.locator('tbody tr').first()
  for (const sn of SERIALS) await expect(item.getByText(sn)).toBeVisible()
  await expect(item.getByText(WARRANTY)).toBeVisible()
  await shoot(page, info, 'invoice-with-dispatch-details', sheet)

  // The PDF button gives a real PDF of the same invoice.
  const pdf = page.waitForResponse((r) => new RegExp(`/billing/docs/${madeId}/pdf\\?template=gst$`).test(r.url()))
  await page.getByRole('button', { name: 'PDF' }).click()
  const res = await pdf
  expect(res.status()).toBe(200)
  expect(res.headers()['content-type']).toContain('application/pdf')
  const bytes = await res.body()
  expect(bytes.subarray(0, 4).toString()).toBe('%PDF')
  expect(bytes.length).toBeGreaterThan(3000)

  // The editor shows it all again, and the box is open.
  await page.getByRole('button', { name: 'Edit', exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/billing/${madeId}/edit$`))
  const again = page.getByRole('region', { name: 'Dispatch and reference details' })
  await expect(again.getByRole('button', { name: /Dispatch and reference details/ })).toHaveAttribute('aria-expanded', 'true')
  await expect(again.getByLabel("Buyer's Order No.", { exact: true })).toHaveValue('PO-FMT-4512')
  await expect(again.getByLabel("Buyer's Order Date", { exact: true })).toHaveValue('2026-12-10')
  await expect(again.getByLabel('Dispatch Doc No.', { exact: true })).toHaveValue('LR-FMT-9001')
  await expect(again.getByLabel('Dispatched through', { exact: true })).toHaveValue('Fmt Express Cargo')
  await expect(again.getByLabel('Destination', { exact: true })).toHaveValue('Jodhpur')
  await expect(again.getByLabel('Delivery Note', { exact: true })).toHaveValue('DN-FMT-77')
  await expect(again.getByLabel('Delivery Note Date', { exact: true })).toHaveValue('2026-12-12')
  await expect(again.getByLabel('Mode/Terms of Payment', { exact: true })).toHaveValue('50% advance, balance on delivery')
  await expect(again.getByLabel('Terms of Delivery', { exact: true })).toHaveValue('Door delivery within 7 days.\nFreight to pay by the buyer.')
  await expect(page.getByLabel('Description of item 1')).toHaveValue([...SERIALS, WARRANTY].join('\n'))
  // One box emptied and saved is empty on paper, and the others stay.
  await again.getByLabel('Destination', { exact: true }).fill('')
  await page.getByRole('button', { name: 'Save', exact: true }).first().click()
  await expect(page).toHaveURL(new RegExp(`/billing/${madeId}$`))
  await expect(rowOf(page.locator('article'), 'Dispatched through')).toContainText('Fmt Express Cargo')
  await expect(rowOf(page.locator('article'), 'Dispatched through')).not.toContainText('Jodhpur')

  // With nothing typed for the payment terms, the days to pay are worked out from the due date (made through the API: same rules, no typing).
  const made = await page.request.post('/api/v1/billing/docs', {
    ...h,
    data: {
      type: 'invoice', customerId: cust.id, date: new Date().toISOString(), dueDate: new Date(Date.now() + 15 * 86_400_000).toISOString(),
      items: [{ name: 'Fmt cable', qty: 1, unitPrice: 100, gstRate: 18 }], saveAs: 'final',
    },
  })
  expect(made.ok(), await made.text()).toBe(true)
  await go(page, `/billing/${(await made.json()).data.id}`)
  await expect(rowOf(page.locator('article'), 'Delivery Note')).toContainText(/1[45] Days/)
  // ("(Due ...)" follows the days only where the box has room, as in the PDF: "15 Days (Due 17-Jan-27)" is wider than the box, so the days alone are printed.)
})

test('Print opens the PDF in the tax invoice format, "Save and print" too, and the page itself prints in Classic', async ({ page, problems }) => {
  void problems
  await asAdmin(page)
  // The browser's own print is counted, not opened.
  await page.addInitScript(() => { (window as unknown as { __printed: number }).__printed = 0; window.print = () => { (window as unknown as { __printed: number }).__printed++ } })
  const printed = () => page.evaluate(() => (window as unknown as { __printed: number }).__printed)
  // Tax invoice: the Print button opens the PDF (the same request as the PDF button), not the browser's own print.
  await go(page, `/billing/${madeId}`)
  await expect(page.locator('article').getByText('Consignee (Ship to)')).toBeVisible()
  const pdf = page.waitForResponse((r) => new RegExp(`/billing/docs/${madeId}/pdf\\?template=gst$`).test(r.url()))
  const popup = page.waitForEvent('popup')
  await page.getByRole('button', { name: 'Print' }).click()
  const res = await pdf
  expect(res.headers()['content-type']).toContain('application/pdf')
  expect((await res.body()).subarray(0, 4).toString()).toBe('%PDF')
  await popup // a tab opened for it
  expect(await printed()).toBe(0)

  // "Save and print" from the editor opens the document with ?print=1: the PDF opens by itself once the document is ready, and the flag is dropped.
  const auto = page.waitForResponse((r) => new RegExp(`/billing/docs/${madeId}/pdf\\?template=gst$`).test(r.url()))
  const autoPopup = page.waitForEvent('popup')
  await go(page, `/billing/${madeId}?print=1`)
  expect((await auto).headers()['content-type']).toContain('application/pdf')
  await autoPopup
  await expect(page).not.toHaveURL(/print=1/)

  // Classic: Print prints the page itself (the browser's print), and opens nothing.
  let opened = 0
  page.on('popup', () => opened++)
  await page.getByRole('radio', { name: 'Classic' }).click()
  await expect(page.locator('article').getByText('Bill to', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Print' }).click()
  await expect.poll(printed).toBe(1)
  expect(opened).toBe(0)
})

test('"Save and print" when the browser stops the new tab: the page stays, says the PDF is ready, and a button opens it', async ({ page, problems }) => {
  void problems
  await asAdmin(page)
  // A browser that blocks a tab nobody asked for: window.open gives nothing back (the calls are kept to see what was tried).
  await page.addInitScript(() => {
    const w = window as unknown as { __opened: string[] }
    w.__opened = []
    window.open = (u?: string | URL) => {
      w.__opened.push(String(u || ''))
      return null
    }
  })
  const opened = () => page.evaluate(() => (window as unknown as { __opened: string[] }).__opened)
  const pdf = page.waitForResponse((r) => new RegExp(`/billing/docs/${madeId}/pdf\\?template=gst$`).test(r.url()))
  await go(page, `/billing/${madeId}?print=1`)
  expect((await pdf).headers()['content-type']).toContain('application/pdf')
  // Nothing replaced the page: the invoice is still there, the flag is gone, and the person is told.
  await expect(page.getByText('The PDF is ready')).toBeVisible()
  await expect(page.locator('article').getByText('Consignee (Ship to)')).toBeVisible()
  await expect(page).not.toHaveURL(/print=1/)
  expect((await opened()).length, 'one tab was tried').toBe(1)
  // The button in the message opens the PDF (again a click, so a browser lets it).
  await page.getByRole('button', { name: 'Open PDF' }).click()
  await expect.poll(async () => (await opened()).length).toBe(2)
  expect((await opened())[1]).toMatch(/^blob:/)
})

/** A picture drawn in the browser (nothing is kept in the repository): a red disc, on white or on nothing. */
async function picture(page: Page, w: number, h: number, type: 'png' | 'jpeg' | 'webp', clear = false) {
  const b64 = await page.evaluate(
    async ({ w, h, type, clear }) => {
      const c = document.createElement('canvas')
      c.width = w
      c.height = h
      const g = c.getContext('2d')!
      if (!clear) {
        g.fillStyle = '#fff'
        g.fillRect(0, 0, w, h)
      }
      g.fillStyle = '#c0392b'
      g.beginPath()
      g.arc(w / 2, h / 2, Math.min(w, h) / 3, 0, 7)
      g.fill()
      return c.toDataURL(`image/${type}`, 0.9).split(',')[1]
    },
    { w, h, type, clear },
  )
  return Buffer.from(b64, 'base64')
}

/** A phone scan: a large JPEG that hardly compresses (pixel noise), as many megabytes as a camera makes. */
async function scan(page: Page) {
  const b64 = await page.evaluate(async () => {
    const c = document.createElement('canvas')
    c.width = 4200
    c.height = 2800
    const g = c.getContext('2d')!
    const d = g.createImageData(c.width, c.height)
    const seed = new Uint8Array(65536)
    crypto.getRandomValues(seed)
    for (let i = 0; i < d.data.length; i++) d.data[i] = i % 4 === 3 ? 255 : seed[(i * 7) % 65536]
    g.putImageData(d, 0, 0)
    const blob = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/jpeg', 0.95))
    const a = new Uint8Array(await blob!.arrayBuffer())
    let s = ''
    for (let i = 0; i < a.length; i += 8192) s += String.fromCharCode(...a.subarray(i, i + 8192))
    return btoa(s)
  })
  return Buffer.from(b64, 'base64')
}

/** What a stored picture really is: its size in pixels and bytes, and the alpha of its corner. */
async function look(page: Page, alt: string) {
  return page.evaluate(async (alt) => {
    const im = document.querySelector<HTMLImageElement>(`img[alt="${alt}"]`)!
    const blob = await (await fetch(im.src)).blob()
    const bm = await createImageBitmap(blob)
    const c = document.createElement('canvas')
    c.width = bm.width
    c.height = bm.height
    const g = c.getContext('2d')!
    g.drawImage(bm, 0, 0)
    return { w: bm.width, h: bm.height, bytes: blob.size, type: blob.type, corner: g.getImageData(1, 1, 1, 1).data[3], centre: Array.from(g.getImageData(bm.width >> 1, bm.height >> 1, 1, 1).data) }
  }, alt)
}

test('the owner uploads his own logo, signature and seal: a PNG or JPG shows as it prints, anything else is refused, a scan is shrunk, a clear background stays clear', async ({ page, problems }, info) => {
  void problems
  const h = await asAdmin(page)
  const was = await settingsOf(page, h)
  // Every picture the screen sends to the server (a refused one must never be sent).
  let sent = 0
  page.on('request', (r) => { if (r.method() === 'POST' && /\/api\/v1\/files$/.test(r.url())) sent++ })
  try {
    await go(page, '/billing?tab=settings')
    await expect(page.getByText('PNG or JPG').first()).toBeVisible()
    const logoBox = page.locator('input[type=file][aria-label="Upload logo"]')
    await expect(logoBox).toHaveAttribute('accept', /image\/png/)

    // A small PNG: its preview, its name, and a way to take it away.
    await logoBox.setInputFiles({ name: 'fmt-logo.png', mimeType: 'image/png', buffer: await picture(page, 400, 160, 'png') })
    await expect(page.getByAltText('The logo as it prints')).toBeVisible()
    await expect(page.getByText('fmt-logo.png')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Replace logo' })).toBeVisible()
    expect(sent).toBe(1)

    // Other kinds of picture are refused in plain words, and nothing is put in the box or sent (a WEBP, a GIF, a PDF scan, a WEBP named ".png").
    await page.getByRole('button', { name: 'Remove logo' }).click()
    await expect(page.getByAltText('The logo as it prints')).toHaveCount(0)
    const webp = await picture(page, 60, 30, 'webp')
    for (const [name, mimeType, buffer] of [
      ['fmt-photo.webp', 'image/webp', webp],
      ['fmt-anim.gif', 'image/gif', Buffer.from('GIF89a\u0001\u0000\u0001\u0000\u0000\u0000\u0000;', 'latin1')],
      ['fmt-scan.pdf', 'application/pdf', Buffer.from('%PDF-1.4\n% made up\n')],
      ['fmt-disguised.png', 'image/png', webp],
    ] as const) {
      await logoBox.setInputFiles({ name, mimeType, buffer })
      await expect(page.getByRole('alert').filter({ hasText: 'Use a PNG or JPG picture' }).first(), name).toBeVisible()
      await expect(page.getByAltText('The logo as it prints'), name).toHaveCount(0)
    }
    expect(sent, 'refused pictures never leave the browser').toBe(1)
    // The server holds the line too: the same refusal when a WEBP is sent to it straight, for each of the three pictures.
    for (const purpose of ['billing.logo', 'billing.signature', 'billing.seal']) {
      const r = await page.request.post('/api/v1/files', { ...h, multipart: { purpose, file: { name: 'x.webp', mimeType: 'image/webp', buffer: webp } } })
      expect(r.status(), purpose).toBeGreaterThanOrEqual(400)
      expect(r.status(), purpose).toBeLessThan(500)
      expect(JSON.stringify(await r.json()), purpose).toContain('PNG or JPG')
    }

    // A seal on a clear background stays clear (the corner of the stored picture has no colour), shrunk to a sensible size.
    const sealBox = page.locator('input[type=file][aria-label="Upload seal"]')
    await sealBox.setInputFiles({ name: 'fmt-seal.png', mimeType: 'image/png', buffer: await picture(page, 2400, 1600, 'png', true) })
    await expect(page.getByAltText('The seal as it prints')).toBeVisible()
    const seal = await look(page, 'The seal as it prints')
    expect(seal.type).toBe('image/png')
    expect(Math.max(seal.w, seal.h)).toBeLessThanOrEqual(1000)
    expect(seal.corner, 'the corner of the seal is clear').toBe(0)
    expect(seal.centre.slice(0, 3)).toEqual([192, 57, 43])

    // A phone scan of several megabytes does not go on every PDF and e-mail as it is.
    const big = await scan(page)
    expect(big.length, 'the test scan is a real phone-size picture').toBeGreaterThan(2_000_000)
    await page.locator('input[type=file][aria-label="Upload signature"]').setInputFiles({ name: 'fmt-scan.jpg', mimeType: 'image/jpeg', buffer: big })
    await expect(page.getByAltText('The signature as it prints')).toBeVisible({ timeout: 90_000 })
    const sign = await look(page, 'The signature as it prints')
    expect(sign.type).toBe('image/jpeg')
    expect(Math.max(sign.w, sign.h)).toBeLessThanOrEqual(1000)
    expect(sign.bytes, 'shrunk').toBeLessThan(big.length / 4)
    // The logo again (it prints at the top left of the company block), and one more refusal on screen, so the screen can be looked at with the three pictures in their boxes.
    await logoBox.setInputFiles({ name: 'fmt-logo.png', mimeType: 'image/png', buffer: await picture(page, 400, 160, 'png') })
    await expect(page.getByAltText('The logo as it prints')).toBeVisible()
    await logoBox.setInputFiles({ name: 'fmt-photo.webp', mimeType: 'image/webp', buffer: webp })
    await expect(page.getByRole('alert').filter({ hasText: 'Use a PNG or JPG picture' }).first()).toBeVisible()
    await shoot(page, info, 'settings-uploads')

    // Saved, they print: the invoice page shows the seal and the signature in the signatory box, above "Authorised Signatory".
    await page.getByRole('button', { name: 'Save billing settings' }).click()
    await expect(page.getByText('Billing settings saved').last()).toBeVisible()
    await go(page, `/billing/${madeId}`)
    const sheet = page.locator('article')
    await expect(sheet.getByAltText('Seal')).toBeVisible()
    await expect(sheet.getByAltText('Signature')).toBeVisible()
    // The logo is at the top left of the company block: in the left half of the sheet, above the consignee.
    const [logoAt, sheetAt, consigneeAt] = await Promise.all([sheet.locator('img').first().boundingBox(), sheet.boundingBox(), sheet.getByText('Consignee (Ship to)').boundingBox()])
    expect(logoAt!.y, 'the logo is above the consignee').toBeLessThan(consigneeAt!.y)
    expect(logoAt!.x + logoAt!.width / 2, 'the logo is in the left half').toBeLessThan(sheetAt!.x + sheetAt!.width / 2)
    // (An inner locator is looked for inside each outer box, so it starts from the page, not from the sheet.)
    const signatory = sheet.locator('div').filter({ has: page.getByText(/^for /) }).filter({ has: page.getByAltText('Signature') }).last()
    const [box, sig, label] = await Promise.all([signatory.boundingBox({ timeout: 30_000 }), sheet.getByAltText('Signature').boundingBox(), sheet.getByText(/Authorised Signatory/).boundingBox()])
    expect(sig!.y, 'the signature is above "Authorised Signatory"').toBeLessThan(label!.y)
    expect(sig!.y, 'and inside the signatory box').toBeGreaterThanOrEqual(box!.y)
    await shoot(page, info, 'invoice-with-seal-and-signature', sheet)
    // A document that hides them prints without.
    const r = await page.request.patch(`/api/v1/billing/docs/${madeId}`, { ...h, data: { showSeal: false } })
    expect(r.ok(), await r.text()).toBe(true)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await expect(sheet.getByText('Consignee (Ship to)')).toBeVisible()
    await expect(sheet.getByAltText('Seal')).toHaveCount(0)
    await expect(sheet.getByAltText('Signature')).toHaveCount(0)
    // The PDF still comes (with the pictures in it or not).
    const pdf = await page.request.get(`/api/v1/billing/docs/${madeId}/pdf?template=gst`, h)
    expect(pdf.ok()).toBe(true)
    expect((await pdf.body()).subarray(0, 4).toString()).toBe('%PDF')
  } finally {
    // Every setting back as it was found before the second test changed any (the terms of delivery and the declaration too).
    await putBack(page, h, { ...was, termsOfDelivery: originalTerms ?? was.termsOfDelivery })
  }
})

test('on a phone: the invoice, the editor section and the settings do not run off the side', async ({ page, problems }, info) => {
  void problems
  await page.setViewportSize({ width: 390, height: 844 })
  await asAdmin(page)
  const sideways = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  await go(page, `/billing/${madeId}`)
  await expect(page.locator('article').getByText('Consignee (Ship to)')).toBeVisible()
  expect(await sideways(), 'the invoice page').toBeLessThanOrEqual(1)
  await shoot(page, info, 'invoice-page-390')
  // The sheet keeps its width and scrolls inside its own box.
  expect(await page.locator('article > div').evaluate((e) => e.scrollWidth > e.clientWidth)).toBe(true)
  // ... and says so: a visible hint, a box the keyboard can reach and move (no mouse or touch needed), soft edges drawn on it.
  const sheetBox = page.getByRole('region', { name: 'The document, scrolls sideways' })
  await expect(page.getByText(/Scroll sideways to see the whole page/)).toBeVisible()
  await expect(sheetBox).toBeVisible()
  expect(await sheetBox.evaluate((e) => getComputedStyle(e).backgroundImage)).toContain('gradient')
  await sheetBox.focus()
  await page.keyboard.press('ArrowRight')
  await expect.poll(() => sheetBox.evaluate((e) => e.scrollLeft), { message: 'the arrow key moves the sheet' }).toBeGreaterThan(0)
  // A tablet held upright (768 px) shows the whole sheet: no hint, no scrolling box.
  await page.setViewportSize({ width: 768, height: 1024 })
  await expect(page.getByText(/Scroll sideways to see the whole page/)).toHaveCount(0)
  await expect.poll(() => page.locator('article > div').evaluate((e) => e.scrollWidth > e.clientWidth)).toBe(false)
  await page.setViewportSize({ width: 390, height: 844 })
  await go(page, `/billing/${madeId}/edit`)
  const panel = page.getByRole('region', { name: 'Dispatch and reference details' })
  await expect(panel.getByLabel("Buyer's Order No.", { exact: true })).toBeVisible()
  expect(await sideways(), 'the editor').toBeLessThanOrEqual(1)
  const box = await panel.getByLabel("Buyer's Order No.", { exact: true }).boundingBox()
  expect(box!.x + box!.width).toBeLessThanOrEqual(390)
  await shoot(page, info, 'editor-section-390')
  // With the keyboard up (a short screen) a box that takes focus is not left hidden under the bar with the Save buttons or the bottom menu
  // (a browser leaves a box alone when 32 px of it already show, so for the tall Terms box the first line of text must be clear).
  await page.setViewportSize({ width: 390, height: 430 })
  for (const label of ["Buyer's Order No.", 'Destination', 'Terms of Delivery']) {
    const field = panel.getByLabel(label, { exact: true })
    await field.focus()
    await expect
      .poll(async () => {
        const at = await field.boundingBox()
        const bars = await page.evaluate(() => [...document.querySelectorAll('div.sticky.bottom-20, nav.fixed')].map((e) => e.getBoundingClientRect().top).filter((t) => t > 0))
        return at!.y + Math.min(at!.height, 32) <= Math.min(...bars) + 1
      }, { message: `${label} is not under the bars` })
      .toBe(true)
  }
  await page.setViewportSize({ width: 390, height: 844 })
  await go(page, '/billing?tab=settings')
  await expect(page.getByRole('radiogroup', { name: 'Print template' })).toBeVisible()
  expect(await sideways(), 'the settings').toBeLessThanOrEqual(1)
  await shoot(page, info, 'settings-390')
})
