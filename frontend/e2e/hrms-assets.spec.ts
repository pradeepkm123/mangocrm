import type { Page } from '@playwright/test'
import { test, expect, signIn } from './fixtures'

/**
 * Human Resources, phase H6: company assets. Only HR (hr@demo.local) and the Super Admin (admin@demo.local) run any of it; employees,
 * Finance and partner logins see nothing. The tests follow one asset through its life: registered (a duplicate serial is refused beside
 * the field), assigned to an employee, its handover form opened through the audited opener, the employee's acknowledgment recorded
 * without a scan, its return recorded against the handover condition by HR, approved by another person (the Super Admin), sent to repair,
 * repaired and available again; then an audit run, the dashboard against the lists, and the access rules.
 *
 * The demo company starts with a set of assets (backend/src/modules/hrms/assets-seed.js); the new one is named with a unique serial so a
 * second run does not clash. The tests run in order and share the asset they create.
 */

test.describe.configure({ mode: 'serial' })

const stamp = () => String(Date.now() % 1_000_000)
const SERIAL = `E2E-${stamp()}`
const S = { tag: '', assetId: '', assignmentId: '' }

const dayAhead = (days: number) => new Date(Date.now() + days * 864e5).toISOString().slice(0, 10)
const menu = (page: Page) => page.getByRole('navigation', { name: 'Main' })
/** A row of the desktop table that mentions the text. */
const row = (page: Page, text: string) => page.getByRole('row').filter({ hasText: text })

const PAGES: [string, string][] = [
  ['/hrms/assets', 'Asset Dashboard'],
  ['/hrms/assets/inventory', 'Asset Inventory'],
  ['/hrms/assets/assignments', 'Asset Assignment'],
  ['/hrms/assets/returns', 'Asset Returns'],
  ['/hrms/assets/repairs', 'Repair & Maintenance'],
  ['/hrms/assets/audits', 'Asset Audit'],
]

/** A 36 px control is measured as 35.9996 on some screens (a fraction of a pixel of rounding): 35.9 is the line. */
const MIN_TAP = 35.9

test('HR registers an asset, and a duplicate serial number is refused beside the field', async ({ page, problems }) => {
  await signIn(page, 'hr@demo.local')
  await page.goto('/hrms/assets/inventory')
  await expect(page.getByRole('heading', { name: 'Asset Inventory', level: 1 })).toBeVisible()
  // The menu holds the six asset pages under their own heading.
  const group = menu(page).getByRole('group', { name: 'Asset Management' })
  for (const [, name] of PAGES) await expect(group.getByRole('link', { name: new RegExp(`^${name}`) })).toBeVisible()
  // The seeded register is there, with a count on every status chip.
  await expect(page.getByRole('radio', { name: /^Available \(\d+\)$/ })).toBeVisible()
  await expect(row(page, 'AST-LAP-001')).toBeVisible()

  const register = async () => {
    await page.getByRole('button', { name: 'Register an asset' }).first().click()
    const dialog = page.getByRole('dialog', { name: 'Register an asset' })
    await dialog.getByLabel('Category').selectOption('laptop')
    await dialog.getByLabel('Brand').fill('Lenovo')
    await dialog.getByLabel('Model').fill('ThinkBook E2E')
    await dialog.getByLabel('Serial number or service tag').fill(SERIAL)
    await dialog.getByLabel('Purchase date').fill(dayAhead(-200))
    await dialog.getByLabel(/Purchase value/).fill('52000')
    await dialog.getByLabel('Warranty ends').fill(dayAhead(40))
    await dialog.getByLabel('Location').fill('Store room')
    return dialog
  }

  const first = await register()
  const created = page.waitForResponse((r) => r.url().endsWith('/api/v1/hrms/assets') && r.request().method() === 'POST' && r.status() === 201)
  await first.getByRole('button', { name: 'Register the asset' }).click()
  const body = (await (await created).json()).data as { id: string; tag: string }
  S.assetId = body.id
  S.tag = body.tag
  expect(S.tag).toMatch(/^AST-LAP-\d{3,}$/)
  // The new asset opens in its panel.
  await expect(page.getByRole('dialog', { name: new RegExp(S.tag) })).toBeVisible()
  await page.keyboard.press('Escape')

  // The same serial again: refused, and the words stay beside the serial field with a way to open the asset that has it.
  const second = await register()
  await second.getByRole('button', { name: 'Register the asset' }).click()
  await expect(second.getByText(new RegExp(`already registered as ${S.tag}`))).toBeVisible()
  await expect(second).toBeVisible()
  await expect(second.getByRole('button', { name: new RegExp(`Open ${S.tag}`) })).toBeVisible()
  await second.getByRole('button', { name: 'Cancel' }).click()
  // The 409 is the answer this test asks for; Chrome still lists it as a console error, so it is not a problem of the page.
  problems.splice(0, problems.length, ...problems.filter((p) => !/status of 409/.test(p)))

  // It is in the register, found by its serial.
  await page.getByLabel('Search the assets').fill(SERIAL)
  await expect(row(page, S.tag)).toBeVisible()
  await expect(row(page, S.tag)).toContainText('Available')
})

