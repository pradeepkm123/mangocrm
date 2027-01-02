import { test, expect, signIn } from './fixtures'
import type { Locator, Page } from '@playwright/test'

/**
 * The Super Admin has many vendors, distributors and dealers and keeps the credit of all of them on one page, Finance & Credit ›
 * Credit accounts. Every row has a pencil:
 *  - a distributor or dealer the company gives credit to: its billing terms (limit, days, what the limit counts, the overdue stop);
 *  - a distributor's credit to one of its dealers: the terms of that link, changed by the Super Admin only;
 *  - a vendor: its days to pay, and its limit when it has no portal login. A vendor with a login decides its own limit, so the
 *    limit is shown, not editable, and the company asks for more (the vendor approves).
 * The Partners page shows each distributor's and dealer's credit and each vendor's, and Finance (no right to edit customers)
 * changes a vendor's terms and nothing else. Runs on the seeded demo: the Super Admin's and Finance's logins, a dozen sign-ins in all
 * (well under the limit of 30 in 15 minutes). The last tests are the fine points: the keyboard's place, Enter to save, the same words for the
 * same number on every screen, a long name on a phone, and a refusal that says what to press. Credit days are 30 at most (the owner's
 * rule): a days box here takes 30 or less, and the tests that type 99 see 30 in the box and "Up to 30 days" beside it
 * (credit-days-cap.spec.ts checks the same on every other screen that takes days).
 */

test.describe.configure({ mode: 'serial' })

test.beforeEach(async ({ page }) => {
  // The month-end backup reminder opens a dialog over an admin's page in the first days of a month.
  await page.addInitScript(() => { try { sessionStorage.setItem('backup:later', '1') } catch { /* private mode */ } })
  // A page's load waits for the web fonts from Google; a slow road to them is not what this spec is about (the other specs do the same).
  await page.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, (r) => r.fulfill({ status: 200, contentType: 'text/css', body: '' }))
})

const pencils = (page: Page) => page.getByRole('button', { name: /^Change the terms of / })
/** What each kind of account says under its name. */
const SUBTITLE = { 'Company → partners': 'Company → partner', 'Distributors → dealers': 'Distributor → dealer', 'Vendors → company': 'Vendor → company' }

async function openAccounts(page: Page, kind?: keyof typeof SUBTITLE) {
  await page.goto('/finance?tab=accounts')
  await expect(page.getByRole('heading', { name: 'Finance & Credit' })).toBeVisible()
  if (kind) {
    await page.getByRole('radio', { name: kind }).click()
    // The list keeps the old rows until the new ones come: wait until every row is of this kind.
    await expect(page.locator('tbody tr', { hasNotText: SUBTITLE[kind] })).toHaveCount(0)
  }
  await expect(page.locator('tbody tr').first()).toBeVisible()
}

/** The name in a pencil's label: "Change the terms of Ram" → "Ram". */
async function nameOf(pencil: ReturnType<typeof pencils>) {
  return ((await pencil.first().getAttribute('aria-label')) || '').replace(/^Change the terms of /, '')
}

test('the Super Admin has a pencil on every account of every kind', async ({ page, problems }) => {
  await signIn(page, 'admin@demo.local')
  for (const kind of Object.keys(SUBTITLE) as (keyof typeof SUBTITLE)[]) {
    await openAccounts(page, kind)
    const rows = await page.locator('tbody tr').count()
    expect(rows, `${kind} has accounts in the demo`).toBeGreaterThan(0)
    await expect(pencils(page), `${kind}: one pencil on each row`).toHaveCount(rows)
  }
  expect(problems).toEqual([])
})

