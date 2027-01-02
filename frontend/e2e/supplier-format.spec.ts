import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Locator, Page, Route, TestInfo } from '@playwright/test'
import { test, expect, signIn } from './fixtures'

/**
 * The company's own tax invoice in the supplier format ("Tax invoice (supplier format)" in Billing > Settings). Made-up company data only
 * (the demo company, a made-up customer with a GSTIN that passes the check, a made-up vendor). The Super Admin:
 *  - picks the format in Billing > Settings (it sits after the GST one, nothing runs off the side on a phone) and it is kept;
 *  - opens an invoice and sees the supplier paper, with "Supplier format" chosen in the layout switch; Print opens the PDF of that format, and
 *    every word of the PDF is on the screen's paper and every word of the paper is in the PDF;
 *  - a quotation and a pro forma under the same format are still the GST price sheet, and Print gives that price sheet's PDF;
 *  - on a phone the paper scrolls sideways and says so in the same sentence as the GST sheet ("Scroll sideways ... Print and PDF give the paper copy.");
 *  - the quick view of an invoice offers the format too;
 *  - the vendor form keeps a vendor's PIN, CIN, Udyam number, invoice terms, jurisdiction and bank line, and says in plain words what is wrong;
 *  - the Settings page says the company's PIN, PAN and CIN are printed on its own supplier-format invoices.
 * Six sign-ins on the seeded demo; every test puts the company's print settings back as it found them.
 */
test.describe.configure({ mode: 'serial' })

const FONTS = /^https:\/\/fonts\.(googleapis|gstatic)\.com\//
const noFonts = (r: Route) => r.fulfill({ status: 200, contentType: 'text/css', body: '' })
const SCROLL_HINT = 'Scroll sideways to see the whole page. Print and PDF give the paper copy.'

test.beforeEach(async ({ page }) => {
  // The machines these runs are made on stall for about ten seconds at times: room for that.
  test.setTimeout(300_000)
  await page.addInitScript(() => { try { sessionStorage.setItem('backup:later', '1') } catch { /* private mode */ } })
  await page.route(FONTS, noFonts)
})

/** A page is there once its HTML is (the boxes wait for their own content); the load event also waits for every picture and font. */
const go = (page: Page, url: string) => page.goto(url, { waitUntil: 'domcontentloaded' })

/** The screen (or one box of it) kept as a picture with the test's results (and in the folder UI_SHOTS, when it is set), to look at: tall enough to hold a whole page, whatever its width. */
async function shoot(page: Page, info: TestInfo, name: string, of?: Locator) {
  const was = page.viewportSize()!
  await page.setViewportSize({ width: was.width, height: 2600 })
  await info.attach(name, { body: await (of ?? page).screenshot(process.env.UI_SHOTS ? { path: path.join(process.env.UI_SHOTS, `${name}.png`) } : {}), contentType: 'image/png' })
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
  const first = `08SPFXY${String(stamp % 10000).padStart(4, '0')}Q1Z`
  let sum = 0
  for (let i = 0; i < 14; i++) {
    const p = CHARS.indexOf(first[i]) * (i % 2 ? 2 : 1)
    sum += Math.floor(p / 36) + (p % 36)
  }
  return first + CHARS[(36 - (sum % 36)) % 36]
}

type Settings = { template: string; termsOfDelivery?: string; declaration?: string; logo?: { id: string } | null; signature?: { id: string } | null; seal?: { id: string } | null }
/** What the company holds as settings, to put back. */
async function settingsOf(page: Page, h: Auth) {
  return (await (await page.request.get('/api/v1/billing/settings', h)).json()).data as Settings
}
async function save(page: Page, h: Auth, data: Record<string, unknown>) {
  const r = await page.request.put('/api/v1/billing/settings', { ...h, data })
  expect(r.ok(), await r.text()).toBe(true)
}
const putBack = (page: Page, h: Auth, was: Settings) =>
  save(page, h, { template: was.template, termsOfDelivery: was.termsOfDelivery || '', declaration: was.declaration || '', logoId: was.logo?.id || null, signatureId: was.signature?.id || null, sealId: was.seal?.id || null })