test('HR assigns it to an employee, opens the handover form and records the acknowledgment without a scan', async ({ page, problems }) => {
  void problems
  await signIn(page, 'hr@demo.local')
  await page.goto(`/hrms/assets/inventory?asset=${S.assetId}`)
  const sheet = page.getByRole('dialog', { name: new RegExp(S.tag) })
  await expect(sheet).toBeVisible()
  await sheet.getByRole('button', { name: 'Assign', exact: true }).click()

  const dialog = page.getByRole('dialog', { name: 'Assign an asset' })
  await dialog.getByLabel('Search for the employee who receives it', { exact: true }).fill('tech@demo.local')
  await dialog.getByRole('button', { name: /Murugan K/ }).click()
  await dialog.getByLabel('Accessory').fill('Charger')
  await dialog.getByLabel('Accessory').press('Enter')
  const assigned = page.waitForResponse((r) => /\/hrms\/assets\/[a-f0-9]{24}\/assign$/.test(r.url()) && r.request().method() === 'POST')
  await dialog.getByRole('button', { name: 'Assign the asset' }).click()
  const made = await assigned
  expect(made.status()).toBe(201)
  S.assignmentId = (await made.json()).data.id
  await expect(page.getByText(/Assigned .* to Murugan K\. The handover form is ready/)).toBeVisible()
  await page.keyboard.press('Escape')

  // The assignment page: the handover form through the audited opener, fetched only when pressed.
  let openerCalls = 0
  page.on('request', (r) => { if (r.url().includes('/handover?stage=handover') && r.method() === 'GET') openerCalls += 1 })
  await page.goto('/hrms/assets/assignments')
  await expect(page.getByRole('heading', { name: 'Asset Assignment', level: 1 })).toBeVisible()
  await expect(page.getByText('Employees have no asset page')).toBeVisible()
  await page.getByLabel('Search the assignments').fill(S.tag)
  await row(page, S.tag).click()
  const panel = page.getByRole('dialog', { name: new RegExp(S.tag) })
  await expect(panel.getByText('Not yet acknowledged')).toBeVisible()

  // Nothing was asked of the opener while the panel was only open: the link is fetched when the button is pressed.
  expect(openerCalls).toBe(0)
  const popup = page.waitForEvent('popup')
  const link = page.waitForResponse((r) => r.url().includes(`/hrms/assets/assignments/${S.assignmentId}/handover?stage=handover`) && r.request().method() === 'GET')
  await panel.getByRole('button', { name: 'Open the handover form (PDF)' }).click()
  const res = await link
  expect(res.status()).toBe(200)
  expect(res.headers()['cache-control']).toContain('no-store')
  const got = (await res.json()) as { url?: string; data?: { url: string; expiresInSeconds: number } }
  const opener = got.data ?? (got as { url: string; expiresInSeconds: number })
  expect(opener.url).toBeTruthy()
  expect(opener.expiresInSeconds).toBeGreaterThan(0)
  await (await popup).close()
  expect(openerCalls).toBe(1)

  // The acknowledgment: with no scan, a note saying why is required, and the page says plainly that there is no signed copy.
  await panel.getByRole('button', { name: /Record the employee.s acknowledgment/ }).click()
  const ack = page.getByRole('dialog', { name: /Acknowledgment of the handover form/ })
  await ack.getByRole('radio', { name: 'Record without a scan' }).click()
  await expect(ack.getByText('Recorded WITHOUT a signed copy')).toBeVisible()
  await ack.getByRole('button', { name: 'Record without a signed copy' }).click()
  await expect(ack.getByText(/Say why there is no signed copy/)).toBeVisible()
  await ack.getByLabel('Why is there no signed copy?').fill('Murugan is at a customer site and will sign on return')
  await ack.getByRole('button', { name: 'Record without a signed copy' }).click()
  await expect(ack).toBeHidden()
  await expect(panel.getByText('Acknowledged WITHOUT a signed copy')).toBeVisible()
  await expect(panel.getByText(/Murugan is at a customer site/)).toBeVisible()
})

test('HR records the return against the handover condition, and cannot approve it', async ({ page, problems }) => {
  void problems
  await signIn(page, 'hr@demo.local')
  await page.goto('/hrms/assets/returns')
  await expect(page.getByRole('heading', { name: 'Asset Returns', level: 1 })).toBeVisible()
  await page.getByLabel('Search the returns').fill(S.tag)
  await page.getByRole('button', { name: `Record the return of ${S.tag}` }).click()

  const dialog = page.getByRole('dialog', { name: `Record the return of ${S.tag}` })
  // The handover is shown beside the inspection.
  const aside = dialog.getByRole('complementary', { name: 'The handover, for comparison' })
  await expect(aside).toContainText('Condition then')
  await expect(aside).toContainText('Charger')
  await dialog.getByLabel('Condition now').selectOption({ label: 'Poor' })
  await expect(dialog.getByText(/Worse than at handover/)).toBeVisible()
  await dialog.getByLabel('Where does the asset go?').selectOption('repair')
  await dialog.getByRole('button', { name: 'Tick all' }).click()
  await dialog.getByRole('radio', { name: 'It matches' }).click()
  // Worse than at handover: the note is required.
  await dialog.getByRole('button', { name: 'Record the return' }).click()
  await expect(dialog.getByRole('alert').first()).toBeVisible()
  await dialog.getByLabel(/^Note/).fill('The screen flickers and the hinge is loose')
  const recorded = page.waitForResponse((r) => /\/assignments\/[a-f0-9]{24}\/return$/.test(r.url()) && r.request().method() === 'POST')
  await dialog.getByRole('button', { name: 'Record the return' }).click()
  expect((await recorded).status()).toBe(201)
  await expect(dialog).toBeHidden()
  // The return that was just recorded opens beside the list; wait for it (it is put in the address a moment after the form closes), then close it.
  const opened = page.getByRole('dialog', { name: new RegExp(`^${S.tag}:`) })
  await expect(opened).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(opened).toBeHidden()

  // It waits for a second person. The person who recorded it cannot approve it, and the page says why.
  await page.getByRole('tab', { name: /Waiting for approval/ }).click()
  await page.getByLabel('Search the returns').fill(S.tag)
  await expect(row(page, S.tag)).toContainText('Worse')
  await expect(row(page, S.tag)).toContainText('You recorded it: another person approves')
  await page.getByRole('button', { name: `Review the return of ${S.tag}` }).click()
  const review = page.getByRole('dialog', { name: new RegExp(`Return of ${S.tag}`) })
  await expect(review.getByText('Two people are needed')).toBeVisible()
  await expect(review.getByText(/You recorded this return, so another HR person or the Super Admin must approve it/)).toBeVisible()
  await expect(review.getByRole('button', { name: 'Approve the return' })).toBeDisabled()
  // Anyone with the permission may send it back, with a reason (a reason is required).
  await review.getByRole('radio', { name: 'Send it back' }).click()
  await review.getByRole('button', { name: 'Send the return back' }).click()
  await expect(review.getByRole('alert')).toBeVisible()
  await review.getByRole('button', { name: 'Cancel' }).click()
})