test('a vendor with no login: its days and its limit change from the list', async ({ page }) => {
  await signIn(page, 'admin@demo.local')
  await openAccounts(page, 'Vendors → company')
  const free = page.locator('tbody tr').filter({ hasNotText: 'decides its limit' }).first()
  const name = await nameOf(free.getByRole('button', { name: /^Change the terms of / }))
  await free.getByRole('button', { name: /^Change the terms of / }).click()
  const dlg = page.getByRole('dialog', { name: `Credit terms · ${name}` })
  await expect(dlg.getByLabel('Credit limit (₹)')).toBeEnabled()
  await expect(dlg.getByRole('button', { name: 'Save' })).toBeDisabled() // nothing changed yet
  // Credit days are 30 at most: more typed is 30 in the box at once, and "Up to 30 days" stands beside it.
  await dlg.getByLabel('Days to pay').fill('99')
  await expect(dlg.getByLabel('Days to pay')).toHaveValue('30')
  await expect(dlg.getByText('Up to 30 days')).toBeVisible()
  await dlg.getByLabel('Days to pay').fill('28')
  await dlg.getByLabel('Credit limit (₹)').fill('600000')
  await dlg.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText(`Credit terms of ${name} saved`)).toBeVisible()
  const row = page.locator('tbody tr', { hasText: name })
  await expect(row).toContainText('28 days to pay')
  await expect(row).toContainText('₹6,00,000')
  // It is saved, not only shown: a fresh load of the page has it, and so does the vendor's own page.
  await page.reload()
  await expect(page.locator('tbody tr', { hasText: name })).toContainText('28 days to pay')
  await expect(page.locator('tbody tr', { hasText: name })).toContainText('₹6,00,000')
  await page.goto('/partners?view=network')
  await expect(page.getByRole('columnheader', { name: 'Their credit' })).toBeVisible()
})

test('a vendor with a login decides its own limit: it is shown, and the company asks for more', async ({ page }) => {
  await signIn(page, 'admin@demo.local')
  await openAccounts(page, 'Vendors → company')
  const withLogin = page.locator('tbody tr', { hasText: 'decides its limit' }).first()
  const name = await nameOf(withLogin.getByRole('button', { name: /^Change the terms of / }))
  await withLogin.getByRole('button', { name: /^Change the terms of / }).click()
  const dlg = page.getByRole('dialog', { name: `Credit terms · ${name}` })
  await expect(dlg.getByLabel('Credit limit (₹)')).toBeDisabled()
  await expect(dlg.getByLabel('Credit limit (₹)')).not.toHaveValue('')
  await expect(dlg.getByLabel('Days to pay')).toBeEnabled()
  await dlg.getByRole('button', { name: 'Ask for more credit' }).click()
  const ask = page.getByRole('dialog', { name: `Ask ${name} for more credit` })
  await ask.getByLabel('How much more (₹)').fill('100000')
  await ask.getByLabel('How much more (₹)').press('Enter') // Enter sends it, as the button does
  await expect(page.getByText(`Sent to ${name}`)).toBeVisible()
  await expect(page.locator('tbody tr', { hasText: name })).toContainText('Asks +₹1,00,000')
  // While it waits the dialog says so and does not offer another.
  await page.locator('tbody tr', { hasText: name }).getByRole('button', { name: /^Change the terms of / }).click()
  const again = page.getByRole('dialog', { name: `Credit terms · ${name}` })
  await expect(again.getByText(`Waiting for ${name}`)).toBeVisible()
  await expect(again.getByRole('button', { name: 'Ask for more credit' })).toHaveCount(0)
})

test('a distributor’s credit to a dealer: the Super Admin changes the terms, with a reason that the history keeps', async ({ page }) => {
  await signIn(page, 'admin@demo.local')
  await openAccounts(page, 'Distributors → dealers')
  const row = page.locator('tbody tr').first()
  await row.getByRole('button', { name: /^Change the terms of / }).click()
  const dlg = page.getByRole('dialog', { name: /^Credit terms · .* → / })
  // Ending the link is done on the partner's sheet, not here.
  await expect(dlg.getByText(/Linked \(untick/)).toHaveCount(0)
  await dlg.getByLabel('Days to pay').fill('99')
  await expect(dlg.getByLabel('Days to pay')).toHaveValue('30')
  await expect(dlg.getByText('Up to 30 days')).toBeVisible()
  await dlg.getByLabel('Days to pay').fill('21')
  await dlg.getByLabel(/Why the limit or days change/).fill('Checking the Credit accounts page')
  await dlg.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText('Credit terms saved', { exact: true })).toBeVisible()
  await expect(page.locator('tbody tr').first()).toContainText('21 days to pay')
  await page.locator('tbody tr').first().getByRole('button', { name: /^History of / }).click()
  await expect(page.getByText('“Checking the Credit accounts page”')).toBeVisible()
})