const stamp = Date.now()
const CUSTOMER = `Supplier Fmt Traders ${stamp}`
type Made = { customerId: string; invoice: { id: string; number: string }; quotation: { id: string }; proforma: { id: string } }
let made: Made | null = null

/** A customer, an invoice with typed dispatch details, a quotation and a pro forma for it (made through the API: same rules, no typing). */
async function madeUp(page: Page, h: Auth): Promise<Made> {
  if (made) return made
  const c = await page.request.post('/api/v1/customers', {
    ...h,
    data: { name: CUSTOMER, phone: `9${String(stamp).slice(-9)}`, gstin: madeUpGstin(stamp), state: 'Rajasthan', address: '22 Sample Road\nTestville', city: 'Testville', pincode: '313205' },
  })
  expect(c.ok(), await c.text()).toBe(true)
  const customerId = (await c.json()).data.id as string
  const doc = async (type: string, extra: Record<string, unknown> = {}) => {
    const r = await page.request.post('/api/v1/billing/docs', {
      ...h,
      data: { type, customerId, items: [{ name: 'Fmt router', hsn: '85176200', qty: 3, unit: 'Nos', unitPrice: 1000, gstRate: 18 }, { name: 'Fmt cable', hsn: '85444200', qty: 2, unit: 'Nos', unitPrice: 250, gstRate: 5 }], saveAs: 'final', ...extra },
    })
    expect(r.ok(), await r.text()).toBe(true)
    return (await r.json()).data as { id: string; number: string }
  }
  made = {
    customerId,
    invoice: await doc('invoice', { dispatch: { deliveryNote: 'DN-SPF-77', paymentTerms: '30 Days', buyerOrderNo: 'PO-SPF-4512', buyerOrderDate: '2026-12-10', dispatchDocNo: 'LR-SPF-9001', dispatchedThrough: 'Spf Express Cargo', destination: 'Jodhpur' } }),
    quotation: await doc('quotation', { validUntil: '2027-02-01' }),
    proforma: await doc('proforma'),
  }
  return made
}

// ---------------------------------------------------------------- the words of the paper and of the PDF
const words = (s: string) => s.replace(/[\s\u00a0]+/g, ' ').trim()
/** The pages of a PDF as the text strings drawn on them (the backend's PDF reader, the one the layout tests use). */
async function pdfStrings(body: Buffer): Promise<string[]> {
  const mod = (await import(pathToFileURL(path.resolve(import.meta.dirname, '../../backend/tests/pdf-read.js')).href)) as {
    readPdf: (b: Buffer) => { pages: { texts: { s: string }[] }[] }
  }
  return mod.readPdf(body).pages.flatMap((p) => p.texts.map((t) => words(t.s)).filter(Boolean))
}
/** What a person reads on the supplier paper: its hint for a narrow screen is not the invoice's text. */
const paperText = (root: Locator) =>
  root.evaluate((el) => {
    const c = el.cloneNode(true) as HTMLElement
    c.querySelectorAll('[data-sp-hint], .sr-only').forEach((x) => x.remove())
    document.body.append(c)
    const t = c.innerText
    c.remove()
    return t
  }).then(words)
/** "Page 2 of 3" is the page's own caption, not the invoice's text. */
const noCaptions = (s: string) => s.replace(/\bPage \d+( of \d+)?\b/g, ' ')
/** A paper may wrap a long line over two where the PDF keeps it whole, so text is compared without its spaces as well. */
const squash = (s: string) => noCaptions(s).replace(/\s+/g, '')
/** Every word of each side is somewhere in the other: nothing missing and nothing extra. */
function sameText(screen: string, pdf: string) {
  const wordsOf = (s: string) => noCaptions(s).split(' ').filter(Boolean)
  expect(wordsOf(pdf).filter((w) => !squash(screen).includes(w)), 'words of the PDF that the screen does not show').toEqual([])
  expect(wordsOf(screen).filter((w) => !squash(pdf).includes(w)), 'words of the screen that the PDF does not have').toEqual([])
}