test('the Super Admin approves the return: the asset goes for repair, is repaired and is available again', async ({ page, problems }) => {
  void problems
  await signIn(page, 'admin@demo.local')
  await page.goto('/hrms/assets/returns?tab=waiting')
  await page.getByLabel('Search the returns').fill(S.tag)
  await page.getByRole('button', { name: `Review the return of ${S.tag}` }).click()
  const review = page.getByRole('dialog', { name: new RegExp(`Return of ${S.tag}`) })
  // The Super Admin is not the recorder and not the holder: the button is on.
  await expect(review.getByRole('button', { name: 'Approve the return' })).toBeEnabled()
  // Changing the outcome needs a note of five letters (the server's rule, not three): four letters are refused on the screen, nothing is sent.
  const approvals: string[] = []
  page.on('request', (r) => { if (/approve-return$/.test(r.url()) && r.method() === 'POST') approvals.push(r.url()) })
  await review.getByLabel('Where the asset goes').selectOption('quarantine')
  await expect(review.getByText(/A note saying why is required \(at least 5 letters\)/)).toBeVisible()
  await review.getByLabel(/^Note/).fill('abcd')
  await review.getByRole('button', { name: 'Approve the return' }).click()
  await expect(review.getByRole('alert')).toContainText('at least 5 letters')
  expect(approvals).toEqual([])
  // Back to the outcome HR proposed: no note is needed, and this is the approval the rest of the test follows.
  await review.getByLabel('Where the asset goes').selectOption('repair')
  await review.getByLabel(/^Note/).fill('')
  const approved = page.waitForResponse((r) => /\/assignments\/[a-f0-9]{24}\/approve-return$/.test(r.url()) && r.request().method() === 'POST')
  await review.getByRole('button', { name: 'Approve the return' }).click()
  expect((await approved).status()).toBe(200)
  await expect(page.getByText(/A repair request was opened/)).toBeVisible()

  // Repair & Maintenance: the request is there; start it and complete it.
  await page.goto('/hrms/assets/repairs')
  await expect(page.getByRole('heading', { name: 'Repair & Maintenance', level: 1 })).toBeVisible()
  await page.getByLabel('Search the repairs').fill('ThinkBook E2E')
  await row(page, S.tag).click()
  const sheet = page.getByRole('dialog', { name: `Repair of ${S.tag}` })
  await sheet.getByRole('button', { name: 'Start the repair' }).click()
  const start = page.getByRole('dialog', { name: `Start the repair of ${S.tag}` })
  await start.getByLabel('Service provider').fill('Lenovo Service Centre')
  await start.getByRole('button', { name: 'Start the repair' }).click()
  await expect(page.getByText(new RegExp(`${S.tag} went to Lenovo Service Centre for repair`))).toBeVisible()
  await sheet.getByRole('button', { name: 'Complete the repair' }).click()
  const done = page.getByRole('dialog', { name: `Complete the repair of ${S.tag}` })
  await done.getByLabel('Condition after the repair').selectOption({ label: 'Good' })
  await done.getByLabel(/Cost of the repair/).fill('1800')
  await done.getByRole('button', { name: 'Record the completion' }).click()
  await expect(page.getByText(new RegExp(`The repair of ${S.tag} is complete`))).toBeVisible()
  await expect(sheet.getByText('₹1,800.00')).toBeVisible()
  await page.keyboard.press('Escape')
  // The finished cost is in the total of the page.
  await expect(page.getByText('Cost of finished repairs')).toBeVisible()

  // And the asset is available again, in the condition the repair left it.
  await page.goto('/hrms/assets/inventory')
  await page.getByLabel('Search the assets').fill(SERIAL)
  await expect(row(page, S.tag)).toContainText('Available')
  await expect(row(page, S.tag)).toContainText('Good')
})

test('what is opened is in the address: a reload opens it again, Back closes it, and a record that is not there says so plainly', async ({ page, problems }) => {
  await signIn(page, 'admin@demo.local')
  const openParam = () => new URL(page.url()).searchParams.get('open')

  // The asset, from the inventory.
  await page.goto('/hrms/assets/inventory')
  await page.getByLabel('Search the assets').fill(SERIAL)
  await row(page, S.tag).click()
  const asset = page.getByRole('dialog', { name: new RegExp(S.tag) })
  await expect(asset).toBeVisible()
  expect(openParam()).toBe(S.assetId)
  await page.reload()
  await expect(asset).toBeVisible()
  // The address was opened as it was, so closing takes the id out of it (and adds no step to the history).
  await page.keyboard.press('Escape')
  await expect(asset).toBeHidden()
  expect(openParam()).toBeNull()
  // Opened from the list, Back closes the sheet and Forward opens it again.
  await page.getByLabel('Search the assets').fill(SERIAL)
  await row(page, S.tag).click()
  await expect(asset).toBeVisible()
  await page.goBack()
  await expect(asset).toBeHidden()
  expect(openParam()).toBeNull()
  await page.goForward()
  await expect(asset).toBeVisible()
  expect(openParam()).toBe(S.assetId)
  await page.keyboard.press('Escape')
  await expect(asset).toBeHidden()
  expect(openParam()).toBeNull()
  // The old key of a notice still opens it, and is turned into the new one.
  await page.goto(`/hrms/assets/inventory?asset=${S.assetId}`)
  await expect(asset).toBeVisible()
  await expect(page).toHaveURL(new RegExp(`inventory\\?open=${S.assetId}$`))

  // The return, from Asset Returns.
  await page.goto('/hrms/assets/returns?tab=done')
  await page.getByLabel('Search the returns').fill(S.tag)
  await row(page, S.tag).first().click()
  const loan = page.getByRole('dialog', { name: new RegExp(S.tag) })
  await expect(loan).toBeVisible()
  expect(openParam()).toBe(S.assignmentId)
  await page.goBack()
  await expect(loan).toBeHidden()
  expect(openParam()).toBeNull()

  // The repair, from Repair & Maintenance.
  await page.goto('/hrms/assets/repairs')
  await page.getByLabel('Search the repairs').fill('ThinkBook E2E')
  await row(page, S.tag).click()
  const repair = page.getByRole('dialog', { name: `Repair of ${S.tag}` })
  await expect(repair).toBeVisible()
  const repairId = openParam()
  expect(repairId).toMatch(/^[a-f0-9]{24}$/)
  await page.reload()
  await expect(repair).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(repair).toBeHidden()
  expect(openParam()).toBeNull()

  // A record that is not there: a plain sentence in the sheet, nothing to retry. Something that is not an id: a sentence on the page, and no sheet.
  await page.goto('/hrms/assets/repairs?open=000000000000000000000000')
  const gone = page.getByRole('dialog').first()
  await expect(gone).toContainText('We could not find that repair')
  await expect(gone.getByRole('button', { name: 'Try again' })).toHaveCount(0)
  // The browser logs the answer "not found" it was given: that one line is expected here.
  problems.splice(0, problems.length, ...problems.filter((p) => !/status of 404/.test(p)))
  await page.keyboard.press('Escape')
  await expect(gone).toBeHidden()
  expect(openParam()).toBeNull()
  await page.goto('/hrms/assets/repairs?open=not-an-id')
  await expect(page.getByText('That link does not point to a repair')).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.getByRole('button', { name: 'Dismiss' }).click()
  await expect(page.getByText('That link does not point to a repair')).toBeHidden()
  expect(openParam()).toBeNull()
})