test('the terms given to a distributor are on the Partners page too', async ({ page, problems }) => {
  await signIn(page, 'admin@demo.local')
  await openAccounts(page, 'Company → partners')
  const row = page.locator('tbody tr', { hasText: 'Company → partner · Distributor' }).first()
  const name = await nameOf(row.getByRole('button', { name: /^Change the terms of / }))
  await row.getByRole('button', { name: /^Change the terms of / }).click()
  const dlg = page.getByRole('dialog', { name: `Billing terms · ${name}` })
  await dlg.getByLabel('Credit limit (₹)').fill('200000')
  await dlg.getByLabel('Credit days').fill('99')
  await expect(dlg.getByLabel('Credit days')).toHaveValue('30')
  await expect(dlg.getByText('Up to 30 days')).toBeVisible()
  await dlg.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText('Billing terms saved')).toBeVisible()
  await expect(page.locator('tbody tr', { hasText: name })).toContainText('30 days to pay')
  await page.goto('/partners?view=network')
  await expect(page.getByRole('columnheader', { name: 'Our credit' })).toBeVisible()
  // The row of the partner itself: a dealer's row also names its distributor.
  const partner = page.locator('tbody tr', { has: page.getByText(name, { exact: true }) }).first()
  await expect(partner).toContainText('₹2,00,000')
  await expect(partner).toContainText('30 days to pay')
  await expect(partner).toContainText('left')
  // A dealer the company has given no credit pays in full, and the column says so.
  await expect(page.getByText('Pays in full').first()).toBeVisible()
  expect(problems).toEqual([])
})

test('Finance changes a vendor’s terms and nothing else', async ({ page }) => {
  await signIn(page, 'finance@demo.local')
  await openAccounts(page)
  await expect(page.locator('tbody tr', { hasText: 'Vendor → company' }).first().getByRole('button', { name: /^Change the terms of / })).toBeVisible()
  // No right to edit customers: no pencil on a distributor's or dealer's billing terms, and none on a link (the Super Admin's).
  await expect(page.locator('tbody tr', { hasText: 'Company → partner' }).getByRole('button', { name: /^Change the terms of / })).toHaveCount(0)
  await expect(page.locator('tbody tr', { hasText: 'Distributor → dealer' }).getByRole('button', { name: /^Change the terms of / })).toHaveCount(0)
})

/** Signs in and notes the login's own bearer token, for the few things a test sets up through the API. */
async function signInWithToken(page: Page, email: string) {
  const authed = page.waitForRequest((r) => r.url().includes('/api/v1/') && !!r.headers().authorization, { timeout: 90_000 })
  await signIn(page, email)
  return { authorization: (await authed).headers().authorization }
}

const stamp = Date.now()
const phone = (n: number) => `98400${String(stamp).slice(-4)}${n}`