/** Print: the PDF of the format is asked for, it is a PDF, a tab opens for it; returns its text. */
async function printOpensPdf(page: Page, docId: string, format: string) {
  const asked = page.waitForResponse((r) => new RegExp(`/billing/docs/${docId}/pdf\\?template=${format}$`).test(r.url()))
  const opened = page.waitForEvent('popup')
  await page.getByRole('button', { name: 'Print', exact: true }).click()
  const res = await asked
  const popup = await opened
  expect(res.status()).toBe(200)
  expect(res.headers()['content-type']).toContain('application/pdf')
  const body = await res.body()
  expect(body.subarray(0, 5).toString()).toBe('%PDF-')
  await popup.close()
  return pdfStrings(body)
}

const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)

test('Billing > Settings: "Tax invoice (supplier format)" is offered after the GST format, picking it is kept, and a phone shows the whole list', async ({ page, problems }, info) => {
  void problems
  const h = await asAdmin(page)
  const was = await settingsOf(page, h)
  try {
    await go(page, '/billing?tab=settings')
    const group = page.getByRole('radiogroup', { name: 'Print template' })
    await expect(group.getByRole('radio')).toHaveCount(5)
    await expect(group.getByRole('radio').nth(0)).toHaveAccessibleName('Tax invoice (GST format)')
    await expect(group.getByRole('radio').nth(1)).toHaveAccessibleName('Tax invoice (supplier format)')
    await group.getByRole('radio', { name: 'Tax invoice (supplier format)' }).click()
    await expect(group.getByRole('radio', { name: 'Tax invoice (supplier format)' })).toHaveAttribute('aria-checked', 'true')
    // what the format is, in plain words, and what it leaves as it was
    await expect(page.getByText(/Quotations and proformas still print as the price sheet, and purchase bills as Classic/)).toBeVisible()
    await page.getByRole('button', { name: 'Save billing settings' }).click()
    await expect(page.getByText('Billing settings saved').last()).toBeVisible()
    await shoot(page, info, 'settings-supplier-1440')
    expect((await settingsOf(page, h)).template).toBe('supplier')
    await page.reload({ waitUntil: 'domcontentloaded' })
    await expect(page.getByRole('radiogroup', { name: 'Print template' }).getByRole('radio', { name: 'Tax invoice (supplier format)' })).toHaveAttribute('aria-checked', 'true')
    // a phone: nothing runs off the side
    await page.setViewportSize({ width: 390, height: 844 })
    await go(page, '/billing?tab=settings')
    await expect(page.getByRole('radiogroup', { name: 'Print template' })).toBeVisible()
    expect(await sideways(page), 'the settings on a phone').toBeLessThanOrEqual(1)
    // the five-option strip scrolls inside its own box: the panel keeps its width and every box of it stays inside the panel
    const panel = page.locator('section', { has: page.getByRole('heading', { name: 'Print & PDF' }) })
    const edge = (await panel.boundingBox())!
    const strip = (await page.getByRole('radiogroup', { name: 'Print template' }).boundingBox())!
    const signatory = (await panel.getByLabel('Signatory name').boundingBox())!
    expect(strip.x + strip.width, 'the template strip').toBeLessThanOrEqual(edge.x + edge.width)
    expect(signatory.x + signatory.width, 'a box of the panel').toBeLessThanOrEqual(edge.x + edge.width)
    expect(edge.x + edge.width, 'the panel').toBeLessThanOrEqual(390)
    await shoot(page, info, 'settings-supplier-390')
  } finally {
    await putBack(page, h, was)
  }
  expect((await settingsOf(page, h)).template).toBe(was.template)
})

