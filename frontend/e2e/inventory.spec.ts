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
  await page.getByRole('link', { name: 'Inventory Sales' }).first().click()
  await expect(page).toHaveURL(/\/warehouse/)
  await expect(page.getByRole('heading', { name: 'Inventory Sales', exact: true })).toBeVisible()
  await expect(page.getByText('This is sample data with made-up names')).toBeVisible()

  // Stock details: the whole company, then one warehouse account.
  await expect(page.getByText('Total stock')).toBeVisible()
  await expect(page.getByText('IP (COLOR)', { exact: true })).toBeVisible()
  await page.getByLabel('Warehouse', { exact: true }).selectOption({ index: 1 })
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

test('Mango answers about Inventory Sales: the guide, the figures and a unit’s warranty', async ({ page, problems }) => {
  void problems
  test.setTimeout(90_000)
  await signIn(page, 'admin@demo.local')
  const code = await firstBarcode(page)
  await page.getByRole('button', { name: /help$/i }).click()
  const panel = page.getByRole('dialog', { name: /help/i })
  const log = panel.getByRole('log')
  const ask = async (q: string) => {
    await panel.getByLabel('Ask a question').fill(q)
    await panel.getByLabel('Ask a question').press('Enter')
  }

  await ask('inventory sales')
  await expect(log).toContainText('See warehouse stock in Inventory Sales')
  await expect(panel.getByRole('link', { name: 'Go to Inventory Sales' }).last()).toHaveAttribute('href', '/warehouse')

  // Its figures, from the (sample) inventory software.
  await panel.getByRole('button', { name: 'Inventory Sales summary' }).last().click()
  await expect(log).toContainText('Sample inventory data')
  await expect(log).toContainText(/Stock, all warehouses\s*[\d,]+ units · [\d,]+ products/)
  await expect(log).toContainText('Dispatched this month')
  await ask('how much stock')
  await expect(panel.getByText('Stock, all warehouses')).toHaveCount(2)
  await ask('inward report')
  await expect(log).toContainText('See inward, outward and store sales reports')

  // A unit's warranty, and its full history one tap away.
  await ask(`check warranty ${code}`)
  await expect(log).toContainText('In warranty')
  await expect(log).toContainText(`Serial ${code}`)
  await ask('check warranty NO-SUCH-SERIAL-123')
  await expect(log).toContainText('Not found in the inventory software')
  await ask(`warranty ${code}`)
  await panel.getByRole('link', { name: 'See its history in Inventory Sales' }).last().click()
  await expect(page).toHaveURL(/\/warehouse\?tab=warranty&code=/)
  const main = page.getByRole('main')
  await expect(main.getByLabel('Serial number or barcode')).toHaveValue(code)
  await expect(main.getByText('In warranty', { exact: true })).toBeVisible()
})