test('an audit run: found and missing, the close choices and what closing left alone', async ({ page, problems }) => {
  void problems
  await signIn(page, 'hr@demo.local')
  await page.goto('/hrms/assets/audits')
  await expect(page.getByRole('heading', { name: 'Asset Audit', level: 1 })).toBeVisible()
  await page.getByRole('button', { name: 'Start an audit' }).first().click()
  const start = page.getByRole('dialog', { name: 'Start an asset audit' })
  await start.getByRole('radio', { name: 'One category' }).click()
  await start.getByLabel('Category').selectOption('laptop')
  await start.getByLabel(/^Title/).fill(`E2E laptop check ${stamp()}`)
  await start.getByRole('button', { name: 'Start the audit' }).click()

  // The run: every laptop is a line, nothing is checked yet.
  await expect(page.getByRole('progressbar', { name: 'Audit progress' })).toBeVisible()
  await expect(page.getByText(/Nothing about an asset changes/).first()).toBeVisible()
  await page.getByRole('button', { name: `Mark ${S.tag} found` }).click()
  await expect(page.getByText(/Marked 1 asset found/)).toBeVisible()
  await page.getByRole('button', { name: 'Mark AST-LAP-003 not found' }).click()
  await expect(page.getByText(/Marked 1 asset not found/)).toBeVisible()
  // A filter and a batch: choose two not-checked lines, mark them damaged with a note.
  await page.getByRole('radio', { name: /^Not checked/ }).click()
  await page.getByRole('checkbox', { name: 'Choose AST-LAP-005' }).check()
  await page.getByRole('button', { name: 'Other marks…' }).click()
  const mark = page.getByRole('dialog', { name: 'Other marks' })
  await mark.getByRole('radio', { name: 'Damaged' }).click()
  await mark.getByRole('button', { name: 'Save the mark' }).click()
  await expect(mark.getByText('Say what is wrong')).toBeVisible()
  await mark.getByLabel('What is wrong?').fill('Cracked corner')
  await mark.getByRole('button', { name: 'Save the mark' }).click()
  await expect(mark).toBeHidden()

  // Close: two explicit choices, both off.
  await page.getByRole('button', { name: 'Close the audit' }).first().click()
  const close = page.getByRole('dialog', { name: 'Close the audit' })
  const missing = close.getByRole('checkbox', { name: 'Mark the missing ones as missing' })
  const found = close.getByRole('checkbox', { name: 'Bring back the found ones' })
  await expect(missing).not.toBeChecked()
  await expect(found).not.toBeChecked()
  await expect(close.getByText(/Neither box is ticked/)).toBeVisible()
  await missing.check()
  await close.getByRole('button', { name: 'Close the audit' }).click()

  // What closing changed, in words.
  const outcome = page.getByRole('heading', { name: 'What closing changed' })
  await expect(outcome).toBeVisible()
  await expect(page.getByText(/Marked missing \(1\):/)).toBeVisible()
  await expect(page.getByText(/AST-LAP-003/).first()).toBeVisible()
  await expect(page.getByText('Closed', { exact: true }).first()).toBeVisible()

  // Back to the list, then the employee reconciliation: fetched only when asked for, and the page says the look is recorded.
  await page.getByRole('button', { name: 'All audits' }).click()
  await expect(page.getByText('Closed').first()).toBeVisible()
  await page.getByRole('tab', { name: 'Employee reconciliation' }).click()
  let looked = false
  page.on('request', (r) => { if (r.url().includes('/hrms/assets/reconcile')) looked = true })
  await page.getByLabel('Search for the employee', { exact: true }).fill('tech@demo.local')
  await page.getByRole('button', { name: /Murugan K/ }).click()
  expect(looked).toBe(false)
  await page.getByRole('button', { name: 'List what they hold' }).click()
  await expect(page.getByText('AST-LAP-001').first()).toBeVisible()
  await expect(page.getByText(/This look has been recorded/)).toBeVisible()
})

