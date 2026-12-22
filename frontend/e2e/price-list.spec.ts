import type { Locator } from '@playwright/test'
import { test, expect, signIn } from './fixtures'

/**
 * Price List: the Super Admin puts up the company price list as a PDF; everyone else only views it.
 * The demo company starts with a price list made from its products (backend/src/modules/pricelist/seed.js).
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

/** How many pixels of a drawn page are not white: more than a few hundred means the page was drawn. */
const inked = (canvas: Locator) =>
  canvas.evaluate((c: HTMLCanvasElement) => {
    const { data } = c.getContext('2d')!.getImageData(0, 0, c.width, c.height)
    let n = 0
    for (let i = 0; i < data.length; i += 4) if (data[i + 3] > 0 && (data[i] < 200 || data[i + 1] < 200 || data[i + 2] < 200)) n++
    return n
  })

const firstPage = (page: import('@playwright/test').Page) => page.getByRole('img', { name: /^Page 1 of \d+$/ })

test('the Super Admin sees the price list PDF on the page, and replaces and removes it', async ({ page, problems }) => {
  void problems
  await signIn(page, 'admin@demo.local')
  const demoPdf = page.waitForResponse((r) => r.url().endsWith('/api/v1/price-list/pdf') && r.ok())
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

  // Only a PDF is taken.
  const picker = page.getByLabel('Choose the price list PDF')
  await picker.setInputFiles({ name: 'prices.csv', mimeType: 'text/csv', buffer: Buffer.from('Item,Price\n') })
  await expect(page.getByText('Choose a PDF file')).toBeVisible()

  // Replace it: everyone gets the new one.
  await picker.setInputFiles({ name: 'March prices.pdf', mimeType: 'application/pdf', buffer: makePdf('March price list') })
  await expect(page.getByText('Price list replaced. Everyone sees the new one now.')).toBeVisible()
  await expect(page.getByText('March prices.pdf')).toBeVisible()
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
  await expect(page.getByRole('button', { name: /Upload PDF|Replace PDF|Remove/ })).toHaveCount(0)
  await expect(page.getByLabel('Choose the price list PDF')).toHaveCount(0)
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