test('Mango gives one store’s sales report and what is moving fast there, from the inventory software', async ({ page, problems }) => {
  void problems
  test.setTimeout(90_000)
  await signIn(page, 'admin@demo.local')
  await page.getByRole('button', { name: /help$/i }).click()
  const panel = page.getByRole('dialog', { name: /help/i })
  const log = panel.getByRole('log')
  const ask = async (q: string) => {
    await panel.getByLabel('Ask a question').fill(q)
    await panel.getByLabel('Ask a question').press('Enter')
  }
  const chip = (name: string) => panel.getByRole('group', { name: 'Suggestions' }).getByRole('button', { name })

  // A sales report, named with a few words ("depot" and "shop" are not part of the name).
  await ask('I need to know sales report on north depot shop')
  const card = log.locator('[data-msg="bot"]').last()
  await expect(card).toContainText('NORTH DEPOT')
  await expect(card).toContainText(/Store sales · this month \(.+\) · Sample inventory data/)
  await expect(card).toContainText('Sold at the store')
  await expect(card).toContainText('Received at the store')
  await expect(card).toContainText('Dispatched to the store')
  // Another period, and its fastest-moving products, one tap away.
  await chip('Sales report, all time').click()
  await expect(log.locator('[data-msg="bot"]').last()).toContainText(/Sold at the store\s*[\d,]+ sales? · [\d,]+ units? · ₹[\d,]+/)
  await chip('What’s moving fast at NORTH DEPOT?').click()
  const fast = log.locator('[data-msg="bot"]').last()
  await expect(fast).toContainText('Moving fastest at NORTH DEPOT')
  await expect(fast.getByRole('list', { name: 'Products that sold most' }).getByRole('listitem').first()).toContainText(/[\d,]+ units? · ₹[\d,]+/)

  await ask('Which Product Moving Fast in south depot store all time')
  await expect(log.locator('[data-msg="bot"]').last()).toContainText('Moving fastest at SOUTH DEPOT')
  await expect(log.locator('[data-msg="bot"]').last().getByRole('list', { name: 'Products that sold most' }).getByRole('listitem')).not.toHaveCount(0)
  // No store named: the whole company's dispatches.
  await ask('which product is moving fast')
  await expect(log.locator('[data-msg="bot"]').last()).toContainText('Moving fastest, all warehouses')

  // A name no store has: the usual answer to the words ("sales report"), and the stores to pick from.
  await ask('sales report on nowhere mart')
  await expect(log).toContainText('If you meant a store or warehouse called “nowhere mart”, there is none in the inventory software. These are the ones it has:')
  await expect(log.locator('[data-msg="bot"]').nth(-2)).toContainText('GST and sales reports')
  await ask('sales on xyzzy')
  await expect(log).toContainText('I couldn’t find a store or warehouse called “xyzzy” in the inventory software. These are the ones it has:')
  await chip('SOUTH DEPOT').click()
  await expect(log.locator('[data-msg="bot"]').last()).toContainText('Sold at the store')
  await expect(log.locator('[data-msg="bot"]').last()).toContainText('SOUTH DEPOT')

  // Its rows open the store-sales report.
  await log.locator('[data-msg="bot"]').last().getByRole('link', { name: /^Sold at the store/ }).click()
  await expect(page).toHaveURL(/\/warehouse\?tab=reports&report=sales/)
  await expect(page.getByRole('main').getByRole('radio', { name: 'Store sales' })).toHaveAttribute('aria-checked', 'true')
})

test('Mango checks warranties for the warranty desk, but shows them no Inventory Sales figures', async ({ page, problems }) => {
  void problems
  await signIn(page, 'tech@demo.local')
  await page.getByRole('button', { name: /help$/i }).click()
  const panel = page.getByRole('dialog', { name: /help/i })
  await expect(panel.getByRole('button', { name: 'Inventory Sales summary' })).toHaveCount(0)
  await panel.getByLabel('Ask a question').fill('check warranty NO-SUCH-SERIAL-123')
  await panel.getByLabel('Ask a question').press('Enter')
  await expect(panel.getByRole('log')).toContainText('Not found in the inventory software')
  await panel.getByLabel('Ask a question').fill('inventory sales summary')
  await panel.getByLabel('Ask a question').press('Enter')
  await expect(panel.getByRole('log').locator('[data-msg="bot"]')).toHaveCount(3)
  await expect(panel.getByRole('log')).not.toContainText('Stock, all warehouses')
  await panel.getByLabel('Ask a question').fill('which product is moving fast in north depot')
  await panel.getByLabel('Ask a question').press('Enter')
  await expect(panel.getByRole('log').locator('[data-msg="bot"]')).toHaveCount(4)
  await expect(panel.getByRole('log')).not.toContainText('Moving fastest')
  await expect(panel.getByRole('log')).not.toContainText('NORTH DEPOT')
})

test('sales staff have no Inventory page', async ({ page, problems }) => {
  void problems
  await signIn(page, 'sales@demo.local')
  await expect(page.getByRole('link', { name: 'Price List' }).first()).toBeVisible()
  await expect(page.locator('a[href="/warehouse"]')).toHaveCount(0)
})