test('an invoice shows the supplier paper, "Supplier format" is chosen, Print opens its PDF and the PDF says what the paper says', async ({ page, problems }, info) => {
  void problems
  const h = await asAdmin(page)
  const was = await settingsOf(page, h)
  try {
    await save(page, h, { template: 'supplier' })
    const m = await madeUp(page, h)
    await go(page, `/billing/${m.invoice.id}`)
    const paper = page.locator('[data-sp-root]')
    await expect(paper).toBeVisible()
    await expect(paper).toHaveAttribute('aria-label', `TAX INVOICE ${m.invoice.number}`)
    const text = await paperText(paper)
    for (const w of [CUSTOMER, madeUpGstin(stamp), m.invoice.number, 'Spf Express Cargo', 'LR-SPF-9001', 'PO-SPF-4512', 'Jodhpur', 'Original Copy', 'Authorised Signatory', 'Testville - 313205']) {
      expect(text, w).toContain(w)
    }
    // the layout switch: "Supplier format" is chosen, and "Tax invoice" (the GST format) is one click away
    const layout = page.getByRole('radiogroup', { name: 'Print layout' })
    await expect(layout.getByRole('radio')).toHaveCount(5)
    await expect(layout.getByRole('radio', { name: 'Supplier format' })).toHaveAttribute('aria-checked', 'true')
    await expect(layout.getByRole('radio', { name: 'Tax invoice' })).toHaveAttribute('aria-checked', 'false')
    await shoot(page, info, 'invoice-supplier-1440', paper)
    // Print: the PDF of the supplier format; its words are the paper's words
    const pdf = await printOpensPdf(page, m.invoice.id, 'supplier')
    sameText(text, pdf.join(' '))
    // the PDF button asks for the same PDF
    const asked = page.waitForResponse((r) => new RegExp(`/billing/docs/${m.invoice.id}/pdf\\?template=supplier$`).test(r.url()))
    await page.getByRole('button', { name: 'PDF', exact: true }).click()
    expect((await asked).headers()['content-type']).toContain('application/pdf')
    // one click to the GST format and back: each is its own paper
    await layout.getByRole('radio', { name: 'Tax invoice' }).click()
    await expect(page.locator('article').getByText('Consignee (Ship to)')).toBeVisible()
    await expect(page.locator('[data-sp-root]')).toHaveCount(0)
    await layout.getByRole('radio', { name: 'Supplier format' }).click()
    await expect(page.locator('[data-sp-root]')).toBeVisible()
  } finally {
    await putBack(page, h, was)
  }
})

test('a quotation and a pro forma under the supplier format are still the GST price sheet, and Print gives that price sheet\'s PDF', async ({ page, problems }, info) => {
  void problems
  const h = await asAdmin(page)
  const was = await settingsOf(page, h)
  try {
    await save(page, h, { template: 'supplier' })
    const m = await madeUp(page, h)
    for (const [what, id, word] of [['quotation', m.quotation.id, 'QUOTATION'], ['pro forma', m.proforma.id, 'PROFORMA INVOICE']] as const) {
      await go(page, `/billing/${id}`)
      await expect(page.locator('article')).toBeVisible()
      await expect(page.getByRole('radiogroup', { name: 'Print layout' }).getByRole('radio', { name: 'Supplier format' })).toHaveAttribute('aria-checked', 'true')
      await expect(page.locator('[data-sp-root]'), `${what} has no supplier paper`).toHaveCount(0)
      await expect(page.locator('article').getByText(CUSTOMER).first(), what).toBeVisible()
      await shoot(page, info, `${what.replace(' ', '-')}-under-supplier`, page.locator('article'))
      const pdf = await printOpensPdf(page, id, 'supplier')
      expect(pdf, `the ${what} PDF`).toContain(word)
      expect(pdf, `the ${what} PDF is the price sheet, not the supplier paper`).not.toContain('Original Copy')
      // and it is the very PDF the GST format gives
      const gst = await (await page.request.get(`/api/v1/billing/docs/${id}/pdf?template=gst`, h)).body()
      expect(pdf).toEqual(await pdfStrings(gst))
    }
  } finally {
    await putBack(page, h, was)
  }
})