test('the dashboard counts equal the lists, the warranty tab and the estimate labels', async ({ page, problems }) => {
  void problems
  await signIn(page, 'hr@demo.local')
  await page.goto('/hrms/assets')
  await expect(page.getByRole('heading', { name: 'Asset Dashboard', level: 1 })).toBeVisible()
  const tiles = page.getByRole('group', { name: 'Asset counts' })
  const tile = async (label: string) => Number((await tiles.getByRole('link').filter({ has: page.locator('span', { hasText: new RegExp(`^${label}$`) }) }).locator('b').innerText()).trim())
  const dash: Record<string, number> = {}
  for (const l of ['Total assets', 'Assigned', 'Available', 'Under repair', 'Missing', 'Quarantine', 'Retired']) dash[l] = await tile(l)
  expect(dash['Total assets']).toBeGreaterThan(10)
  // Warranty ending soon and returns overdue come from the data too.
  expect(await tile('Warranty ending soon')).toBeGreaterThan(0)
  expect(await tile('Returns overdue')).toBeGreaterThan(0)
  await expect(page.getByRole('heading', { name: 'Needs attention' })).toBeVisible()

  await page.goto('/hrms/assets/inventory')
  const chip = async (name: string) => {
    const text = await page.getByRole('radio', { name: new RegExp(`^${name} \\(\\d+\\)$`) }).innerText()
    return Number(/\((\d+)\)/.exec(text)![1])
  }
  expect(await chip('All')).toBe(dash['Total assets'])
  expect(await chip('Assigned')).toBe(dash['Assigned'])
  expect(await chip('Available')).toBe(dash['Available'])
  expect(await chip('Under repair')).toBe(dash['Under repair'])
  expect(await chip('Missing')).toBe(dash['Missing'])
  expect(await chip('Quarantine')).toBe(dash['Quarantine'])
  expect(await chip('Retired')).toBe(dash['Retired'])
  // The audit marked AST-LAP-003 missing, so the count moved with it.
  expect(dash['Missing']).toBeGreaterThanOrEqual(2)

  // A tile opens the list behind it.
  await page.goto('/hrms/assets')
  await page.getByRole('group', { name: 'Asset counts' }).getByRole('link').filter({ hasText: /^\d+Missing$/ }).click()
  await expect(page).toHaveURL(/\/hrms\/assets\/inventory\?status=missing/)
  await expect(row(page, 'AST-LAP-003')).toBeVisible()

  // The warranty tab: the asset with a warranty 40 days out, in the company's own alert window, and the words about the bell.
  await page.goto('/hrms/assets')
  await page.getByRole('tab', { name: 'Warranty' }).click()
  await expect(page.getByText(/inside the app/).first()).toBeVisible()
  await expect(page.getByText(/Nothing is sent by email, SMS or WhatsApp/).first()).toBeVisible()
  await expect(row(page, S.tag)).toBeVisible()
  await expect(row(page, 'AST-LAP-005')).toBeVisible()

  // The replacement plan gives its reasons in words, and says it is an estimate.
  await page.getByRole('tab', { name: 'Replacement plan' }).click()
  await expect(page.getByText('Estimate', { exact: true }).first()).toBeVisible()
  await expect(page.getByText(/Past its useful life|In poor condition|Repaired many times|Repairs cost a lot/).first()).toBeVisible()

  // The book value is an ESTIMATE on the tab, in the totals and in the table.
  await page.getByRole('tab', { name: 'Book value (estimate)' }).click()
  await expect(page.getByText('Estimate', { exact: true }).first()).toBeVisible()
  await expect(page.getByText(/not posted to the accounts/).first()).toBeVisible()
  await expect(page.getByRole('columnheader', { name: 'Estimated book value' }).first()).toBeVisible()
  await expect(page.getByRole('group', { name: 'Estimated totals' })).toContainText('Estimated book value')
  await expect(page.getByText(/never an amount to recover from anyone/)).toBeVisible()

  // The condition report and the settings panel.
  await page.getByRole('tab', { name: 'Condition report' }).click()
  await expect(page.getByRole('group', { name: 'Assets by condition' })).toBeVisible()
  await page.getByRole('tab', { name: 'Settings' }).click()
  await expect(page.getByText(/generic/).first()).toBeVisible()
  await expect(page.getByText(/adviser/).first()).toBeVisible()
  await expect(page.getByRole('button', { name: 'Save the settings' })).toBeDisabled()
  await page.getByLabel('Salvage value, percent of the purchase value').fill('7')
  await expect(page.getByRole('button', { name: 'Save the settings' })).toBeEnabled()
  await page.getByRole('button', { name: 'Save the settings' }).click()
  await expect(page.getByText('Asset settings saved')).toBeVisible()
  await expect(page.getByText('Set by the company').first()).toBeVisible()
})

test('a notice link opens the right page, the landing page and the employee page carry asset figures', async ({ page, problems }) => {
  void problems
  await signIn(page, 'hr@demo.local')
  // A link from a notice keeps the id (checked first) and lands on the page that shows it.
  await page.goto(`/hrms/assets?asset=${S.assetId}`)
  await expect(page).toHaveURL(new RegExp(`/hrms/assets/inventory\\?open=${S.assetId}`))
  await expect(page.getByRole('dialog', { name: new RegExp(S.tag) })).toBeVisible()
  await page.goto(`/hrms/assets?assignment=${S.assignmentId}`)
  await expect(page).toHaveURL(new RegExp(`/hrms/assets/returns\\?open=${S.assignmentId}`))
  await expect(page.getByRole('dialog', { name: new RegExp(S.tag) })).toBeVisible()
  // Something that is not an id goes nowhere.
  await page.goto('/hrms/assets?asset=not-an-id')
  await expect(page).toHaveURL(/\/hrms\/assets\?asset=not-an-id/)
  await expect(page.getByRole('heading', { name: 'Asset Dashboard', level: 1 })).toBeVisible()

  // The landing page has an asset card built from the asset dashboard.
  await page.goto('/hrms')
  const card = page.getByRole('link', { name: 'Asset Management: open' })
  await expect(card).toBeVisible()
  await expect(card).toContainText('With employees')
  await expect(card).toContainText('Warranty ending soon')

  // Murugan's page lists what he holds.
  await page.goto('/hrms/employees')
  await page.getByLabel('Search the directory').fill('tech@demo.local')
  await page.getByRole('row').filter({ hasText: 'Murugan K' }).first().click()
  const assets = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Assets', exact: true }) })
  await expect(assets).toContainText('AST-LAP-001')
  await expect(assets).not.toContainText('Purchase value')
})

test('a manager cannot open any asset page, and the menu has no Asset Management heading', async ({ page, problems }) => {
  void problems
  await signIn(page, 'manager@demo.local')
  for (const [path] of PAGES) {
    await page.goto(path)
    await expect(page.getByText('This page is for HR only')).toBeVisible()
  }
  await expect(menu(page).getByRole('group', { name: 'Asset Management' })).toHaveCount(0)
  await expect(menu(page).getByRole('link', { name: 'Asset Inventory' })).toHaveCount(0)
  // The landing page is HR's too.
  await page.goto('/hrms')
  await expect(page.getByText('This page is for HR only')).toBeVisible()
})

