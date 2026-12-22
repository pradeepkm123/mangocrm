import { crc32, deflateRawSync } from 'node:zlib'
import type { Locator, Page } from '@playwright/test'
import { test, expect, signIn } from './fixtures'

/**
 * Price List: the Super Admin puts up the company price list (a PDF, Excel workbook, CSV, Word file,
 * picture or text file); everyone else only views it. The demo company starts with a price list PDF
 * made from its products (backend/src/modules/pricelist/seed.js).
 */

/** A one-page PDF with a line of text, built by hand with correct offsets, for the upload steps. */
function makePdf(text: string) {
  const content = `BT /F1 28 Tf 72 760 Td (${text}) Tj ET`
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  let out = '%PDF-1.4\n'
  const offsets: number[] = []
  objs.forEach((o, i) => {
    offsets.push(out.length)
    out += `${i + 1} 0 obj\n${o}\nendobj\n`
  })
  const xref = out.length
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(out, 'latin1')
}

/** A zip file (deflated entries), as .xlsx and .docx files are. */
function makeZip(files: Record<string, string>) {
  const locals: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text, 'utf8')
    const data = deflateRawSync(raw)
    const fname = Buffer.from(name, 'utf8')
    const head = Buffer.alloc(30)
    head.writeUInt32LE(0x04034b50, 0)
    head.writeUInt16LE(20, 4)
    head.writeUInt16LE(8, 8)
    head.writeUInt32LE(crc32(raw), 14)
    head.writeUInt32LE(data.length, 18)
    head.writeUInt32LE(raw.length, 22)
    head.writeUInt16LE(fname.length, 26)
    const dir = Buffer.alloc(46)
    dir.writeUInt32LE(0x02014b50, 0)
    dir.writeUInt16LE(20, 4)
    dir.writeUInt16LE(20, 6)
    dir.writeUInt16LE(8, 10)
    dir.writeUInt32LE(crc32(raw), 16)
    dir.writeUInt32LE(data.length, 20)
    dir.writeUInt32LE(raw.length, 24)
    dir.writeUInt16LE(fname.length, 28)
    dir.writeUInt32LE(offset, 42)
    locals.push(head, fname, data)
    central.push(dir, fname)
    offset += head.length + fname.length + data.length
  }
  const size = central.reduce((n, b) => n + b.length, 0)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(Object.keys(files).length, 8)
  end.writeUInt16LE(Object.keys(files).length, 10)
  end.writeUInt32LE(size, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, ...central, end])
}

const S = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet'

/**
 * An Excel workbook with two sheets and a hidden one, rupee amounts (custom format), a percent and a
 * date, as Excel saves them: numbers are stored plain and the cell's style says how to show them.
 */
function makeXlsx() {
  const sheet = (rows: string) => `<?xml version="1.0" encoding="UTF-8"?><worksheet ${S}><sheetData>${rows}</sheetData></worksheet>`
  return makeZip({
    '[Content_Types].xml': '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
    'xl/workbook.xml': `<?xml version="1.0"?><workbook ${S}><sheets><sheet name="Laptops" sheetId="1" r:id="rId1"/><sheet name="Notes" sheetId="3" state="hidden" r:id="rId3"/><sheet name="Printers" sheetId="2" r:id="rId2"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${REL}" Target="worksheets/sheet2.xml"/><Relationship Id="rId3" Type="${REL}" Target="worksheets/sheet3.xml"/></Relationships>`,
    'xl/styles.xml': `<?xml version="1.0"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="&quot;Rs. &quot;#,##0.00"/></numFmts><cellXfs count="4"><xf numFmtId="0"/><xf numFmtId="164" applyNumberFormat="1"/><xf numFmtId="9" applyNumberFormat="1"/><xf numFmtId="14" applyNumberFormat="1"/></cellXfs></styleSheet>`,
    'xl/sharedStrings.xml': `<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>Item</t></si><si><t>Price</t></si><si><t>GST</t></si><si><t>From</t></si><si><t>Office laptop 14"</t></si><si><r><t>Gaming </t></r><r><rPr><b/></rPr><t>laptop</t></r></si><si><t>Laser toner</t></si></sst>`,
    'xl/worksheets/sheet1.xml': sheet(
      '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c><c r="D1" t="s"><v>3</v></c></row>' +
        '<row r="2"><c r="A2" t="s"><v>4</v></c><c r="B2" s="1"><v>45999.5</v></c><c r="C2" s="2"><v>0.18</v></c><c r="D2" s="3"><v>46023</v></c></row>' +
        '<row r="4"><c r="A4" t="s"><v>5</v></c><c r="B4" s="1"><v>125000</v></c><c r="C4" s="2"><v>0.28</v></c></row>',
    ),
    'xl/worksheets/sheet2.xml': sheet('<row r="1"><c r="A1" t="s"><v>6</v></c><c r="B1" t="inlineStr"><is><t>Black, 1 pack</t></is></c><c r="C1"><v>1450</v></c></row>'),
    'xl/worksheets/sheet3.xml': sheet('<row r="1"><c r="A1" t="inlineStr"><is><t>Secret cost price</t></is></c></row>'),
  })
}