test('the keyboard keeps its place: each credit dialog gives the focus back to the pencil that opened it, and Escape asks nothing', async ({ page }) => {
  test.setTimeout(120_000) // several page loads in one test
  await signIn(page, 'admin@demo.local')
  /** Opens a button with the keyboard, shuts what it opened with Escape, and expects the focus back on the button. */
  const roundTrip = async (button: Locator, opened: Locator) => {
    await button.focus()
    await page.keyboard.press('Enter')
    await expect(opened).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(opened).toBeHidden()
    await expect(page.getByRole('dialog', { name: 'Throw away what you wrote?' })).toHaveCount(0) // nothing was changed: nothing is asked
    await expect(button, 'the focus is back on the button that was pressed').toBeFocused()
  }
  // A distributor (its billing terms), a distributor's link to a dealer, the history sheet of a row, and a vendor with no login.
  await openAccounts(page, 'Company → partners')
  const partner = page.locator('tbody tr').first().getByRole('button', { name: /^Change the terms of / })
  await roundTrip(partner, page.getByRole('dialog', { name: `Billing terms · ${await nameOf(partner)}` }))
  await openAccounts(page, 'Distributors → dealers')
  await roundTrip(page.locator('tbody tr').first().getByRole('button', { name: /^Change the terms of / }), page.getByRole('dialog', { name: /^Credit terms · .* → / }))
  await roundTrip(page.locator('tbody tr').first().getByRole('button', { name: /^History of / }), page.getByRole('dialog').filter({ hasText: 'Every change of the limit and the days' }))
  await openAccounts(page, 'Vendors → company')
  const free = page.locator('tbody tr').filter({ hasNotText: 'decides its limit' }).first().getByRole('button', { name: /^Change the terms of / })
  await roundTrip(free, page.getByRole('dialog', { name: `Credit terms · ${await nameOf(free)}` }))
  // A vendor with a login: the request is opened from its terms, and closing it goes back to the pencil, not to the page.
  const login = page.locator('tbody tr', { hasText: 'decides its limit' }).first().getByRole('button', { name: /^Change the terms of / })
  const name = await nameOf(login)
  await login.focus()
  await page.keyboard.press('Enter')
  const terms = page.getByRole('dialog', { name: `Credit terms · ${name}` })
  const askButton = terms.getByRole('button', { name: 'Ask for more credit' })
  // A request the earlier test made may still be waiting: then the terms dialog offers none, and shows that it waits.
  await expect(askButton.or(terms.getByText(`Waiting for ${name}`))).toBeVisible()
  if (await askButton.count()) {
    await askButton.click()
    const ask = page.getByRole('dialog', { name: `Ask ${name} for more credit` })
    await expect(ask.getByLabel('How much more (₹)')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(ask).toBeHidden()
  } else {
    await page.keyboard.press('Escape')
    await expect(terms).toBeHidden()
  }
  await expect(login).toBeFocused()
})

test('Enter in a box saves: a link, and a vendor’s days and limit; Save waits until something changes', async ({ page }) => {
  test.setTimeout(120_000) // several page loads in one test
  await signIn(page, 'admin@demo.local')
  await openAccounts(page, 'Distributors → dealers')
  await page.locator('tbody tr').first().getByRole('button', { name: /^Change the terms of / }).click()
  const link = page.getByRole('dialog', { name: /^Credit terms · .* → / })
  await expect(link.getByRole('button', { name: 'Save' })).toBeDisabled()
  await link.getByLabel('Days to pay').fill('9')
  await expect(link.getByRole('button', { name: 'Save' })).toBeEnabled()
  await link.getByLabel('Days to pay').press('Enter')
  await expect(page.getByText('Credit terms saved', { exact: true })).toBeVisible()
  await expect(page.locator('tbody tr').first()).toContainText('9 days to pay')
  // Typed and put back: nothing to save again.
  await page.locator('tbody tr').first().getByRole('button', { name: /^Change the terms of / }).click()
  await link.getByLabel('Days to pay').fill('11')
  await link.getByLabel('Days to pay').fill('9')
  await expect(link.getByRole('button', { name: 'Save' })).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(link).toBeHidden()
  // A vendor with no login: days and limit, saved with Enter.
  await openAccounts(page, 'Vendors → company')
  const free = page.locator('tbody tr').filter({ hasNotText: 'decides its limit' }).last()
  const name = await nameOf(free.getByRole('button', { name: /^Change the terms of / }))
  await free.getByRole('button', { name: /^Change the terms of / }).click()
  const vendor = page.getByRole('dialog', { name: `Credit terms · ${name}` })
  await vendor.getByLabel('Days to pay').fill('8')
  await vendor.getByLabel('Credit limit (₹)').fill('123456')
  await vendor.getByLabel('Credit limit (₹)').press('Enter')
  await expect(page.getByText(`Credit terms of ${name} saved`)).toBeVisible()
  await expect(page.locator('tbody tr', { hasText: name })).toContainText('8 days to pay')
  await expect(page.locator('tbody tr', { hasText: name })).toContainText('₹1,23,456')
  // A distributor's billing terms wait for a change too: typed and put back, there is nothing to save.
  await openAccounts(page, 'Company → partners')
  await page.locator('tbody tr').first().getByRole('button', { name: /^Change the terms of / }).click()
  const billing = page.getByRole('dialog', { name: /^Billing terms · / })
  const limit = billing.getByLabel('Credit limit (₹)')
  await expect(limit).toBeVisible()
  await expect(billing.getByRole('button', { name: 'Save' })).toBeDisabled()
  const before = await limit.inputValue()
  await limit.fill(before === '12345' ? '12346' : '12345')
  await expect(billing.getByRole('button', { name: 'Save' })).toBeEnabled()
  await limit.fill(before)
  await expect(billing.getByRole('button', { name: 'Save' })).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(billing).toBeHidden()
})

test('the same number reads the same on Finance, on Partners and on the vendor’s page', async ({ page }) => {
  test.setTimeout(120_000) // several page loads in one test
  const auth = await signInWithToken(page, 'admin@demo.local')
  // With no days on a distributor's billing terms the company's default is what its invoices are dated with: the screens say that, not "0".
  const settings = (await (await page.request.get('/api/v1/billing/settings', { headers: auth })).json()).data
  const dflt = Number(settings.credit?.defaultDays) || 0
  const want = dflt > 0 ? `${dflt} day${dflt === 1 ? '' : 's'} to pay · the company default` : 'No credit days set'
  await openAccounts(page, 'Company → partners')
  const row = page.locator('tbody tr', { hasText: 'Company → partner · Distributor' }).first()
  const name = await nameOf(row.getByRole('button', { name: /^Change the terms of / }))
  await row.getByRole('button', { name: /^Change the terms of / }).click()
  const billing = page.getByRole('dialog', { name: `Billing terms · ${name}` })
  await billing.getByLabel('Credit limit (₹)').fill('150000')
  await billing.getByLabel('Credit days').fill('')
  await expect(billing.getByText('0 = the company default')).toBeVisible() // the words the rows use
  await billing.getByLabel('Credit days').press('Enter')
  await expect(page.getByText('Billing terms saved')).toBeVisible()
  const account = page.locator('tbody tr', { hasText: name })
  await expect(account).toContainText('₹1,50,000')
  await expect(account).toContainText(want)
  await page.goto('/partners?view=network')
  const partner = page.locator('tbody tr', { has: page.getByText(name, { exact: true }) }).first()
  await expect(partner).toContainText('₹1,50,000')
  await expect(partner).toContainText(want)
  // Its sheet says it the same way; a dealer with no credit says No credit · Pays in full (not "Not set"), and one bill is not "bills".
  await partner.click()
  await expect(page.getByRole('dialog').getByText(want).first()).toBeVisible()
  await page.keyboard.press('Escape')
  // The sheet is gone before the next row is clicked: a click made while it is closing opens nothing.
  await expect(page.getByRole('dialog')).toBeHidden()
  await expect(page.getByText(/\b1 retail bills\b/)).toHaveCount(0)
  await page.locator('tbody tr', { hasText: 'Pays in full' }).first().click()
  await expect(page.getByRole('dialog').getByText('No credit · Pays in full')).toBeVisible()
  await expect(page.getByRole('dialog').getByText('Not set', { exact: true })).toHaveCount(0)
  await page.keyboard.press('Escape')
  // A vendor with no days says so in the words of its own page, on both screens; a limit that is the company's default says so.
  await page.goto('/finance?tab=accounts')
  await page.getByRole('radio', { name: 'Vendors → company' }).click()
  await expect(page.locator('tbody tr', { hasNotText: 'Vendor → company' })).toHaveCount(0)
  await expect(page.getByText('No credit days set').first()).toBeVisible()
  await expect(page.getByText(/\b0 days to pay\b/)).toHaveCount(0)
  await expect(page.getByText('The company default', { exact: true }).first()).toBeVisible()
  await page.goto('/partners?view=network')
  await expect(page.getByText(/\b0 days to pay\b/)).toHaveCount(0)
})

test('a long name fits a phone: the dialog title and the history sheet wrap, and the page does not scroll sideways', async ({ page }) => {
  test.setTimeout(120_000) // several page loads in one test
  const auth = await signInWithToken(page, 'admin@demo.local')
  const name = `Supercalifragilistic${String(stamp).slice(-6)}Supercalifragilisticexpialidocious`.slice(0, 60)
  const made = await page.request.post('/api/v1/billing/vendors', { headers: auth, data: { name, phone: phone(1) } })
  expect(made.status()).toBe(201)
  await page.setViewportSize({ width: 390, height: 844 })
  await openAccounts(page, 'Vendors → company')
  await page.locator('main').getByLabel('Search', { exact: true }).fill(name.slice(0, 12))
  const row = page.locator('tbody tr', { hasText: name })
  await expect(row).toHaveCount(1)
  /** A heading whose words reach past its own box, or a box past the screen. */
  const spills = (h: Locator) => h.evaluate((el) => el.scrollWidth > el.clientWidth + 1 || el.getBoundingClientRect().right > window.innerWidth + 1)
  await row.getByRole('button', { name: /^Change the terms of / }).click()
  const dlg = page.getByRole('dialog', { name: `Credit terms · ${name}` })
  await expect(dlg.getByLabel('Days to pay')).toBeVisible()
  expect(await spills(dlg.getByRole('heading').first()), 'the dialog title stays inside the dialog').toBe(false)
  await page.keyboard.press('Escape')
  await row.getByRole('button', { name: /^History of / }).click()
  const sheet = page.getByRole('dialog').filter({ hasText: 'Every change of the limit and the days' })
  await expect(sheet).toBeVisible()
  expect(await spills(sheet.getByRole('heading').first()), 'the sheet title wraps, it is not cut off').toBe(false)
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'the page itself does not scroll sideways').toBe(true)
})