test('Finance cannot open any asset page', async ({ page, problems }) => {
  void problems
  await signIn(page, 'finance@demo.local')
  for (const [path] of PAGES) {
    await page.goto(path)
    await expect(page.getByText('This page is for HR only')).toBeVisible()
  }
  await expect(menu(page).getByRole('link', { name: /Asset (Dashboard|Inventory|Assignment|Returns|Audit)/ })).toHaveCount(0)
})

test('a partner login is sent to its portal from every asset page', async ({ page, problems }) => {
  void problems
  await signIn(page, 'vendor@demo.local')
  await expect(page).toHaveURL(/\/portal/)
  for (const [path] of PAGES) {
    await page.goto(path)
    await expect(page).toHaveURL(/\/portal/)
  }
  await expect(page.getByRole('link', { name: /Asset (Dashboard|Inventory|Assignment|Returns|Audit)/ })).toHaveCount(0)
})

test('every asset page fits a phone, and its panels too', async ({ page, problems }) => {
  void problems
  await signIn(page, 'hr@demo.local')
  await page.setViewportSize({ width: 390, height: 844 })
  const fits = async (label: string) => {
    const [scroll, width] = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth])
    expect(scroll, `${label} is wider than the phone (${scroll} > ${width})`).toBeLessThanOrEqual(width)
  }
  for (const [path, title] of PAGES) {
    await page.goto(path)
    await expect(page.getByRole('heading', { name: title, level: 1 })).toBeVisible()
    await page.waitForLoadState('networkidle')
    await fits(title)
  }
  // The reports of the dashboard, and the panels of the register.
  for (const tab of ['Warranty', 'Replacement plan', 'Book value (estimate)', 'Condition report', 'Settings']) {
    await page.goto('/hrms/assets')
    await page.getByRole('tab', { name: tab }).click()
    await page.waitForLoadState('networkidle')
    await fits(`the ${tab} tab`)
  }
  await page.goto(`/hrms/assets/inventory?asset=${S.assetId}`)
  await expect(page.getByRole('dialog', { name: new RegExp(S.tag) })).toBeVisible()
  await fits('the asset panel')
  await page.goto(`/hrms/assets/assignments?assignment=${S.assignmentId}`)
  await expect(page.getByRole('dialog', { name: new RegExp(S.tag) })).toBeVisible()
  await fits('the assignment panel')
  await page.goto('/hrms/assets/audits')
  await page.getByRole('button', { name: 'Start an audit' }).first().click()
  await expect(page.getByRole('dialog', { name: 'Start an asset audit' })).toBeVisible()
  await fits('the audit dialog')
})

// ---------- Review of the screens: access, keyboard, phone, long text, double presses ----------

/** Elements of the page (or of one panel) whose text runs out of its own box, or whose box is past the right edge: a long word with no spaces. */
const spills = (page: Page, root?: string) =>
  page.evaluate((sel) => {
    const top = sel ? document.querySelector(sel) : document.querySelector('main')
    if (!top) return ['missing: ' + sel]
    const limit = sel ? top.getBoundingClientRect().right : document.documentElement.clientWidth
    const clipped = (el: Element) => {
      for (let e = el.parentElement; e && e !== top && e !== document.body; e = e.parentElement) {
        const o = getComputedStyle(e).overflowX
        if (o === 'auto' || o === 'hidden' || o === 'scroll' || o === 'clip') return true
      }
      return false
    }
    const found: string[] = []
    for (const el of Array.from(top.querySelectorAll('*'))) {
      const r = el.getBoundingClientRect()
      if (r.width === 0 || clipped(el)) continue
      const box = r.right > limit + 1
      const spill = getComputedStyle(el).overflowX === 'visible' && el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0 && r.left + el.scrollWidth > limit + 1
      if (box || spill) found.push(`${el.tagName.toLowerCase()} "${(el.textContent || '').trim().slice(0, 24)}"`)
    }
    return found
  }, root)