/** A Word file with a title, a paragraph with a bold word, and a table. */
function makeDocx() {
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
  const cell = (t: string) => `<w:tc><w:p><w:r><w:t>${t}</w:t></w:r></w:p></w:tc>`
  return makeZip({
    '[Content_Types].xml': '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
    'word/document.xml':
      `<?xml version="1.0"?><w:document ${W}><w:body>` +
      '<w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t>Service rates</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t xml:space="preserve">Prices are </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>before GST</w:t></w:r><w:r><w:t>.</w:t></w:r></w:p>' +
      `<w:tbl><w:tr>${cell('Service')}${cell('Rate')}</w:tr><w:tr>${cell('Printer repair visit')}${cell('650')}</w:tr></w:tbl>` +
      '</w:body></w:document>',
  })
}

/** How many pixels of a drawn page are not white: more than a few hundred means the page was drawn. */
const inked = (canvas: Locator) =>
  canvas.evaluate((c: HTMLCanvasElement) => {
    const { data } = c.getContext('2d')!.getImageData(0, 0, c.width, c.height)
    let n = 0
    for (let i = 0; i < data.length; i += 4) if (data[i + 3] > 0 && (data[i] < 200 || data[i + 1] < 200 || data[i + 2] < 200)) n++
    return n
  })

const firstPage = (page: Page) => page.getByRole('img', { name: /^Page 1 of \d+$/ })

