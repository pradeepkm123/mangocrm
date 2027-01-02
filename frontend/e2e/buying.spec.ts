import { test, expect, signIn } from './fixtures'

/**
 * Buying, in the app: a product running low is on the reorder list; asked for, the request is
 * approved and ordered from a vendor; the goods that arrive go into stock and the vendor's bill
 * lands in Purchases.
 */
test.describe('Billing → Buying', () => {
  test.use({ actionTimeout: 15_000 })
  test('reorder → request → approve → order → receive → bill', async ({ page }) => {
    test.setTimeout(120_000)
    const authed = page.waitForRequest((r) => r.url().includes('/api/v1/') && !!r.headers().authorization)
    await signIn(page, 'admin@demo.local')
    const h = { headers: { authorization: (await authed).headers().authorization } }
    const stamp = Date.now()
    const name = `Junction Box ${stamp}`
    const vendor = (await (await page.request.post('/api/v1/billing/vendors', { ...h, data: { name: `Box Traders ${stamp}`, phone: '9840011223' } })).json()).data
    const product = (await (await page.request.post('/api/v1/products', { ...h, data: { name, price: 120, purchasePrice: 60, gstRate: 18, trackStock: true, openingStock: 1, lowStockAt: 5, reorderQty: 6, vendorId: vendor.id } })).json()).data

    await page.goto('/billing?tab=buying')
    // The reorder list: what is in stock, the low level, the usual vendor, and how many to ask for.
    const row = page.getByRole('list', { name: 'Products running low' }).locator('li', { hasText: name })
    await expect(row).toContainText('1 Nos in stock · low at 5')
    await expect(row).toContainText(`usually from Box Traders ${stamp}`)
    await row.getByRole('button', { name: `Ask to buy 6 ${name}` }).click()
    const ask = page.getByRole('dialog', { name: 'Purchase request' })
    await expect(ask.getByLabel(`Quantity of ${name}`)).toHaveValue('6')
    await ask.getByRole('button', { name: 'Send for approval' }).click()
    await expect(page.getByText(/^PR\/.+ sent for approval$/)).toBeVisible()
    await expect(row.getByText('Covered')).toBeVisible()
    await expect(row).toContainText('6 already asked for or on order')

    // Approve it, then order it from the vendor.
    await page.getByRole('radio', { name: 'Purchase requests' }).click()
    const req = page.getByRole('list', { name: 'Purchase requests' }).locator('li', { hasText: name }).first()
    await expect(req).toContainText('Waiting for approval')
    await req.getByRole('button', { name: 'Approve', exact: true }).click()
    await expect(req).toContainText('Approved')
    await req.getByRole('button', { name: 'Order', exact: true }).click()
    const order = page.getByRole('dialog', { name: /^Order for PR\// })
    await order.getByLabel('Vendor', { exact: true }).selectOption(vendor.id)
    await order.getByLabel(`Price of ${name}`).fill('55')
    await order.getByRole('button', { name: 'Make the order' }).click()
    // 6 × ₹55 = ₹330 + 18% GST = ₹389.40
    await expect(page.getByText(/^PO\/.+ made$/)).toBeVisible()
    await expect(req).toContainText('Ordered')

    // The goods arrive: into stock. Then the vendor's bill.
    await page.getByRole('radio', { name: 'Purchase orders' }).click()
    const po = page.getByRole('list', { name: 'Purchase orders' }).locator('li', { hasText: `Box Traders ${stamp}` })
    await expect(po).toContainText('₹389.40')
    await po.getByRole('button').click()
    const sheet = page.getByRole('dialog', { name: new RegExp(`^PO/.+ · Box Traders ${stamp}$`) })
    await sheet.getByLabel(`Received of ${name}`).fill('6')
    await sheet.getByLabel('Vendor’s delivery note number').fill(`DN-${stamp}`)
    await sheet.getByRole('button', { name: 'Receive into stock' }).click()
    await expect(page.getByText(/^Goods received: GRN\//)).toBeVisible()
    await expect(sheet).toContainText(`challan DN-${stamp}`)
    const stock = (await (await page.request.get(`/api/v1/billing/products/${product.id}/detail`, h)).json()).data.product.stock
    expect(stock).toBe(7)

    await sheet.getByLabel('Vendor’s bill number').fill(`INV-${stamp}`)
    await sheet.getByRole('button', { name: 'Record the bill' }).click()
    // The bill is the order's lines at the order's prices; a purchase bill rounds to the rupee.
    await expect(sheet).toContainText(/Bills: PUR\/\S+ \(₹389\.00, ₹389\.00 to pay\)/)
    await expect(sheet).toContainText('Billed · ₹389.40 with GST')
    // The bill opens in Purchases; receiving moved the stock, the bill did not move it again.
    await sheet.getByRole('link', { name: /^PUR\// }).first().click()
    await expect(page).toHaveURL(/\/billing\/purchases\/[a-f\d]{24}$/)
    expect((await (await page.request.get(`/api/v1/billing/products/${product.id}/detail`, h)).json()).data.product.stock).toBe(7)
  })
})