test('a vendor given a login while its terms were open: the refusal says what to press, and the limit locks', async ({ page }) => {
  test.setTimeout(120_000) // several page loads in one test
  const auth = await signInWithToken(page, 'admin@demo.local')
  const name = `Stale Limit Vendor ${String(stamp).slice(-6)}`
  const made = await page.request.post('/api/v1/billing/vendors', { headers: auth, data: { name, phone: phone(2) } })
  expect(made.status()).toBe(201)
  const id = (await made.json()).data.id as string
  await openAccounts(page, 'Vendors → company')
  await page.locator('main').getByLabel('Search', { exact: true }).fill(name)
  await page.locator('tbody tr', { hasText: name }).getByRole('button', { name: /^Change the terms of / }).click()
  const dlg = page.getByRole('dialog', { name: `Credit terms · ${name}` })
  await expect(dlg.getByLabel('Credit limit (₹)')).toBeEnabled()
  // Someone gives the vendor a login: from now on it decides its own limit.
  const login = await page.request.post(`/api/v1/partners/vendor/${id}/logins`, { headers: auth, data: { name: 'Person at the vendor', email: `stale.${stamp}@example.com` } })
  expect(login.status()).toBe(201)
  await dlg.getByLabel('Credit limit (₹)').fill('9000')
  await dlg.getByRole('button', { name: 'Save' }).click()
  // The refusal names the button the screen really has; the dialog stays, and now shows the limit locked with the way to ask.
  await expect(page.getByText(/press Ask for more credit/)).toBeVisible()
  await expect(page.getByText(/Request credit limit increase/)).toHaveCount(0)
  await expect(dlg.getByLabel('Credit limit (₹)')).toBeDisabled()
  await expect(dlg.getByRole('button', { name: 'Ask for more credit' })).toBeVisible()
})