test('on a phone the supplier paper scrolls sideways and says so in the GST sheet\'s own words; a wide screen has no hint', async ({ page, problems }, info) => {
  void problems
  const h = await asAdmin(page)
  const was = await settingsOf(page, h)
  try {
    await save(page, h, { template: 'supplier' })
    const m = await madeUp(page, h)
    await page.setViewportSize({ width: 390, height: 844 })
    await go(page, `/billing/${m.invoice.id}`)
    const paper = page.locator('[data-sp-root]')
    await expect(paper).toBeVisible()
    const hint = paper.locator('[data-sp-hint]')
    await expect(hint).toBeVisible()
    await expect(hint).toHaveText(SCROLL_HINT)
    expect((await hint.innerText()).toLowerCase()).not.toContain('pinch')
    expect(await sideways(page), 'the invoice page on a phone').toBeLessThanOrEqual(1)
    await shoot(page, info, 'invoice-supplier-390')
    // the box the keyboard can reach and move
    const box = page.getByRole('region', { name: 'Invoice pages, scrolls sideways on a narrow screen' })
    await box.focus()
    await page.keyboard.press('ArrowRight')
    await expect.poll(() => box.evaluate((e) => e.scrollLeft), { message: 'the arrow key moves the paper' }).toBeGreaterThan(0)
    // the same sentence as the GST sheet says on the same screen
    await page.getByRole('radio', { name: 'Tax invoice' }).click()
    await expect(page.getByText(/Scroll sideways to see the whole page/)).toHaveText(SCROLL_HINT)
    // a wide screen shows the whole page: no hint
    await page.getByRole('radio', { name: 'Supplier format' }).click()
    await page.setViewportSize({ width: 1440, height: 1000 })
    await expect(page.locator('[data-sp-root]')).toBeVisible()
    await expect(page.locator('[data-sp-hint]')).toBeHidden()
  } finally {
    await putBack(page, h, was)
  }
})

test('the quick view of an invoice offers "Supplier format" too, and shows the same paper', async ({ page, problems }, info) => {
  void problems
  const h = await asAdmin(page)
  const was = await settingsOf(page, h)
  try {
    await save(page, h, { template: 'supplier' })
    const m = await madeUp(page, h)
    await go(page, '/billing?tab=invoice')
    await page.getByRole('button', { name: `View ${m.invoice.number}` }).first().click()
    const quick = page.getByRole('dialog')
    await quick.getByRole('radio', { name: 'Full view' }).click()
    await expect(quick.getByRole('radio', { name: 'Supplier format' })).toHaveAttribute('aria-checked', 'true')
    await expect(quick.locator('[data-sp-root]')).toBeVisible()
    await expect(quick.getByText(CUSTOMER).first()).toBeVisible()
    await shoot(page, info, 'quick-view-supplier')
  } finally {
    await putBack(page, h, was)
  }
})

