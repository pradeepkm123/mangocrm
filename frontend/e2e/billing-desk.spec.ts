import { deflateRawSync } from 'node:zlib'
import type { Page } from '@playwright/test'
import { test, expect, signIn } from './fixtures'

const path = (href: string) => new URL(href).pathname
const isPost = (p: string) => (r: { url(): string; request(): { method(): string } }) => path(r.url()) === p && r.request().method() === 'POST'

async function authOf(page: Page, go: () => Promise<unknown>) {
  const authed = page.waitForRequest((r) => r.url().includes('/api/v1/') && !!r.headers().authorization)
  await go()
  return (await authed).headers().authorization
}

// ---- a real .xlsx (zip of XML parts), built here so the browser's reader is tested end to end ----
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
/** First row: headings. Text cells go to shared strings, except the last column (inline strings). */
function xlsx(rows: (string | number)[][]) {
  const shared: string[] = []
  const col = (i: number) => String.fromCharCode(65 + i)
  const sheetRows = rows
    .map((r, ri) => {
      const cells = r.map((v, ci) => {
        const ref = `${col(ci)}${ri + 1}`
        if (typeof v === 'number') return `<c r="${ref}"><v>${v}</v></c>`
        if (ci === r.length - 1) return `<c r="${ref}" t="inlineStr"><is><t>${xmlEsc(v)}</t></is></c>`
        shared.push(v)
        return `<c r="${ref}" t="s"><v>${shared.length - 1}</v></c>`
      })
      return `<row r="${ri + 1}">${cells.join('')}</row>`
    })
    .join('')
  const ns = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"'
  return zip({
    '[Content_Types].xml': '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
    'xl/workbook.xml': `<?xml version="1.0"?><workbook ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Items" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/sharedStrings.xml': `<?xml version="1.0"?><sst ${ns}>${shared.map((s) => `<si><t>${xmlEsc(s)}</t></si>`).join('')}</sst>`,
    'xl/worksheets/sheet1.xml': `<?xml version="1.0"?><worksheet ${ns}><sheetData>${sheetRows}</sheetData></worksheet>`,
  })
}

test('Create new: a customer with a ship-to address and credit terms, then their window and a new invoice for them', async ({ page, problems }) => {
  void problems
  await signIn(page, 'admin@demo.local')
  const authorization = await authOf(page, () => page.goto('/billing'))
  await page.getByRole('main').getByRole('button', { name: 'New', exact: true }).click()
  const chooser = page.getByRole('dialog', { name: 'Create new' })
  for (const t of ['Invoice', 'Quotation', 'Proforma invoice', 'Delivery challan', 'Credit note', 'Purchase', 'Expense', 'Product or service', 'Customer', 'Vendor', 'Import from Excel']) {
    await expect(chooser.getByRole('button', { name: new RegExp(`^${t}`) })).toBeVisible()
  }
  await chooser.getByRole('button', { name: /^Customer/ }).click()
  await expect(page).toHaveURL(/tab=customers$/)
  const form = page.getByRole('dialog', { name: 'New customer' })
  const n = Date.now() % 1e8
  const name = `E2E Godown Buyer ${n}`
  await form.getByLabel('Name', { exact: true }).fill(name)
  await form.getByLabel('Phone', { exact: true }).fill(`97${String(n).padStart(8, '0')}`)
  await form.getByLabel('Address', { exact: true }).fill('5 Office Street, Chennai')
  await form.getByText('Shipping address is the same as the billing address').click()
  await form.getByLabel('Shipping address', { exact: true }).fill('Godown 9, Ambattur Industrial Estate')
  await form.getByLabel('Credit period (days)').fill('21')
  const created = page.waitForResponse(isPost('/api/v1/customers'))
  const terms = page.waitForResponse((r) => /\/api\/v1\/billing\/customers\/[a-f0-9]{24}\/profile$/.test(path(r.url())) && r.request().method() === 'PUT')
  await form.getByRole('button', { name: 'Add customer' }).click()
  const res = await created
  expect(res.status()).toBe(201)
  const cust = (await res.json()).data as { id: string; shippingAddress: string }
  expect(cust.shippingAddress).toBe('Godown 9, Ambattur Industrial Estate')
  expect((await terms).status()).toBe(200)
  try {
    await page.getByPlaceholder('Search name, phone, GSTIN…').fill(name)
    await page.getByRole('row', { name: new RegExp(name) }).click()
    const win = page.getByRole('dialog', { name })
    await expect(win.getByText('To collect')).toBeVisible()
    await expect(win.getByText('21 days credit')).toBeVisible()
    await expect(win.getByText('No documents yet')).toBeVisible()
    await expect(win.getByRole('link', { name: 'Ledger' })).toHaveAttribute('href', `/billing/ledger/customer/${cust.id}`)
    await win.getByRole('button', { name: 'Invoice' }).click()
    await expect(page).toHaveURL(new RegExp(`/billing/new\\?type=invoice&customer=${cust.id}$`))
    await expect(page.getByText(name).first()).toBeVisible()
  } finally {
    expect((await page.request.delete(`/api/v1/customers/${cust.id}`, { headers: { authorization } })).ok()).toBe(true)
  }
})

test('imports products from an Excel workbook after matching the price column by hand', async ({ page, problems }) => {
  void problems
  await signIn(page, 'admin@demo.local')
  const authorization = await authOf(page, () => page.goto('/billing'))
  const tag = `X${Date.now() % 1e7}`
  await page.getByRole('main').getByRole('button', { name: 'New', exact: true }).click()
  await page.getByRole('dialog', { name: 'Create new' }).getByRole('button', { name: /^Import from Excel/ }).click()
  const dlg = page.getByRole('dialog', { name: 'Import from Excel or CSV' })
  await expect(dlg.getByRole('radio', { name: 'Products' })).toHaveAttribute('aria-checked', 'true')
  const preview = page.waitForResponse((r) => path(r.url()) === '/api/v1/billing/import/products/preview' && r.ok())
  await dlg.getByLabel('Excel or CSV file').setInputFiles({
    name: 'price-list.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: xlsx([
      ['Item Name', 'Code', 'MRP', 'Tax %', 'Shelf'],
      [`Patch cord 1m ${tag}`, `${tag}-PC1`, 120, 18, 'A1'],
      [`Patch cord 3m ${tag}`, `${tag}-PC3`, 210.5, 18, 'A2'],
    ]),
  })
  await preview
  await expect(dlg.getByText('price-list.xlsx')).toBeVisible()
  await expect(dlg.getByText('Match the columns')).toBeVisible()
  await expect(dlg.getByText('Not imported: MRP, Shelf')).toBeVisible()
  await expect(dlg.getByRole('button', { name: /^Import 0 products/ })).toBeDisabled()
  const again = page.waitForResponse((r) => path(r.url()) === '/api/v1/billing/import/products/preview' && r.ok())
  await dlg.getByLabel('Column for Selling price').selectOption({ label: 'MRP' })
  await again
  await expect(dlg.getByText('2 new')).toBeVisible()
  const commit = page.waitForResponse((r) => path(r.url()) === '/api/v1/billing/import/products/commit')
  await dlg.getByRole('button', { name: 'Import 2 products' }).click()
  expect((await (await commit).json()).data).toMatchObject({ created: 2, updated: 0, invalid: 0 })
  await expect(dlg.getByText('Import finished')).toBeVisible()
  const made = (await (await page.request.get(`/api/v1/products?q=${tag}`, { headers: { authorization } })).json()).data as { id: string; price: number; sku: string }[]
  expect(made.map((p) => p.price).sort()).toEqual([12000, 21050])
  for (const p of made) await page.request.delete(`/api/v1/products/${p.id}`, { headers: { authorization } })
})

test('an expense entered with GST included and paid by a staff member', async ({ page, problems }) => {
  void problems
  await signIn(page, 'admin@demo.local')
  const authorization = await authOf(page, () => page.goto('/billing?tab=expenses&add=1'))
  const form = page.getByRole('dialog', { name: 'New expense' })
  await expect(form).toBeVisible()
  await expect(page).toHaveURL(/tab=expenses$/)
  await form.getByLabel('Paid to').fill('E2E Stationers')
  await form.getByLabel('Paid by').selectOption({ label: 'Ramesh Driver' })
  await form.getByLabel('Amount before GST (₹)').fill('1180')
  await form.getByLabel('GST on this bill').selectOption('18')
  await form.getByText('The amount includes GST').click()
  await expect(form.getByLabel('Amount paid, GST included (₹)')).toHaveValue('1180')
  await expect(form.getByText('Before GST ₹1,000.00 · input GST ₹180.00 · total ₹1,180.00')).toBeVisible()
  const saved = page.waitForResponse(isPost('/api/v1/billing/expenses'))
  await form.getByRole('button', { name: 'Save ₹1,180.00' }).click()
  const e = (await (await saved).json()).data as { id: string; amount: number; total: number; gstIncluded: boolean }
  expect(e).toMatchObject({ amount: 100000, total: 118000, gstIncluded: true })
  expect((await page.request.delete(`/api/v1/billing/expenses/${e.id}`, { headers: { authorization } })).ok()).toBe(true)
})

test('reports period chips, overview quick actions, WhatsApp reminders and the product window from stock alerts', async ({ page, problems }) => {
  void problems
  await signIn(page, 'admin@demo.local')
  await page.goto('/billing?tab=reports')
  const lastMonth = page.getByRole('group', { name: 'Quick periods' }).getByRole('button', { name: 'Last month' })
  const report = page.waitForResponse((r) => path(r.url()).startsWith('/api/v1/billing/reports/') && r.ok())
  await lastMonth.click()
  await report
  await expect(lastMonth).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByLabel('Period', { exact: true })).toHaveValue('last_month')

  await page.goto('/billing')
  await expect(page.getByText('Quotations won')).toBeVisible()
  await expect(page.getByRole('link', { name: 'New quotation' })).toHaveAttribute('href', '/billing/new?type=quotation')
  const remind = page.getByRole('link', { name: /^Remind .* on WhatsApp$/ }).first()
  await expect(remind).toHaveAttribute('href', /^https:\/\/wa\.me\/91\d{10}\?text=/)
  const alerts = page.locator('section', { has: page.getByRole('heading', { name: 'Stock alerts' }) })
  const item = alerts.getByRole('listitem').first().getByRole('button')
  const name = (await item.textContent())!.trim()
  await item.click()
  await expect(page.getByRole('dialog', { name: new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) })).toBeVisible()
})

test('line tools put one GST rate and one discount on every line', async ({ page, problems }) => {
  void problems
  await signIn(page, 'admin@demo.local')
  await page.goto('/billing/new?type=quotation')
  for (const [i, nm] of ['Cable laying', 'Rack fixing'].entries()) {
    await page.getByRole('button', { name: 'Type a line' }).click()
    await page.getByLabel(`Item ${i + 1}`, { exact: true }).fill(nm)
    await page.getByLabel(`Rate of item ${i + 1}`, { exact: true }).fill('500')
  }
  await expect(page.getByText('2 items · qty 2')).toBeVisible()
  await page.getByLabel('GST rate for every line').selectOption('5')
  await page.getByRole('button', { name: 'GST to all' }).click()
  await expect(page.getByLabel('GST rate of item 1')).toHaveValue('5')
  await expect(page.getByLabel('GST rate of item 2')).toHaveValue('5')
  await page.getByLabel('Discount % for every line').fill('10')
  await page.getByRole('button', { name: 'Discount to all' }).click()
  await expect(page.getByLabel('Discount % of item 1')).toHaveValue('10')
  await expect(page.getByLabel('Discount % of item 2')).toHaveValue('10')
})