test('someone held to one branch has a pencil only where the server lets them open the partner’s customer record', async ({ page, problems }) => {
  test.setTimeout(120_000) // several page loads in one test
  const auth = await signInWithToken(page, 'admin.avadi@demo.local')
  const read = (path: string) => page.request.get(path, { headers: auth })
  const accounts = (await (await read('/api/v1/finance/credit-accounts?kind=company&limit=100')).json()).data.items as { customerId: string; canEdit: boolean }[]
  expect(accounts.length, 'the demo has partners to show').toBeGreaterThan(0)
  // The server's own word for each row: this login's view of the customer's billing terms opens, or is not found (another branch's record).
  const opens = await Promise.all(accounts.map(async (a) => (await read(`/api/v1/billing/customers/${a.customerId}/profile`)).status() === 200))
  expect(accounts.map((a) => a.canEdit), 'each row says what the server says').toEqual(opens)
  expect(opens, 'the demo has a partner of another branch, which this login cannot open').toContain(false)
  await openAccounts(page, 'Company → partners')
  await expect(pencils(page), 'a pencil on each row this login can open, and on no other').toHaveCount(opens.filter(Boolean).length)
  // A distributor's credit to a dealer is the Super Admin's: no pencil on any of those rows, and the row does not say "you can change it".
  await openAccounts(page, 'Distributors → dealers')
  await expect(pencils(page)).toHaveCount(0)
  await expect(page.getByText('you can change it')).toHaveCount(0)
  expect(problems).toEqual([])
})

