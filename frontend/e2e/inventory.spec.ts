import type { Page } from '@playwright/test'
import { test, expect, signIn } from './fixtures'

/**
 * Inventory: the company's inventory software, read from its database (never changed). The demo
 * company is connected to a sample inventory database with invented names
 * (backend/src/modules/warehouse/sample.js), so these steps never touch a real one.
 */

const tab = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

/** Opens the first dispatch line and returns its first barcode. */
async function firstBarcode(page: Page) {
  await page.goto('/warehouse?tab=dispatches')
  await page.locator('tbody tr').first().click()
  const sheet = page.getByRole('dialog')
  await expect(sheet.getByText(/^Barcodes · \d+/)).toBeVisible()
  const code = (await sheet.locator('li').first().textContent())?.trim() || ''
  expect(code.length).toBeGreaterThan(3)
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()
  return code
}

test('the Super Admin sees the inventory software’s stock, products, dispatches, reports and warranty', async ({ page, problems }) => {
  test.setTimeout(120_000)
  await signIn(page, 'admin@demo.local')
  await page.getByRole('link', { name: 'Inventory' }).first().click()
  await expect(page).toHaveURL(/\/warehouse/)
  await expect(page.getByRole('heading', { name: 'Inventory', exact: true })).toBeVisible()
  await expect(page.getByText('This is sample data with made-up names')).toBeVisible()

  // Stock details: the whole company, then one warehouse account.
  await expect(page.getByText('Total stock')).toBeVisible()
  await expect(page.getByText('IP (COLOR)', { exact: true })).toBeVisible()
  await page.getByLabel('Warehouse').selectOption({ index: 1 })
  await expect(page.getByText('Received', { exact: true })).toBeVisible()
  await expect(page.getByText(/^Account: /)).toBeVisible()
  await expect(page.getByText(/^Sold \d+$/).first()).toBeVisible()

  // Products: category tiles filter the cards; a search with no match says so.
  await tab(page, 'Products').click()
  const all = page.getByRole('button', { name: /^All products/ })
  await expect(all).toHaveAttribute('aria-pressed', 'true')
  const second = page.locator('button[aria-pressed]').nth(1)
  await second.click()
  await expect(second).toHaveAttribute('aria-pressed', 'true')
  await expect(all).toHaveAttribute('aria-pressed', 'false')
  await expect(page.locator('article').first()).toBeVisible()
  await page.getByLabel('Search brand, model, category…').fill('no-such-model-here')
  await expect(page.getByText('No product matches these filters')).toBeVisible()
  await page.getByRole('button', { name: 'Clear the filters' }).click()
  await expect(all).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByText('Dealer price').first()).toBeVisible()

  // Invoices & dispatches: totals, a line in full, a barcode search and the CSV.
  const code = await firstBarcode(page)
  await expect(page.getByText('Invoice lines')).toBeVisible()
  await page.getByLabel('Search invoice, customer, model, barcode…').fill(code)
  await expect(page.locator('tbody tr')).toHaveCount(1)
  await expect(page.getByText('1 record', { exact: true })).toBeVisible()
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Export CSV' }).click()
  expect((await download).suggestedFilename()).toMatch(/^dispatches-\d{4}-\d{2}-\d{2}\.csv$/)

  // Reports: inward, outward and store sales.
  await tab(page, 'Reports').click()
  await expect(page.getByText('Stock taken in at the warehouse')).toBeVisible()
  await expect(page.getByRole('columnheader', { name: 'Location' })).toBeVisible()
  await page.getByRole('radio', { name: 'Outward' }).click()
  await expect(page.getByRole('columnheader', { name: 'Invoice' })).toBeVisible()
  await page.getByRole('radio', { name: 'Store sales' }).click()
  await expect(page.getByRole('columnheader', { name: 'Reference' })).toBeVisible()
  await expect(page.locator('tbody tr').first()).toBeVisible()

  // Warranty check: a dispatched unit is in warranty; an unknown number is not found.
  await tab(page, 'Warranty check').click()
  const box = page.getByLabel('Serial number or barcode')
  await box.fill(code)
  await page.getByRole('button', { name: 'Check warranty' }).click()
  await expect(page.getByText('In warranty', { exact: true })).toBeVisible()
  await expect(page.getByText(/days left$/)).toBeVisible()
  await expect(page.getByText('The warranty runs from the dispatch date.')).toBeVisible()
  await expect(page.getByText(/^Dispatched on invoice /)).toBeVisible()
  await box.fill('NO-SUCH-SERIAL-123')
  await page.getByRole('button', { name: 'Check warranty' }).click()
  await expect(page.getByText('Not found in the inventory software')).toBeVisible()

  // Connecting another database: an address that is not a MongoDB one is refused in plain words.
  await page.getByRole('button', { name: 'Connect yours' }).click()
  const dialog = page.getByRole('dialog', { name: 'Connect the inventory software' })
  await dialog.getByLabel('Inventory database address').fill('https://example.com/inventory')
  await dialog.getByRole('button', { name: 'Connect' }).click()
  await expect(dialog.getByText(/This is not a MongoDB address/)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByText('This is sample data with made-up names')).toBeVisible()
  // The browser logs the server's refusal; that one is expected.
  const refused = problems.findIndex((p) => p.includes('status of 400'))
  expect(refused).toBeGreaterThanOrEqual(0)
  problems.splice(refused, 1)
})

test('the warranty desk checks a serial number from the inventory software', async ({ page, problems }) => {
  void problems
  test.setTimeout(90_000)
  await signIn(page, 'admin@demo.local')
  const code = await firstBarcode(page)

  // A new warranty / service case: Check fills the product and purchase date; a QR code's text becomes the serial.
  await page.goto('/warranty')
  await page.getByRole('button', { name: 'New case' }).click()
  const form = page.getByRole('dialog', { name: 'New warranty / service case' })
  await form.locator('input[name="serial"]').fill(`${code},MODEL,QR`)
  await form.getByRole('button', { name: 'Check', exact: true }).click()
  await expect(form.getByText(/^In warranty · /)).toBeVisible()
  await expect(form.locator('input[name="serial"]')).toHaveValue(code)
  await expect(form.locator('input[name="model"]')).not.toHaveValue('')
  await expect(form.locator('input[name="brand"]')).not.toHaveValue('')
  await expect(form.locator('input[name="item"]')).not.toHaveValue('')
  await expect(form.locator('input[name="purchaseDate"]')).toHaveValue(/^\d{4}-\d{2}-\d{2}$/)
  await form.locator('input[name="serial"]').fill('NO-SUCH-SERIAL-123')
  await form.getByRole('button', { name: 'Check', exact: true }).click()
  await expect(form.getByText('Not found in the inventory software')).toBeVisible()
  await form.getByRole('button', { name: 'Cancel' }).click()
})

test('sales staff have no Inventory page', async ({ page, problems }) => {
  void problems
  await signIn(page, 'sales@demo.local')
  await expect(page.getByRole('link', { name: 'Price List' }).first()).toBeVisible()
  await expect(page.locator('a[href="/warehouse"]')).toHaveCount(0)
})