test('the person boxes ask for nothing until they are used, and a choice made by keyboard keeps the focus', async ({ page, problems }) => {
  void problems
  await signIn(page, 'hr@demo.local')
  const asked: string[] = []
  page.on('request', (r) => { if (/\/api\/v1\/hrms\/employees\?/.test(r.url())) asked.push(r.url()) })
  for (const path of ['/hrms/assets/inventory', '/hrms/assets/assignments']) {
    await page.goto(path)
    await page.waitForLoadState('networkidle')
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  }
  expect(asked, 'the employee list is asked for only when a person box is used').toEqual([])
  await expect(page.getByText(/people found/)).toHaveCount(0)
  await page.getByLabel('Search for an employee to filter by').focus()
  await expect.poll(() => asked.length).toBeGreaterThan(0)

  // Choose an employee with the keyboard: the focus lands on the chip's button, and "change" returns it to the box.
  await page.goto(`/hrms/assets/inventory?asset=${S.assetId}`)
  await page.getByRole('dialog', { name: new RegExp(S.tag) }).getByRole('button', { name: 'Assign', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Assign an asset' })
  const box = dialog.getByLabel('Search for the employee who receives it', { exact: true })
  await box.fill('tech@demo.local')
  await expect(dialog.getByRole('button', { name: /Murugan K/ })).toBeVisible()
  await box.press('Tab')
  await expect(dialog.getByRole('button', { name: /Murugan K/ })).toBeFocused()
  await page.keyboard.press('Enter')
  const change = dialog.getByRole('button', { name: /^Change the person \(now Murugan K\)/ })
  await expect(change).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(box).toBeFocused()
  await page.keyboard.press('Escape')
})

test('a return cannot be recorded for an asset under repair, and an asset whose return is waiting cannot be sent to repair', async ({ page, problems }) => {
  void problems
  await signIn(page, 'hr@demo.local')
  await page.goto('/hrms/assets/returns')
  await page.getByLabel('Search the returns').fill('AST-LAP-004')
  const held = row(page, 'AST-LAP-004')
  await expect(held).toContainText('Under repair: finish the repair first')
  await expect(held.getByRole('button', { name: /cannot be recorded while the asset is under repair/ })).toBeDisabled()
  await held.click()
  const sheet = page.getByRole('dialog', { name: /AST-LAP-004/ })
  await expect(sheet.getByRole('button', { name: 'Record the return' })).toBeDisabled()
  await expect(sheet.getByText(/Complete or cancel the repair/)).toBeVisible()
  await page.keyboard.press('Escape')

  await page.goto('/hrms/assets/inventory')
  await page.getByLabel('Search the assets').fill('AST-ACS-001')
  await row(page, 'AST-ACS-001').click()
  const waiting = page.getByRole('dialog', { name: /AST-ACS-001/ })
  await expect(waiting.getByText(/A return of this asset is waiting for approval/)).toBeVisible()
  await expect(waiting.getByRole('button', { name: 'Raise a repair' })).toHaveCount(0)
  await page.keyboard.press('Escape')
  // An assigned asset with no return waiting still offers it.
  await page.getByLabel('Search the assets').fill('AST-LAP-002')
  await row(page, 'AST-LAP-002').click()
  await expect(page.getByRole('dialog', { name: /AST-LAP-002/ }).getByRole('button', { name: 'Raise a repair' })).toBeVisible()
})

test('on a phone every switch between views is 36 pixels high and the lists can be pressed', async ({ page, problems }) => {
  void problems
  await signIn(page, 'hr@demo.local')
  await page.setViewportSize({ width: 390, height: 844 })
  for (const [path, title] of PAGES) {
    await page.goto(path)
    await expect(page.getByRole('heading', { name: title, level: 1 })).toBeVisible()
    await page.waitForLoadState('networkidle')
    const small = await page.locator('main [role=radio], main [role=tab]').evaluateAll((els) => els.map((e) => [e.textContent, e.getBoundingClientRect().height] as const).filter(([, h]) => h > 0 && h < 35.9))
    expect(small, `${title}: options under 36 pixels`).toEqual([])
  }
  await page.goto('/hrms/assets?tab=settings')
  const wording = page.getByText('The standard wording', { exact: true })
  await expect(wording).toBeVisible()
  expect((await wording.boundingBox())!.height).toBeGreaterThanOrEqual(MIN_TAP)
  // The tags of the reconciliation list are buttons as tall as the others.
  await page.goto('/hrms/assets/audits?tab=reconcile')
  await page.getByLabel('Search for the employee', { exact: true }).fill('tech@demo.local')
  await page.getByRole('button', { name: /Murugan K/ }).click()
  await page.getByRole('button', { name: 'List what they hold' }).click()
  const tag = page.getByRole('button', { name: 'AST-LAP-001' }).first()
  await expect(tag).toBeVisible()
  expect((await tag.boundingBox())!.height).toBeGreaterThanOrEqual(MIN_TAP)
  // The asset block on an employee's page: its links are as tall as the rest.
  await page.goto(`/hrms/assets/assignments?assignment=${S.assignmentId}`)
  await page.getByRole('dialog', { name: new RegExp(S.tag) }).getByRole('link', { name: 'Open the employee' }).click()
  const block = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Assets', exact: true }) })
  const all = block.getByRole('link', { name: 'Open Asset Assignment' })
  await expect(all).toBeVisible()
  expect((await all.boundingBox())!.height).toBeGreaterThanOrEqual(MIN_TAP)
  const held = block.getByRole('link', { name: 'AST-LAP-001' }).first()
  await expect(held).toBeVisible()
  expect((await held.boundingBox())!.height).toBeGreaterThanOrEqual(MIN_TAP)
})

test('a link to one report of the dashboard brings it into view', async ({ page, problems }) => {
  void problems
  await signIn(page, 'hr@demo.local')
  await page.setViewportSize({ width: 1280, height: 560 })
  await page.goto('/hrms/assets')
  await expect(page.getByRole('heading', { name: 'Needs attention' })).toBeVisible()
  await expect(page.getByRole('tab', { name: 'Warranty' })).not.toBeInViewport()
  await page.getByRole('list', { name: 'Things that need attention' }).getByRole('link', { name: /ending soon/ }).click()
  await expect(page).toHaveURL(/tab=warranty/)
  await expect(page.getByRole('tab', { name: 'Warranty', selected: true })).toBeInViewport()
  // Opened from outside, the report is in view once the page has its counts.
  await page.goto('/hrms/assets?tab=plan')
  await expect(page.getByRole('tab', { name: 'Replacement plan', selected: true })).toBeInViewport()
  // A tab pressed where it is does not move the page.
  await page.getByRole('tab', { name: 'Condition report' }).click()
  await expect(page.getByRole('tab', { name: 'Condition report', selected: true })).toBeInViewport()
})

test('a link the browser would not open is taken off the page when it has run out', async ({ page, problems }) => {
  void problems
  await page.addInitScript(() => { window.open = () => null })
  await signIn(page, 'hr@demo.local')
  await page.route(/\/hrms\/assets\/assignments\/[a-f0-9]{24}\/handover\?stage=handover/, (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: { url: 'https://files.example.test/form.pdf', expiresInSeconds: 2 } }) })
      : route.fallback(),
  )
  await page.goto(`/hrms/assets/assignments?assignment=${S.assignmentId}`)
  const panel = page.getByRole('dialog', { name: new RegExp(S.tag) })
  await panel.getByRole('button', { name: 'Open the handover form (PDF)' }).click()
  const offered = panel.getByText('Your browser did not open a new tab')
  await expect(offered).toBeVisible()
  await expect(offered.locator('..').getByText('This link works for 1 minute.')).toBeVisible()
  await expect(offered).toBeHidden({ timeout: 8000 })
})