test('the dealer’s own Credit page names the company as the one who changed its terms, and keeps the staff’s reason to the staff', async ({ page, problems }) => {
  test.setTimeout(150_000) // two sign-ins and a few page loads
  const auth = await signInWithToken(page, 'admin@demo.local')
  const read = async <T>(path: string) => (await (await page.request.get(path, { headers: auth })).json()).data as T
  const me = await read<{ user: { name: string }; tenant: { name: string } }>('/api/v1/auth/me')
  // The demo dealer that the dealer login belongs to.
  let customerId = ''
  for (const d of (await read<{ items: { id: string }[] }>('/api/v1/partners/network?kind=dealer')).items) {
    const sheet = await read<{ customerId: string | null; logins: { email: string }[] }>(`/api/v1/partners/network/${d.id}`)
    if (sheet.customerId && sheet.logins.some((l) => l.email === 'dealer@demo.local')) { customerId = sheet.customerId; break }
  }
  expect(customerId, 'the demo dealer login belongs to a partner with a customer record').not.toBe('')
  // The company changes the dealer's days by hand, with a reason for its own staff.
  const reason = `Internal note ${stamp}`
  const now = await read<{ creditDays: number }>(`/api/v1/billing/customers/${customerId}/profile`)
  const saved = await page.request.put(`/api/v1/billing/customers/${customerId}/profile`, { headers: auth, data: { creditDays: now.creditDays === 21 ? 22 : 21, reason } })
  expect(saved.status()).toBe(200)
  // Staff read who did it, and why.
  const staff = await read<{ items: { note: string; byName: string }[] }>(`/api/v1/finance/credit-history?customerId=${customerId}`)
  expect(staff.items[0]).toMatchObject({ note: reason, byName: me.user.name })
  // The dealer signs in: the change is the company's, with no name of staff and no reason of theirs.
  await page.context().clearCookies()
  await page.evaluate(() => { localStorage.clear(); sessionStorage.clear() })
  await signIn(page, 'dealer@demo.local')
  await page.goto('/portal/credit')
  const changes = page.locator('li', { hasText: 'Changed by hand' })
  await expect(changes.first()).toBeVisible()
  await expect(changes.first()).toContainText(me.tenant.name)
  const text = (await changes.allInnerTexts()).join('\n')
  expect(text).not.toContain(reason)
  expect(text).not.toContain(me.user.name)
  expect(problems).toEqual([])
})

test('billing terms that cannot be read: the dialog says so, Save waits, and Try again brings the form', async ({ page }) => {
  test.setTimeout(120_000) // several page loads in one test
  await signIn(page, 'admin@demo.local')
  await openAccounts(page, 'Company → partners')
  let broken = true
  const profile = '**/api/v1/billing/customers/*/profile'
  await page.route(profile, (route) => (broken && route.request().method() === 'GET' ? route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'INTERNAL', message: 'The terms could not be read' } }) }) : route.continue()))
  await page.locator('tbody tr').first().getByRole('button', { name: /^Change the terms of / }).click()
  const dlg = page.getByRole('dialog', { name: /^Billing terms · / })
  await expect(dlg.getByText('Could not load this data')).toBeVisible()
  // No form to save blank over the partner's terms, and no Save.
  await expect(dlg.getByLabel('Credit limit (₹)')).toHaveCount(0)
  await expect(dlg.getByRole('button', { name: 'Save' })).toBeDisabled()
  broken = false
  await dlg.getByRole('button', { name: 'Try again' }).click()
  await expect(dlg.getByLabel('Credit limit (₹)')).toBeVisible()
  await expect(dlg.getByRole('button', { name: 'Save' })).toBeDisabled() // read, and nothing changed yet
  await page.keyboard.press('Escape')
  await expect(dlg).toBeHidden()
})