test('the Super Admin puts up the price list as a PDF, Excel, CSV, Word, picture or text file, and removes it', async ({ page, problems }) => {
  test.setTimeout(120_000)
  await signIn(page, 'admin@demo.local')
  const demoPdf = page.waitForResponse((r) => r.url().endsWith('/api/v1/price-list/file') && r.ok())
  await page.getByRole('link', { name: 'Price List' }).first().click()
  await expect(page).toHaveURL(/\/price-list$/)
  await expect(page.getByRole('heading', { name: 'Price List' })).toBeVisible()
  const bytes = await (await demoPdf).body()
  await expect(page.getByText('Price list.pdf')).toBeVisible()
  await expect(page.getByText(/Updated .* by /)).toBeVisible()
  await expect(page.getByText('View only')).toHaveCount(0)
  await expect(firstPage(page)).toBeVisible()
  await expect.poll(() => inked(firstPage(page)), { timeout: 15_000 }).toBeGreaterThan(500)

  // Zoom.
  await page.getByRole('button', { name: 'Zoom in' }).click()
  await expect(page.getByText('125%')).toBeVisible()
  await page.getByRole('button', { name: 'Fit width' }).click()
  await expect(page.getByText('100%')).toBeVisible()

  const picker = page.getByLabel('Choose the price list file')
  const replaced = page.getByText('Price list replaced. Everyone sees the new one now.')
  const put = async (name: string, mimeType: string, buffer: Buffer) => {
    await picker.setInputFiles({ name, mimeType, buffer })
    await expect(replaced.last()).toBeVisible()
    await expect(page.getByText(name, { exact: true })).toBeVisible()
  }

  // Files the page cannot show are refused with what to do instead; the server checks the contents too.
  await picker.setInputFiles({ name: 'old prices.xls', mimeType: 'application/vnd.ms-excel', buffer: Buffer.from('not a workbook') })
  await expect(page.getByText('Save the sheet as an Excel Workbook (.xlsx) and upload that')).toBeVisible()
  await picker.setInputFiles({ name: 'prices.xlsx', mimeType: 'application/octet-stream', buffer: Buffer.from('just some text, renamed') })
  await expect(page.getByText(/This file is not a real Excel file/)).toBeVisible()
  await expect(page.getByText('Price list.pdf')).toBeVisible()
  // The browser logs the server's refusal; that one is expected.
  const refused = problems.findIndex((p) => p.includes('status of 400'))
  expect(refused).toBeGreaterThanOrEqual(0)
  problems.splice(refused, 1)

  // Excel: every visible sheet, amounts, percents and dates as the workbook shows them, and a search box.
  await put('Laptop prices.xlsx', 'application/octet-stream', makeXlsx())
  const sheets = page.getByRole('radiogroup', { name: 'Sheets' })
  await expect(sheets.getByRole('radio')).toHaveText(['Laptops', 'Printers'])
  await expect(page.getByRole('cell', { name: 'Office laptop 14"' })).toBeVisible()
  await expect(page.getByRole('cell', { name: 'Rs. 45,999.50' })).toBeVisible()
  await expect(page.getByRole('cell', { name: 'Rs. 1,25,000.00' })).toBeVisible()
  await expect(page.getByRole('cell', { name: '18%' })).toBeVisible()
  await expect(page.getByRole('cell', { name: '1 Jan 2026' })).toBeVisible()
  await expect(page.getByRole('cell', { name: 'Gaming laptop' })).toBeVisible()
  await expect(page.getByRole('rowheader', { name: '4' })).toBeVisible()
  await expect(page.getByText('3 rows', { exact: true })).toBeVisible()
  await page.getByLabel('Find in the price list…').fill('gaming')
  await expect(page.getByText('1 row of 3 rows match')).toBeVisible()
  await expect(page.getByRole('cell', { name: 'Office laptop 14"' })).toHaveCount(0)
  await expect(page.getByRole('cell', { name: 'Price', exact: true })).toBeVisible() // the column names stay
  await page.getByLabel('Find in the price list…').fill('no such thing')
  await expect(page.getByText('No row has “no such thing” in it.')).toBeVisible()
  await page.getByLabel('Find in the price list…').fill('')
  await sheets.getByRole('radio', { name: 'Printers' }).click()
  await expect(page.getByRole('cell', { name: 'Laser toner' })).toBeVisible()
  await expect(page.getByRole('cell', { name: '1450' })).toBeVisible()
  await expect(page.getByText('Secret cost price')).toHaveCount(0)

  // CSV: Windows calls it an Excel file; the page goes by its name.
  await put('Toner prices.csv', 'application/vnd.ms-excel', Buffer.from('Item;Price\n"Toner, black";1450\nDrum unit;2100\n'))
  await expect(page.getByRole('cell', { name: 'Toner, black' })).toBeVisible()
  await expect(page.getByRole('cell', { name: '2100' })).toBeVisible()

  // Word: the title, text and table.
  await put('Service rates.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', makeDocx())
  await expect(page.getByRole('heading', { name: 'Service rates' })).toBeVisible()
  await expect(page.locator('b', { hasText: 'before GST' })).toBeVisible()
  await expect(page.getByRole('cell', { name: 'Printer repair visit' })).toBeVisible()

  // A picture (a photo or scan of a printed price list).
  const png = await page.getByRole('heading', { name: 'Service rates' }).screenshot()
  await put('Rate card.png', 'image/png', png)
  const picture = page.getByRole('img', { name: 'Price list: Rate card.png' })
  await expect(picture).toBeVisible()
  await expect.poll(() => picture.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(50)

  // A text file.
  await put('Prices.txt', 'text/plain', Buffer.from('Toner black    1450\nDrum unit      2100\n'))
  await expect(page.getByText(/Toner black\s+1450/)).toBeVisible()
  await expect(page.getByText('2 lines', { exact: true })).toBeVisible()

  // Replace it with a PDF: everyone gets the new one.
  await put('March prices.pdf', 'application/pdf', makePdf('March price list'))
  await expect(page.getByText('1 page', { exact: true })).toBeVisible()
  await expect.poll(() => inked(firstPage(page)), { timeout: 15_000 }).toBeGreaterThan(100)

  // Remove it.
  await page.getByRole('button', { name: 'Remove' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click()
  await expect(page.getByText('No price list yet')).toBeVisible()

  // Put the demo price list back.
  await picker.setInputFiles({ name: 'Price list.pdf', mimeType: 'application/pdf', buffer: bytes })
  await expect(page.getByText('Price list added. Everyone can view it now.')).toBeVisible()
  await expect(page.getByText('Price list.pdf')).toBeVisible()
  await expect.poll(() => inked(firstPage(page)), { timeout: 15_000 }).toBeGreaterThan(500)
})

test('everyone else can only view the price list, on a computer and on a phone', async ({ page, problems }) => {
  void problems
  await signIn(page, 'sales@demo.local')
  await page.getByRole('link', { name: 'Price List' }).first().click()
  await expect(page).toHaveURL(/\/price-list$/)
  await expect(page.getByText('The company price list. Only the Super Admin can change it.')).toBeVisible()
  await expect(page.getByText('View only')).toBeVisible()
  await expect(page.getByRole('button', { name: /Upload file|Replace file|Remove/ })).toHaveCount(0)
  await expect(page.getByLabel('Choose the price list file')).toHaveCount(0)
  await expect.poll(() => inked(firstPage(page)), { timeout: 15_000 }).toBeGreaterThan(500)

  // On a phone the page fits the screen.
  await page.setViewportSize({ width: 390, height: 844 })
  await page.reload()
  await expect(page.getByText('View only')).toBeVisible()
  await expect.poll(() => inked(firstPage(page)), { timeout: 15_000 }).toBeGreaterThan(500)
  const box = await firstPage(page).boundingBox()
  expect(box!.width).toBeLessThanOrEqual(390)
  expect(box!.width).toBeGreaterThan(250)
})