test('a press made twice at once sends one request: the form again, a mark, the close and the reconciliation', async ({ page, problems }) => {
  void problems
  await signIn(page, 'hr@demo.local')
  const sent = (method: string, re: RegExp) => {
    const n = { count: 0 }
    page.on('request', (r) => { if (r.method() === method && re.test(r.url())) n.count += 1 })
    return n
  }
  // The handover form made again.
  const forms = sent('POST', /\/hrms\/assets\/assignments\/[a-f0-9]{24}\/handover\?stage=handover$/)
  await page.goto(`/hrms/assets/assignments?assignment=${S.assignmentId}`)
  const panel = page.getByRole('dialog', { name: new RegExp(S.tag) })
  await panel.getByRole('button', { name: 'Make it again' }).first().dblclick()
  await expect(page.getByText(/The handover form was made again/)).toBeVisible()
  expect(forms.count).toBe(1)
  await page.keyboard.press('Escape')

  // An audit run: a mark, the keyboard focus that stays where it was, a batch, and the close.
  await page.goto('/hrms/assets/audits')
  await page.getByRole('button', { name: 'Start an audit' }).first().click()
  const start = page.getByRole('dialog', { name: 'Start an asset audit' })
  await start.getByRole('radio', { name: 'One category' }).click()
  await start.getByLabel('Category').selectOption('laptop')
  await start.getByLabel(/^Title/).fill(`E2E double press ${stamp()}`)
  await start.getByRole('button', { name: 'Start the audit' }).click()
  await expect(page.getByRole('progressbar', { name: 'Audit progress' })).toBeVisible()
  const marks = sent('PUT', /\/hrms\/assets\/audits\/[a-f0-9]{24}\/lines$/)
  await page.getByRole('button', { name: 'Mark AST-LAP-003 not found' }).dblclick()
  await expect(page.getByText(/Marked 1 asset not found/)).toBeVisible()
  expect(marks.count).toBe(1)
  // By keyboard the button that was pressed keeps the focus while it is saved, and after.
  const found = page.getByRole('button', { name: 'Mark AST-LAP-001 found' })
  await found.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByText(/Marked 1 asset found/)).toBeVisible()
  await expect(found).toBeFocused()
  // A batch from the toolbar: afterwards the focus is on the toolbar's first control, not lost to the page.
  await page.getByRole('checkbox', { name: 'Choose AST-LAP-002' }).check()
  await page.getByRole('checkbox', { name: 'Choose AST-LAP-004' }).check()
  const bar = page.getByRole('group', { name: 'Mark the chosen assets' })
  await bar.getByRole('button', { name: 'Found', exact: true }).focus()
  await page.keyboard.press('Enter')
  await expect(page.getByText(/Marked 2 assets found/)).toBeVisible()
  await expect(bar.getByRole('checkbox')).toBeFocused()
  // Closing twice at once closes once, and nothing is shown as an error.
  const closes = sent('POST', /\/hrms\/assets\/audits\/[a-f0-9]{24}\/close$/)
  await page.getByRole('button', { name: 'Close the audit' }).first().click()
  await page.getByRole('dialog', { name: 'Close the audit' }).getByRole('button', { name: 'Close the audit' }).dblclick()
  await expect(page.getByRole('heading', { name: 'What closing changed' })).toBeVisible()
  expect(closes.count).toBe(1)

  // The reconciliation is recorded each time it is made: two presses make one look.
  const looks = sent('GET', /\/hrms\/assets\/reconcile\?/)
  await page.getByRole('button', { name: 'All audits' }).click()
  await page.getByRole('tab', { name: 'Employee reconciliation' }).click()
  await page.getByLabel('Search for the employee', { exact: true }).fill('tech@demo.local')
  await page.getByRole('button', { name: /Murugan K/ }).click()
  await page.getByRole('button', { name: 'List what they hold' }).dblclick()
  await expect(page.getByText(/This look has been recorded/)).toBeVisible()
  expect(looks.count).toBe(1)
})

test('a long name with no spaces stays inside the phone screen, in the lists and in the panels', async ({ page, problems }) => {
  void problems
  await signIn(page, 'hr@demo.local')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/hrms/assets/inventory')
  await page.getByRole('button', { name: 'Register an asset' }).first().click()
  const dialog = page.getByRole('dialog', { name: 'Register an asset' })
  await dialog.getByLabel('Category').selectOption('laptop')
  await dialog.getByLabel('Brand').fill('B'.repeat(60))
  await dialog.getByLabel('Model').fill('M'.repeat(80))
  await dialog.getByLabel('Serial number or service tag').fill(`LONG-${stamp()}-${'S'.repeat(40)}`)
  await dialog.getByLabel('Location').fill('L'.repeat(100))
  await dialog.getByRole('button', { name: 'Register the asset' }).click()
  const sheet = page.getByRole('dialog', { name: /BBBBBBBB/ })
  await expect(sheet).toBeVisible()
  const longTag = (await sheet.getByRole('heading').first().innerText()).split(':')[0]
  expect(longTag).toMatch(/^AST-LAP-\d+$/)
  expect(await spills(page, '[role=dialog]'), 'the asset panel').toEqual([])
  await sheet.getByRole('button', { name: 'Assign', exact: true }).click()
  const assign = page.getByRole('dialog', { name: 'Assign an asset' })
  await assign.getByLabel('Search for the employee who receives it', { exact: true }).fill('tech@demo.local')
  await assign.getByRole('button', { name: /Murugan K/ }).click()
  expect(await spills(page, '[role=dialog]:last-of-type'), 'the assign dialog').toEqual([])
  await assign.getByRole('button', { name: 'Assign the asset' }).click()
  await expect(page.getByText(/Assigned .* to Murugan K/)).toBeVisible()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')

  for (const path of ['/hrms/assets/inventory', '/hrms/assets/assignments', '/hrms/assets/returns']) {
    await page.goto(path)
    await page.waitForLoadState('networkidle')
    await expect(page.getByRole('list').filter({ hasText: /BBBBBBBB/ }).first()).toBeVisible()
    expect(await spills(page), path).toEqual([])
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${path} is wider than the phone`).toBe(true)
  }
  // Its assignment panel.
  await page.getByRole('button', { name: new RegExp(`^${longTag} with Murugan K: open`) }).click()
  const panel = page.getByRole('dialog').first()
  await expect(panel).toBeVisible()
  expect(await spills(page, '[role=dialog]'), 'the assignment panel').toEqual([])
})