test('the vendor form keeps a vendor\'s PIN, CIN, Udyam number, invoice terms, jurisdiction and bank line, and says what is wrong in plain words', async ({ page, problems }, info) => {
  void problems
  const h = await asAdmin(page)
  const name = `Supplier Fmt Vendor ${stamp}`
  const DETAILS = { 'PIN code': '560099', CIN: 'U98765KA2012PTC654321', 'Udyam number': 'UDYAM-KA-03-0004321', 'Terms printed on the invoice': 'Goods once sold will not be taken back.\n\nInterest is charged on late payment.', 'Jurisdiction (city or state)': 'Sample Town', 'Bank line printed on the invoice': 'Made Up Bank, Sample Branch, A/C NO. 000033334444, IFSC MADE0000002' }
  const vendors = async () => (await (await page.request.get(`/api/v1/billing/vendors?q=${encodeURIComponent(name)}`, h)).json()).data as { id: string; pincode?: string; cin?: string; udyam?: string; invoiceTerms?: string; jurisdiction?: string; invoiceBankLine?: string; state?: string }[]
  await go(page, '/billing?tab=vendors')
  await page.getByRole('button', { name: 'Vendor', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'New vendor' })
  await expect(dialog).toBeVisible()
  await dialog.getByLabel('Name', { exact: true }).fill(name)
  await dialog.getByLabel('GSTIN', { exact: true }).fill(madeUpGstin(stamp + 1).replace(/^08/, '29'))
  // the typo check is a warning, not a wall: a GSTIN whose last character is wrong can still be saved
  const fieldset = dialog.getByRole('group', { name: 'Invoice details' })
  await expect(fieldset).toBeVisible()
  await shoot(page, info, 'vendor-form-invoice-details')
  // a wrong PIN and a wrong CIN: plain words, nothing saved
  await fieldset.getByLabel('PIN code', { exact: true }).fill('5600')
  await fieldset.getByLabel('CIN', { exact: true }).fill('U1234')
  await dialog.getByRole('button', { name: 'Save vendor' }).click()
  await expect(dialog.getByText('Enter a 6-digit PIN code that does not start with 0, like 600001')).toBeVisible()
  await expect(dialog.getByText(/Enter the 21-character CIN/)).toBeVisible()
  expect((await vendors()).length, 'nothing was saved').toBe(0)
  // right ones
  for (const [label, value] of Object.entries(DETAILS)) await fieldset.getByLabel(label, { exact: true }).fill(value)
  await dialog.getByRole('button', { name: 'Save vendor' }).click()
  await expect(dialog).toBeHidden()
  const [saved] = await vendors()
  expect(saved, 'the vendor is saved').toBeTruthy()
  expect(saved).toMatchObject({ pincode: '560099', cin: 'U98765KA2012PTC654321', udyam: 'UDYAM-KA-03-0004321', jurisdiction: 'Sample Town', invoiceBankLine: DETAILS['Bank line printed on the invoice'] })
  expect(saved.invoiceTerms).toBe(DETAILS['Terms printed on the invoice'])
  expect(saved.state, 'the state was taken from the GSTIN').toBe('Karnataka')
  // the form reads them back, one box changed and one emptied
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.getByPlaceholder(/Search name, phone, GSTIN/).fill(name)
  await page.getByText(name).first().click()
  await page.getByRole('button', { name: 'Edit', exact: true }).first().click()
  const edit = page.getByRole('dialog', { name: `Edit ${name}` })
  const again = edit.getByRole('group', { name: 'Invoice details' })
  for (const [label, value] of Object.entries(DETAILS)) await expect(again.getByLabel(label, { exact: true }), label).toHaveValue(value)
  await again.getByLabel('PIN code', { exact: true }).fill('560100')
  await again.getByLabel('Jurisdiction (city or state)', { exact: true }).fill('')
  await edit.getByRole('button', { name: 'Save vendor' }).click()
  await expect(edit).toBeHidden()
  const [after] = await vendors()
  expect(after).toMatchObject({ pincode: '560100', cin: 'U98765KA2012PTC654321' })
  expect(after.jurisdiction || '').toBe('')
  // a phone: the form does not run off the side
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole('button', { name: 'Edit', exact: true }).first().click()
  const narrow = page.getByRole('dialog', { name: `Edit ${name}` })
  await expect(narrow.getByRole('group', { name: 'Invoice details' })).toBeVisible()
  const right = await narrow.evaluate((e) => e.getBoundingClientRect().right)
  expect(right).toBeLessThanOrEqual(391)
  expect(await sideways(page), 'the vendor form on a phone').toBeLessThanOrEqual(1)
  await shoot(page, info, 'vendor-form-390')
})

test('the Settings page says the company\'s PIN, PAN and CIN are printed on its own supplier-format invoices', async ({ page, problems }) => {
  void problems
  await asAdmin(page)
  await go(page, '/settings')
  await expect(page.getByText('These are printed on the invoices your distributors and dealers receive, on their ledgers, and on your own invoices when you pick the supplier format in Billing settings. A box left empty prints nothing.')).toBeVisible()
})
