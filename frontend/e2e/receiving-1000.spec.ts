import { deflateRawSync } from 'node:zlib'
import { request as pwRequest, test, expect, type APIRequestContext, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { PASSWORD, signIn } from './fixtures'

/**
 * The owner's receiving story, in the browser (docs/VENDOR_SCM_PLAN.md phase 4b): a vendor dispatches 1,000 serial numbers; the
 * company receives them in two sittings (typed and pasted, then an Excel file), sees which are correct, wrong and missing, marks some
 * damaged with a photo, and presses "Report to vendor now" once: the vendor sees the claims in its portal at once, without reloading,
 * and the damaged and wrong units are sent back. Then 5,000 serial numbers to show the page stays quick, and the 390 px phone layout
 * with the camera path. The vendor side is the demo vendor's portal login (vendor@demo.local); the dispatch is the vendor's own API call.
 */
test.use({ actionTimeout: 20_000 })
test.describe.configure({ mode: 'serial' })

const SHOTS = process.env.E2E_SHOTS || ''
const perf: string[] = []
const note = (s: string) => { perf.push(s); console.log(`PERF ${s}`) }

// ---- a real .xlsx (zip of XML parts), one column of text, built here so the browser's reader is tested end to end ----
const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})
const crc32 = (b: Buffer) => {
  let c = 0xffffffff
  for (const x of b) c = CRC[(c ^ x) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
function zip(files: Record<string, string>) {
  const locals: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text, 'utf8')
    const data = deflateRawSync(raw)
    const n = Buffer.from(name, 'utf8')
    const head = Buffer.alloc(30)
    head.writeUInt32LE(0x04034b50, 0)
    head.writeUInt16LE(20, 4)
    head.writeUInt16LE(8, 8)
    head.writeUInt32LE(crc32(raw), 14)
    head.writeUInt32LE(data.length, 18)
    head.writeUInt32LE(raw.length, 22)
    head.writeUInt16LE(n.length, 26)
    locals.push(head, n, data)
    const cd = Buffer.alloc(46)
    cd.writeUInt32LE(0x02014b50, 0)
    cd.writeUInt16LE(20, 4)
    cd.writeUInt16LE(20, 6)
    cd.writeUInt16LE(8, 10)
    cd.writeUInt32LE(crc32(raw), 16)
    cd.writeUInt32LE(data.length, 20)
    cd.writeUInt32LE(raw.length, 24)
    cd.writeUInt16LE(n.length, 28)
    cd.writeUInt32LE(offset, 42)
    central.push(cd, n)
    offset += 30 + n.length + data.length
  }
  const cdBuf = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(Object.keys(files).length, 8)
  end.writeUInt16LE(Object.keys(files).length, 10)
  end.writeUInt32LE(cdBuf.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, cdBuf, end])
}
const xmlEsc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;')
/** A one-column sheet: the heading, then one serial number a row. */
function xlsxOf(heading: string, values: string[]) {
  const ns = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"'
  const rows = [heading, ...values].map((v, i) => `<row r="${i + 1}"><c r="A${i + 1}" t="inlineStr"><is><t>${xmlEsc(v)}</t></is></c></row>`).join('')
  return zip({
    '[Content_Types].xml': '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
    'xl/workbook.xml': `<?xml version="1.0"?><workbook ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Serials" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/sharedStrings.xml': `<?xml version="1.0"?><sst ${ns}/>`,
    'xl/worksheets/sheet1.xml': `<?xml version="1.0"?><worksheet ${ns}><sheetData>${rows}</sheetData></worksheet>`,
  })
}
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

// ---- people, and the API the way each one's page calls it ----
type Who = { ctx: BrowserContext; page: Page; problems: string[]; allow: Set<number> }

async function person(browser: Browser, email: string, phone = false): Promise<Who> {
  const ctx = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true } : { viewport: { width: 1440, height: 900 } })
  // The month-end backup reminder opens a dialog over an admin's page: "Remind me later".
  await ctx.addInitScript(() => { try { sessionStorage.setItem('backup:later', '1') } catch { /* private mode */ } })
  // Notification toasts open at the top right over the page's buttons: the presses go through them.
  await ctx.addInitScript(() => document.addEventListener('DOMContentLoaded', () => {
    const s = document.createElement('style')
    s.textContent = '[data-sonner-toaster], [data-sonner-toast] { pointer-events: none !important; }'
    document.head.appendChild(s)
  }))
  // The company's desk pastes from the clipboard, as a person does.
  if (!phone) await ctx.grantPermissions(['clipboard-read', 'clipboard-write'])
  if (phone) {
    // A phone with a camera that reads barcodes, as Chrome on Android does: the codes it "sees" are queued on window.__codes.
    await ctx.addInitScript(() => {
      const w = window as unknown as { BarcodeDetector: unknown; __codes: string[] }
      w.__codes = []
      w.BarcodeDetector = class { async detect() { const c = w.__codes.shift(); return c ? [{ rawValue: c }] : [] } }
      const canvas = document.createElement('canvas')
      canvas.width = 320
      canvas.height = 240
      // A camera shows moving pictures: the canvas is painted again and again so the stream delivers frames and the video starts.
      const paint = canvas.getContext('2d')!
      setInterval(() => { paint.fillStyle = `hsl(${Date.now() % 360}, 40%, 40%)`; paint.fillRect(0, 0, 320, 240) }, 60)
      navigator.mediaDevices.getUserMedia = async () => canvas.captureStream(15)
    })
  }
  const page = await ctx.newPage()
  const problems: string[] = []
  const allow = new Set<number>()
  page.on('console', (m) => {
    if (m.type() !== 'error') return
    const status = /status of (\d+)/.exec(m.text())?.[1]
    if (status && allow.has(Number(status))) return
    problems.push(`console: ${m.text()}`)
  })
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
  page.on('response', (r) => {
    if (r.url().includes('/api/') && r.status() >= 400 && !allow.has(r.status())) problems.push(`http ${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`)
  })
  await signIn(page, email)
  return { ctx, page, problems, allow }
}

/**
 * An API caller with one login's token (the page's own calls are the ones under test; this prepares and checks behind it). It uses
 * fetch: Playwright's request client and supertest can lose a reply body of a few hundred kilobytes on this machine (the server has
 * finished it), and a dispatch of 5,000 serial numbers answers with that much.
 */
const API = process.env.API_URL || process.env.BASE_URL
function apiOf(token: string) {
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' }
  const call = async (method: string, p: string, body?: unknown) => {
    const r = await fetch(`${API}/api/v1${p}`, { method, headers, body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined, signal: AbortSignal.timeout(60_000) })
    return { status: r.status, text: await r.text() }
  }
  const data = <T>(r: { status: number; text: string }, what: string) => {
    if (r.status >= 400) throw new Error(`${what} → ${r.status} ${r.text.slice(0, 300)}`)
    return (JSON.parse(r.text) as { data: T }).data
  }
  return {
    get: async <T>(p: string) => data<T>(await call('GET', p), `GET ${p}`),
    post: async <T>(p: string, body?: unknown) => data<T>(await call('POST', p, body), `POST ${p}`),
    status: async (p: string, body?: unknown) => (await call('POST', p, body)).status,
  }
}
type Api = ReturnType<typeof apiOf>

const serials = (prefix: string, n: number, from = 0) => Array.from({ length: n }, (_, k) => `${prefix}${String(from + k).padStart(5, '0')}`)

type Made = { po: { id: string; number: string }; lines: { id: string; name: string; productId: string }[]; shipmentId: string; vendorId: string }

test.describe('Receiving a 1,000-unit delivery and reporting what is wrong', () => {
  test.setTimeout(420_000)
  const stamp = Date.now().toString(36).toUpperCase()
  const A = `A${stamp}-`
  let admin: Who
  let vendor: Who
  let adminApi: Api
  let vendorApi: Api
  let raw: APIRequestContext
  let vendorId = ''
  let big: Made
  let listed: string[] = []
  let r1 = ''
  let r2 = ''
  let damageClaim = { id: '', number: '' }
  let shortClaim = { id: '', number: '' }
  const shot = async (p: Page, name: string) => { if (SHOTS) await p.screenshot({ path: `${SHOTS}/${name}.png` }) }

  /** A purchase order for the demo vendor, accepted and dispatched by the vendor with the serial numbers given per line. */
  async function order(items: { name: string; qty: number; serials?: string[] }[]): Promise<Made> {
    const lines: Made['lines'] = []
    const made: { id: string; number: string; items: { id: string; productId: string; name: string }[] } = await (async () => {
      const products: { id: string }[] = []
      for (const i of items) products.push(await adminApi.post<{ id: string }>('/products', { name: i.name, price: 2500, purchasePrice: 100, gstRate: 18, trackStock: true, openingStock: 0 }))
      return adminApi.post('/procure/orders', { vendorId, terms: 'advance', items: items.map((i, k) => ({ productId: products[k].id, qty: i.qty, unitPrice: 100, gstRate: 18 })) })
    })()
    made.items.forEach((i) => lines.push({ id: i.id, name: i.name, productId: i.productId }))
    await vendorApi.post(`/portal/vendor/orders/${made.id}/accept`)
    const t0 = Date.now()
    const sent = await vendorApi.post<{ shipments: { id: string }[] }>(`/portal/vendor/orders/${made.id}/dispatch`, {
      carrier: 'Road transport',
      lines: items.map((i, k) => ({ lineId: lines[k].id, qty: i.qty, serials: i.serials })),
    })
    note(`dispatch of ${items.reduce((a, i) => a + (i.serials?.length || 0), 0)} serial numbers by the vendor's API: ${Date.now() - t0} ms`)
    return { po: made, lines, shipmentId: sent.shipments.at(-1)!.id, vendorId }
  }

  const sheetOf = (p: Page) => p.getByRole('dialog', { name: /^(PO|GRN)\// })
  const formOf = (p: Page) => sheetOf(p).getByRole('region', { name: 'Receive goods' })
  const chip = (scope: ReturnType<typeof formOf>, label: RegExp) => scope.getByRole('button', { name: label })

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(240_000)
    raw = await pwRequest.newContext({ baseURL: API })
    admin = await person(browser, 'admin@demo.local')
    const token = async (email: string) => (await (await raw.post('/api/v1/auth/login', { data: { email, password: PASSWORD } })).json()).data.accessToken as string
    adminApi = apiOf(await token('admin@demo.local'))
    vendorApi = apiOf(await token('vendor@demo.local'))
    // The demo vendor login is a portal login of one trade partner: find that vendor's id from the company's side.
    const me = await vendorApi.get<{ partner: { id: string } }>('/portal/me')
    const partners = await adminApi.get<{ items: { id: string; vendorId: string }[] }>('/partners/vendors')
    vendorId = partners.items.find((p) => p.id === me.partner.id)!.vendorId
    expect(vendorId).toBeTruthy()
    vendor = await person(browser, 'vendor@demo.local')
  })

  test.afterAll(async () => {
    console.log(`PERF SUMMARY\n${perf.join('\n')}`)
    await raw?.dispose()
    await admin?.ctx.close()
    await vendor?.ctx.close()
  })

  test('the vendor dispatches 1,000 serial numbers', async () => {
    listed = serials(A, 1000)
    big = await order([{ name: `E2E Camera ${stamp}`, qty: 1000, serials: listed }, { name: `E2E Cable ${stamp}`, qty: 10 }])
    const view = await vendorApi.get<{ shipments: { lines: { serials: unknown[] }[] }[] }>(`/portal/vendor/orders/${big.po.id}`)
    expect(view.shipments[0].lines[0].serials).toHaveLength(1000)
  })

  test('first sitting: serials typed like a scanner and pasted; what was typed survives a reload; 600 are "still to scan", not missing', async () => {
    const { page } = admin
    await page.goto(`/billing?tab=buying&po=${big.po.id}`)
    const form = formOf(page)
    await expect(form).toBeVisible()
    await form.getByLabel('The vendor’s dispatch they came with').selectOption(big.shipmentId)
    // With the vendor's serial numbers on the dispatch, inspecting first is the default.
    await expect(form.getByLabel('Inspect before it goes into stock')).toBeChecked()
    const box = form.getByLabel(`Serials of ${big.lines[0].name}`)
    await box.click()
    await page.keyboard.type(`${listed.slice(0, 3).join('\n')}\n`, { delay: 3 })
    await expect(form.getByText('3 serial numbers')).toBeVisible()
    // The rest arrives by paste: 400 in all.
    const first = listed.slice(0, 400).join('\n')
    const t0 = Date.now()
    await box.fill(first)
    await expect(chip(form, /Correct/)).toContainText('400')
    note(`paste of 400 serial numbers to the comparison: ${Date.now() - t0} ms`)
    await expect(form.getByText('400 scanned against the vendor’s list of 1,000')).toBeVisible()
    // The receipt is being kept on this device while it is typed.
    const key = `mf.receive-draft:${big.po.id}`
    await expect.poll(() => page.evaluate((k) => localStorage.getItem(k) !== null, key)).toBe(true)
    await page.reload()
    const again = formOf(page)
    await expect(again.getByLabel(`Serials of ${big.lines[0].name}`)).toHaveValue(first)
    await expect(again.getByText('What you type here is kept on this device until it is received.')).toBeVisible()
    await expect(chip(again, /Correct/)).toContainText('400')
    // 600 are listed and not scanned: nothing is counted missing until the person says this is all.
    await again.getByRole('radio', { name: /More is still to be scanned/ }).check()
    await expect(chip(again, /Still to scan/)).toContainText('600')
    await shot(page, 'desk-first-sitting')
    const got = page.waitForResponse((r) => r.url().endsWith(`/procure/orders/${big.po.id}/receive`) && r.request().method() === 'POST')
    await again.getByRole('button', { name: 'Save this part' }).click()
    const res = await got
    expect(res.status()).toBe(200)
    const body = (await res.json()).data.receipts as { id: string; missing: number; unexpected: number; state: string }[]
    r1 = body[0].id
    expect(body[0]).toMatchObject({ missing: 0, unexpected: 0, state: 'inspecting' })
    expect(await page.evaluate((k) => localStorage.getItem(k), key)).toBeNull()
    // Nothing is missing on the vendor's side either, and the report does not offer the 600 as missing.
    const view = await adminApi.get<{ canReport: boolean; scanning: boolean }>(`/procure/receipts/${r1}/report`)
    expect(view).toMatchObject({ canReport: false, scanning: true })
  })

  test('second sitting: an Excel file of 592 (590 listed, 2 wrong): correct, wrong and missing with counts, filters and pages', async () => {
    const { page } = admin
    await page.goto(`/billing?tab=buying&po=${big.po.id}`)
    const form = formOf(page)
    await form.getByLabel('The vendor’s dispatch they came with').selectOption(big.shipmentId)
    const wrong = [`ZZ${stamp}-1`, `ZZ${stamp}-2`]
    const sheet = xlsxOf('Serial', [...listed.slice(400, 990), ...wrong])
    const t0 = Date.now()
    await form.locator('input[type=file]').first().setInputFiles({ name: 'serials.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: sheet })
    await expect(form.getByText('592 serial numbers')).toBeVisible()
    await expect(chip(form, /Correct/)).toContainText('590')
    note(`Excel import of 592 serial numbers and their comparison: ${Date.now() - t0} ms`)
    await expect(chip(form, /Wrong/)).toContainText('2')
    await expect(chip(form, /Missing/)).toContainText('10')
    await expect(form.getByRole('radio', { name: /This is all that arrived/ })).toBeChecked()
    // Filters: the wrong ones, the missing ones, then the correct ones by the page.
    const rows = form.getByRole('list', { name: 'Serial numbers' }).getByRole('listitem')
    await chip(form, /Wrong/).click()
    await expect(rows).toHaveCount(2)
    await expect(rows.first()).toContainText('Not on the vendor’s list')
    await chip(form, /Missing/).click()
    await expect(rows).toHaveCount(10)
    await expect(form.getByRole('list', { name: 'Serial numbers' })).toContainText(listed[990])
    await chip(form, /Correct/).click()
    await expect(rows).toHaveCount(25)
    await expect(form.getByText('590 records · page 1 of 24')).toBeVisible()
    await form.getByRole('button', { name: 'Next page' }).click()
    await expect(form.getByText('590 records · page 2 of 24')).toBeVisible()
    await form.getByPlaceholder('Find a serial number').fill(listed[700])
    await expect(rows).toHaveCount(1)
    await form.getByPlaceholder('Find a serial number').fill('')
    await chip(form, /Missing/).click()
    await shot(page, 'desk-second-sitting')
    const got = page.waitForResponse((r) => r.url().endsWith(`/procure/orders/${big.po.id}/receive`) && r.request().method() === 'POST')
    await form.getByRole('button', { name: 'Receive for inspection' }).click()
    const res = await got
    expect(res.status()).toBe(200)
    const body = (await res.json()).data.receipts as { id: string; missing: number; unexpected: number }[]
    r2 = body.at(-1)!.id
    expect(body.at(-1)).toMatchObject({ missing: 10, unexpected: 2 })
  })

  test('inspection: three damaged with a reason and a photo, the rest passed in one tick; the first sitting passed', async () => {
    const { page } = admin
    // The first sitting: all 400 pass with one tick.
    await page.goto(`/billing?tab=buying&grn=${r1}`)
    const first = sheetOf(page).getByRole('region', { name: 'Inspect' })
    await first.getByLabel(/^Pass all the other 400 waiting units/).check()
    await first.getByRole('button', { name: 'Record inspection' }).click()
    // 400 serial numbers and the 10 cable that came with them (no serials).
    await expect(page.getByText(/inspected: 410 passed, 0 damaged/)).toBeVisible()

    await page.goto(`/billing?tab=buying&grn=${r2}`)
    const sheet = sheetOf(page)
    await expect(sheet.getByRole('region', { name: 'Report to the vendor' })).toHaveCount(1)
    await expect(sheet.getByRole('region', { name: 'Report to the vendor' })).toContainText('10 did not arrive')
    // The serial numbers of the receipt, a page at a time, by what became of each.
    const units = sheet.getByRole('region', { name: 'Serial numbers of this receipt' })
    await expect(units.getByRole('button', { name: /Waiting/ })).toContainText('592')
    await units.getByRole('button', { name: /Not on the list/ }).click()
    await expect(units.getByRole('listitem')).toHaveCount(2)
    await units.getByRole('button', { name: /Missing/ }).click()
    await expect(units.getByRole('listitem')).toHaveCount(10)
    await units.getByRole('button', { name: /All$/ }).click()
    await expect(units.getByRole('listitem')).toHaveCount(25)
    await units.getByPlaceholder('Find a serial number').fill(listed[450])
    await expect(units.getByRole('listitem')).toHaveCount(1)

    const bad = listed.slice(400, 403)
    const inspect = sheet.getByRole('region', { name: 'Inspect' })
    await inspect.getByLabel('Damaged: scan or paste their serial numbers').fill(bad.join('\n'))
    await inspect.getByLabel('What is wrong', { exact: true }).fill('Cracked dome')
    await inspect.locator('input[type=file][accept="image/*"]').setInputFiles({ name: 'damage.png', mimeType: 'image/png', buffer: PNG })
    await expect(inspect.getByText('damage.png')).toBeVisible()
    await inspect.getByLabel(/^Pass all the other 587 waiting units/).check()
    await inspect.getByRole('button', { name: 'Record inspection' }).click()
    await expect(page.getByText('Inspection recorded')).toBeVisible()
    // What is wrong now: the damaged, the two that are not on the list, the ten that did not come.
    const card = sheet.getByRole('region', { name: 'Report to the vendor' })
    await expect(card).toContainText('3 damaged')
    await expect(card).toContainText('2 serial numbers not on the vendor’s list')
    await expect(card).toContainText('10 did not arrive')
    await shot(page, 'desk-before-report')
  })

  test('"Report to vendor now": one press, one report; the vendor sees it at once without reloading; nothing is claimed twice', async () => {
    const { page } = admin
    const v = vendor.page
    await v.goto('/portal/claims')
    await expect(v.getByText('Goods we ordered from you that did not arrive or arrived damaged.')).toBeVisible()
    await page.goto(`/billing?tab=buying&grn=${r2}`)
    const sheet = sheetOf(page)
    const card = sheet.getByRole('region', { name: 'Report to the vendor' })
    await expect(card).toContainText('Something is wrong with this delivery')
    await expect(card.getByLabel(/Send the 2 serial numbers that are not on the vendor’s list back too/)).toBeChecked()
    await card.getByLabel('Note to the vendor (optional)').fill('Pallet 2 was wet')
    admin.allow.add(409)
    const reported = page.waitForResponse((r) => r.url().endsWith(`/procure/receipts/${r2}/report`) && r.request().method() === 'POST')
    await card.getByRole('button', { name: 'Report to vendor now' }).dblclick()
    const res = await reported
    expect(res.status()).toBe(201)
    const made = (await res.json()).data as { claims: { id: string; number: string; kind: string; units: number }[]; told: number; damaged: number; wrong: number; missing: number }
    // damaged counts every unit sent back: the 3 damaged and the 2 that were not on the vendor's list.
    expect(made).toMatchObject({ damaged: 5, wrong: 2, missing: 10 })
    expect(made.told).toBeGreaterThanOrEqual(1)
    expect(made.claims.map((c) => c.kind).sort()).toEqual(['damage', 'shortage'])
    damageClaim = made.claims.find((c) => c.kind === 'damage')!
    shortClaim = made.claims.find((c) => c.kind === 'shortage')!
    const done = sheet.getByRole('status').filter({ hasText: 'Reported to the vendor' })
    await expect(done).toContainText(damageClaim.number)
    await expect(done).toContainText(shortClaim.number)
    await expect(done).toContainText('No email was sent')
    await shot(page, 'desk-after-report')
    // Pressed again, from the API (a second person at the same moment): one claim of each kind, no more.
    expect(await adminApi.status(`/procure/receipts/${r2}/report`)).toBe(409)
    const all = await adminApi.get<{ items: { number: string; receiptNumber: string }[] }>('/procure/claims')
    expect(all.items.filter((c) => [damageClaim.number, shortClaim.number].includes(c.number))).toHaveLength(2)
    // The vendor's Claims page, which was open and was not reloaded, shows both.
    await expect(v.getByRole('link', { name: damageClaim.number })).toBeVisible({ timeout: 20_000 })
    await expect(v.getByRole('link', { name: shortClaim.number })).toBeVisible()
    await shot(v, 'vendor-claims-live')
  })

  test('the vendor sees the details: serial numbers, reasons, photos, both claims together; it agrees, and the company sees it', async () => {
    const v = vendor.page
    await v.getByRole('link', { name: damageClaim.number }).click()
    await expect(v.getByRole('heading', { name: damageClaim.number })).toBeVisible()
    await expect(v.getByText('Arrived damaged', { exact: true })).toBeVisible()
    await expect(v.locator('p', { hasText: 'Reported with it:' })).toContainText(shortClaim.number)
    const damaged = v.locator('table')
    await expect(damaged).toContainText(listed[400])
    await expect(damaged).toContainText('Cracked dome')
    await expect(damaged).toContainText('Serial number is not on your dispatch list')
    await expect(damaged).toContainText(`ZZ${stamp}-1`)
    await expect(v.locator('img[loading=lazy]').first()).toBeVisible()
    await expect(v.getByText(/We are sending the damaged goods back to you/)).toBeVisible()
    // No staff name, no customer: the vendor is told that the company did it.
    const list = await vendorApi.get<{ items: { id: string }[] }>('/portal/vendor/claims')
    expect(list.items.map((c) => c.id)).toEqual(expect.arrayContaining([damageClaim.id, shortClaim.id]))
    const view = await vendorApi.get<{ createdByName: string; history: { by: string; byName: string }[] }>(`/portal/vendor/claims/${damageClaim.id}`)
    expect(view.createdByName).toBe('')
    expect(view.history.filter((h) => h.by !== 'vendor').every((h) => h.byName === '')).toBe(true)
    await shot(v, 'vendor-claim-damage')
    await v.getByRole('button', { name: 'We agree' }).click()
    await expect(v.getByText('Sent: you agree with this claim')).toBeVisible()
    await v.getByRole('link', { name: shortClaim.number }).click()
    await expect(v.getByRole('heading', { name: shortClaim.number })).toBeVisible()
    await expect(v.getByText('Did not arrive').first()).toBeVisible()
    await expect(v.locator('table')).toContainText(listed[990])
    await expect(v.locator('table')).toContainText(listed[999])

    // The company's side: the vendor agrees, and the courier of the damaged goods can still be added, once.
    const { page } = admin
    await page.goto(`/billing?tab=buying&claim=${damageClaim.id}`)
    const dlg = page.getByRole('dialog', { name: new RegExp(`^${damageClaim.number}`) })
    await expect(dlg).toContainText('agrees')
    await expect(dlg).toContainText('Reported together with')
    await expect(dlg).toContainText('Recorded as sent back')
    await dlg.getByRole('button', { name: 'Add the courier' }).click()
    await dlg.getByLabel('How it was sent').fill('Blue Dart')
    await dlg.getByLabel('Tracking no. (optional)').fill(`BD${stamp}`)
    await dlg.getByRole('button', { name: 'Record the courier' }).click()
    await expect(page.getByText('Courier recorded')).toBeVisible()
    await expect(dlg).toContainText(`by Blue Dart, tracking BD${stamp}`)
    await expect(dlg.getByRole('button', { name: 'Add the courier' })).toHaveCount(0)
    await v.goto(`/portal/claims/${damageClaim.id}`)
    await expect(v.getByText(new RegExp(`by Blue Dart, tracking BD${stamp}`))).toBeVisible()
  })

  test('stock counts only what passed; returned units leave stock; a second press finds nothing left', async () => {
    const lens = big.lines[0].productId
    const cable = big.lines[1].productId
    const stock = async (id: string) => (await adminApi.get<{ product: { stock: number } }>(`/billing/products/${id}/detail`)).product.stock
    // 400 of the first sitting and 587 of the second passed; the 3 damaged and the 2 wrong went back; the 10 never came.
    expect(await stock(lens)).toBe(987)
    expect(await stock(cable)).toBe(10)
    const back = await adminApi.get<{ total: number; items: { status: string }[] }>(`/procure/receipts/${r2}/units?filter=damaged&limit=50`)
    expect(back.total).toBe(5)
    expect(back.items.every((u) => u.status === 'vendor_returned')).toBe(true)
    expect(await adminApi.status(`/procure/receipts/${r2}/report`)).toBe(409)
  })

  test('5,000 serial numbers: comparing, receiving, inspecting and reporting stay quick and the page never freezes', async () => {
    test.setTimeout(480_000)
    const B = `B${stamp}-`
    const sizes = [1667, 1667, 1666]
    const lists = sizes.map((n, i) => serials(`${B}${i}-`, n))
    const made = await order(sizes.map((n, i) => ({ name: `E2E Bulk ${i} ${stamp}`, qty: n, serials: lists[i] })))
    const { page } = admin
    await page.goto(`/billing?tab=buying&po=${made.po.id}`)
    const form = formOf(page)
    await form.getByLabel('The vendor’s dispatch they came with').selectOption(made.shipmentId)
    await page.evaluate(() => {
      const w = window as unknown as { __long: number[] }
      w.__long = []
      new PerformanceObserver((l) => l.getEntries().forEach((e) => w.__long.push(Math.round(e.duration)))).observe({ entryTypes: ['longtask'] })
    })
    // Everything arrives except the last 5 of each line (15 missing).
    const t0 = Date.now()
    // One line by pasting, one from a CSV file and one from an Excel file.
    const got0 = lists.map((l) => l.slice(0, -5))
    // A real paste (Ctrl+V of what is on the clipboard), as a person does: Playwright's fill() types the whole text into the box through
    // the browser's editing commands, which takes seconds for thousands of lines whatever the page does, so it is not what is measured.
    const box0 = form.getByLabel(`Serials of ${made.lines[0].name}`)
    await page.evaluate((t) => navigator.clipboard.writeText(t), got0[0].join('\n'))
    const tPaste = Date.now()
    await box0.focus()
    await page.keyboard.press('Control+V')
    await expect(form.getByText(`${got0[0].length} serial numbers`)).toBeVisible()
    note(`paste of ${got0[0].length} serial numbers into one box, until the count shows: ${Date.now() - tPaste} ms`)
    const tCsv = Date.now()
    await form.locator('input[type=file]').nth(1).setInputFiles({ name: 'serials.csv', mimeType: 'text/csv', buffer: Buffer.from(`Serial\n${got0[1].join('\n')}\n`) })
    // The CSV fills the second box: its counter reads the same as the first box's.
    await expect(form.getByText(`${got0[1].length} serial numbers`)).toHaveCount(got0[1].length === got0[0].length ? 2 : 1)
    note(`CSV import of ${got0[1].length} serial numbers: ${Date.now() - tCsv} ms`)
    const tXls = Date.now()
    await form.locator('input[type=file]').nth(2).setInputFiles({ name: 'serials.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: xlsxOf('Serial', got0[2]) })
    await expect(form.getByText(`${got0[2].length} serial numbers`)).toBeVisible()
    note(`Excel import of ${got0[2].length} serial numbers: ${Date.now() - tXls} ms`)
    await expect(chip(form, /Correct/)).toContainText('4,985')
    await expect(chip(form, /Missing/)).toContainText('15')
    const typed = Date.now() - t0
    note(`paste, CSV file and Excel file of 4,985 serial numbers in all, up to the comparison: ${typed} ms`)
    await shot(page, 'desk-5000-compare')
    const long = await page.evaluate(() => Math.max(0, ...(window as unknown as { __long: number[] }).__long))
    note(`longest blocked moment of the page while pasting 4,985 serial numbers: ${long} ms`)
    const t1 = Date.now()
    const got = page.waitForResponse((r) => r.url().endsWith(`/procure/orders/${made.po.id}/receive`) && r.request().method() === 'POST', { timeout: 60_000 })
    await form.getByRole('button', { name: 'Receive for inspection' }).click()
    const res = await got
    expect(res.status()).toBe(200)
    note(`receiving 4,985 serial numbers (click to reply): ${Date.now() - t1} ms`)
    const grn = ((await res.json()).data.receipts as { id: string }[]).at(-1)!.id
    const t2 = Date.now()
    await page.goto(`/billing?tab=buying&grn=${grn}`)
    const units = sheetOf(page).getByRole('region', { name: 'Serial numbers of this receipt' })
    await expect(units.getByRole('button', { name: /All$/ })).toContainText('4,985')
    await expect(units.getByRole('listitem')).toHaveCount(25)
    note(`opening a receipt of 4,985 serial numbers to its first page: ${Date.now() - t2} ms`)
    const t3 = Date.now()
    const inspected = page.waitForResponse((r) => r.url().endsWith(`/procure/receipts/${grn}/inspect`) && r.request().method() === 'POST', { timeout: 60_000 })
    const inspect = sheetOf(page).getByRole('region', { name: 'Inspect' })
    await inspect.getByLabel(/^Pass all the other 4,985 waiting units/).check()
    await inspect.getByRole('button', { name: 'Record inspection' }).click()
    expect((await inspected).status()).toBe(200)
    note(`passing 4,985 units with one tick: ${Date.now() - t3} ms`)
    const card = sheetOf(page).getByRole('region', { name: 'Report to the vendor' })
    await expect(card).toContainText('15 did not arrive')
    const t4 = Date.now()
    const reported = page.waitForResponse((r) => r.url().endsWith(`/procure/receipts/${grn}/report`) && r.request().method() === 'POST', { timeout: 60_000 })
    await card.getByRole('button', { name: 'Report to vendor now' }).click()
    expect((await reported).status()).toBe(201)
    note(`reporting 15 missing on a receipt of 4,985: ${Date.now() - t4} ms`)
    await expect(sheetOf(page).getByRole('status').filter({ hasText: 'Reported to the vendor' })).toContainText('did not arrive')
    expect(long, 'the page was never blocked for more than a few seconds').toBeLessThan(4000)
    expect(typed).toBeLessThan(45_000)
  })

  test('a phone (390 px): the receiving form, the camera, the comparison, the inspection and the report all fit', async ({ browser }) => {
    test.setTimeout(300_000)
    const C = `C${stamp}-`
    const list = serials(C, 40)
    const made = await order([{ name: `E2E Phone ${stamp}`, qty: 40, serials: list }])
    const phone = await person(browser, 'admin@demo.local', true)
    try {
      const { page } = phone
      const noSideways = async (what: string) => {
        const out = await page.evaluate(() => {
          const worst = (e: Element | null) => (e ? (e as HTMLElement).scrollWidth - (e as HTMLElement).clientWidth : 0)
          // A wide table inside a box that scrolls sideways by itself (a finger swipe) is fine; anything else past the edge is not. The sheet's own body does not count as such a box.
          const scrolls = (e: Element) => { for (let p = e.parentElement; p && p.parentElement?.getAttribute('role') !== 'dialog'; p = p.parentElement) { if (/auto|scroll|hidden|clip/.test(getComputedStyle(p).overflowX) && p.getBoundingClientRect().right <= window.innerWidth + 1) return true } return false }
          const beyond = [...document.querySelectorAll('[role=dialog] *')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.right > window.innerWidth + 1 && !scrolls(e) }).slice(0, 5).map((e) => `${e.tagName.toLowerCase()}.${String(e.className).slice(0, 50)}`)
          return { over: Math.max(worst(document.documentElement), worst(document.body), worst(document.querySelector('[role=dialog]')), worst(document.querySelector('[role=dialog] > div:nth-child(2)'))), beyond }
        })
        expect(out.over, `${what}: no sideways scroll`).toBeLessThanOrEqual(0)
        expect(out.beyond, `${what}: everything inside the screen`).toEqual([])
      }
      await page.goto(`/billing?tab=buying&po=${made.po.id}`)
      const form = formOf(page)
      await expect(form).toBeVisible()
      await form.getByLabel('The vendor’s dispatch they came with').selectOption(made.shipmentId)
      const box = form.getByLabel(`Serials of ${made.lines[0].name}`)
      // The camera reads two serial numbers; the rest of 35 is pasted, with one that is wrong; 4 more never come.
      await page.evaluate((codes) => { (window as unknown as { __codes: string[] }).__codes.push(...codes) }, list.slice(0, 2))
      await form.getByRole('button', { name: 'Camera' }).click()
      await expect(form.getByLabel('Camera')).toBeVisible()
      await expect(box).toHaveValue(new RegExp(`${list[0]}\\n${list[1]}`), { timeout: 15_000 })
      await form.getByRole('button', { name: 'Stop' }).click()
      await box.fill([...list.slice(0, 36), `ZZ${stamp}-9`].join('\n'))
      await expect(chip(form, /Correct/)).toContainText('36')
      await expect(chip(form, /Wrong/)).toContainText('1')
      await expect(chip(form, /Missing/)).toContainText('4')
      await form.scrollIntoViewIfNeeded()
      await shot(page, 'phone-receive')
      await noSideways('receiving form')
      const got = page.waitForResponse((r) => r.url().endsWith(`/procure/orders/${made.po.id}/receive`) && r.request().method() === 'POST')
      await form.getByRole('button', { name: 'Receive for inspection' }).click()
      const grn = ((await (await got).json()).data.receipts as { id: string }[]).at(-1)!.id
      await page.goto(`/billing?tab=buying&grn=${grn}`)
      const sheet = sheetOf(page)
      const card = sheet.getByRole('region', { name: 'Report to the vendor' })
      await expect(card).toContainText('4 did not arrive')
      await card.scrollIntoViewIfNeeded()
      await shot(page, 'phone-report-card')
      await noSideways('the report card')
      const inspect = sheet.getByRole('region', { name: 'Inspect' })
      await inspect.getByLabel('Damaged: scan or paste their serial numbers').fill(list[5])
      await inspect.getByLabel('What is wrong', { exact: true }).fill('Wet carton')
      await inspect.scrollIntoViewIfNeeded()
      await shot(page, 'phone-inspect')
      await noSideways('the inspection')
      await inspect.getByLabel(/^Pass all the other 35 waiting units/).check()
      await inspect.getByRole('button', { name: 'Record inspection' }).click()
      await expect(page.getByText('Inspection recorded')).toBeVisible()
      const press = card.getByRole('button', { name: 'Report to vendor now' })
      await press.scrollIntoViewIfNeeded()
      await expect(press).toBeVisible()
      const box2 = await press.boundingBox()
      expect(box2!.width, 'the button is a full-width target on a phone').toBeGreaterThan(200)
      expect(box2!.height).toBeGreaterThanOrEqual(36)
      await press.click()
      const done = sheet.getByRole('status').filter({ hasText: 'Reported to the vendor' })
      await expect(done).toContainText('damaged or wrong')
      await shot(page, 'phone-reported')
      await noSideways('after the report')
      expect(phone.problems, phone.problems.join('\n')).toEqual([])
    } finally {
      await phone.ctx.close()
    }
  })

  test('nothing went wrong on the pages: no console errors, no failed calls', () => {
    expect(admin.problems, admin.problems.join('\n')).toEqual([])
    expect(vendor.problems, vendor.problems.join('\n')).toEqual([])
  })
})
