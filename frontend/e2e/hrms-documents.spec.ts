import type { Browser, BrowserContext, Page } from '@playwright/test'
import { test, expect, signIn } from './fixtures'

/**
 * Human Resources, phase H3: the employee directory and profile, letter templates and settings, letters (generate, preview,
 * approve, release, revoke, versions, access log), scanned papers, the missing-documents report and payslip files.
 * HR (hr@demo.local) and the Super Admin (admin@demo.local) run everything; the manager and a partner login can open none of it.
 *
 * One story, in order, in one stack: the tests share what the earlier ones made (templates approved, a signatory named, a letter
 * made). Each person signs in once and keeps their browser. The demo company has no documents; every name written here carries
 * the run's stamp where a second run could clash.
 */

test.describe.configure({ mode: 'serial' })

const stamp = String(Date.now() % 100000)
const API = /\/api\/v1\//
/** The only refusals this story provokes on purpose: a duplicate code and a letter with a blank in it (409, 422). */
const EXPECTED = new Set([409, 422])

const menu = (page: Page) => page.getByRole('navigation', { name: 'Main' })
const sheetOf = (page: Page, name: string | RegExp) => page.getByRole('dialog', { name })
/** A small PDF: enough for the server to take it as one. */
const pdf = (label: string) =>
  Buffer.from(`%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>\nendobj\ntrailer\n<< /Root 1 0 R /Size 4 >>\n%%EOF\n% ${label}\n`)

/** What went wrong in this test: console errors, uncaught exceptions, 5xx, and any 4xx the story did not provoke. */
let problems: string[] = []
const refusals: number[] = []
/**
 * The API lets one address ask 600 times a minute, and a fast run spends it (every change in the company refreshes the badges of each page
 * that is open: about 170 requests for one test). The server says how many are left and when the minute ends; a test that would start
 * with little left waits for the new minute instead of failing with 429 in the middle of its story.
 */
const budget = { left: 600, resetAt: 0 }
function watch(page: Page) {
  page.on('response', (r) => {
    const h = r.headers()['ratelimit']
    if (!h || !API.test(r.url())) return
    const left = /remaining=(\d+)/.exec(h)
    const reset = /reset=(\d+)/.exec(h)
    if (left && reset) { budget.left = Number(left[1]); budget.resetAt = Date.now() + Number(reset[1]) * 1000 + 500 }
  })
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) problems.push(`console: ${m.text()}`) })
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
  page.on('response', (r) => {
    if (!API.test(r.url())) return
    const s = r.status()
    if (s >= 500) problems.push(`http ${s} ${r.request().method()} ${r.url()}`)
    else if (s >= 400) {
      refusals.push(s)
      if (!EXPECTED.has(s)) problems.push(`http ${s} ${r.request().method()} ${r.url()}`)
    }
  })
}

let hrCtx: BrowserContext
let adminCtx: BrowserContext
let hr: Page
let admin: Page
// What the story passes along.
const made: { karthikId?: string; karthikCode?: string; offerId?: string; anandId?: string; anandAppointmentId?: string; scanId?: string } = {}

async function person(browser: Browser, email: string) {
  const ctx = await browser.newContext()
  const page = await ctx.newPage()
  watch(page)
  await signIn(page, email)
  return { ctx, page }
}

test.beforeAll(async ({ browser }) => {
  ;({ ctx: hrCtx, page: hr } = await person(browser, 'hr@demo.local'))
  ;({ ctx: adminCtx, page: admin } = await person(browser, 'admin@demo.local'))
})
test.afterAll(async () => {
  await hrCtx?.close()
  await adminCtx?.close()
})
test.beforeEach(async () => {
  if (budget.left < 260 && budget.resetAt > Date.now()) {
    await new Promise((done) => setTimeout(done, budget.resetAt - Date.now()))
    budget.left = 600
  }
  problems = []
  refusals.length = 0
  test.setTimeout(150_000)
})
test.afterEach(() => {
  expect(problems, problems.join('\n')).toEqual([])
})

/**
 * Presses a button that opens a document in a new tab through the audited opener, and checks what the server answered: a link that
 * works for five minutes, never cached, and a file that really is a PDF. A tab is opened on the press (a pop-up blocker lets it through).
 */
async function opensPdf(page: Page, press: () => Promise<void>, expectPreview?: boolean) {
  const asked = page.waitForResponse((r) => /\/hrms\/documents\/[0-9a-f]{24}\/open/.test(r.url()))
  const [tab] = await Promise.all([page.waitForEvent('popup'), press()])
  const r = await asked
  expect(r.status()).toBe(200)
  expect(r.headers()['cache-control'] || '').toMatch(/no-store/)
  const body = (await r.json()).data as { url: string; expiresInSeconds: number; document: { preview: boolean } }
  expect(body.expiresInSeconds).toBeGreaterThan(0)
  expect(body.expiresInSeconds).toBeLessThanOrEqual(300)
  if (expectPreview !== undefined) expect(body.document.preview).toBe(expectPreview)
  const file = await page.request.get(new URL(body.url, page.url()).href)
  expect(file.status()).toBe(200)
  expect((await file.body()).subarray(0, 5).toString()).toBe('%PDF-')
  await tab.close().catch(() => undefined)
  return body
}

/** Closes whatever dialog or panel is open, one Escape at a time (a key pressed while a confirmation is still closing is lost). */
async function closeAll(page: Page) {
  await expect(async () => {
    if ((await page.getByRole('dialog').count()) === 0) return
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 1500 })
  }).toPass({ timeout: 15_000 })
}

/** A browser that is done for now rests on a blank page: an open page would refetch its lists at every change in the company, and the server limits how often one address may ask. */
async function parked(page: Page) {
  await page.goto('about:blank')
}

/** Picks one person in an "employee" search box. */
async function pick(scope: ReturnType<Page['locator']>, name: string) {
  await scope.getByRole('textbox', { name: /Search for the employee/ }).fill(name.split(' ')[0])
  await scope.getByRole('button', { name: new RegExp(name) }).first().click()
}

test('HR has the Employee Management group; the directory finds people and a profile edits the details HR owns', async () => {
  await hr.goto('/hrms')
  await expect(hr.getByRole('heading', { name: 'Human Resources', level: 1 })).toBeVisible()
  const group = menu(hr).getByRole('group', { name: 'Employee Management' })
  for (const name of ['Employee Directory', 'Employee Documents', 'Document Templates', 'Payslip Files']) await expect(group.getByRole('link', { name })).toBeVisible()

  await group.getByRole('link', { name: 'Employee Directory' }).click()
  await expect(hr).toHaveURL(/\/hrms\/employees$/)
  await expect(hr.getByRole('heading', { name: 'Employee Directory', level: 1 })).toBeVisible()
  await hr.getByLabel('Search the directory').fill('Karthik')
  const row = hr.getByRole('row', { name: /Karthik Raja/ })
  await expect(row).toBeVisible()
  await expect(hr.getByRole('row', { name: /Anand Kumar/ })).toHaveCount(0)
  // A directory row says how complete the papers are; it never shows pay.
  await expect(row).toContainText(/missing|Complete/)
  await expect(hr.locator('main')).not.toContainText(/₹/)
  let code = (await row.getByRole('cell').first().innerText()).trim()
  await row.click()
  await expect(hr).toHaveURL(/\/hrms\/employees\/[0-9a-f]{24}$/)
  made.karthikId = hr.url().split('/').pop()
  await expect(hr.getByRole('heading', { name: 'Karthik Raja', level: 1 })).toBeVisible()
  await expect(hr.getByRole('heading', { name: 'Document vault' })).toBeVisible()

  // Pay is behind a button: nothing is asked for until it is pressed, then exactly one recorded look.
  const looks: string[] = []
  hr.on('request', (r) => { if (r.url().includes('include=pay')) looks.push(r.url()) })
  await expect(hr.getByRole('button', { name: /Show salary and bank details/ })).toBeVisible()
  expect(looks).toHaveLength(0)
  await hr.getByRole('button', { name: /Show salary and bank details/ }).click()
  await expect(hr.getByRole('region', { name: 'Salary' })).toBeVisible()
  expect(looks).toHaveLength(1)
  expect(await hr.getByRole('region', { name: 'Bank' }).innerText()).not.toMatch(/\d{9,}/)
  await hr.getByRole('button', { name: 'Hide the pay details' }).click()
  await expect(hr.getByRole('button', { name: /Show salary and bank details/ })).toBeVisible()

  // The details HR owns: a department, and an employee code that nobody else has.
  const dept = hr.getByLabel('Department', { exact: true })
  const save = hr.getByRole('button', { name: 'Save the changes' })
  await expect(save).toBeDisabled()
  await dept.fill('Sales')
  if (code === '—') {
    code = `E2E-${stamp}`
    await hr.getByLabel('Employee code').fill(code)
  }
  if (await save.isEnabled()) {
    await save.click()
    await expect(hr.getByText('No unsaved changes')).toBeVisible()
  }
  made.karthikCode = code
  await expect(dept).toHaveValue('Sales')

  // Another person cannot take that code: the refusal names the person and sits beside the field.
  await hr.goto('/hrms/employees')
  await hr.getByLabel('Search the directory').fill('Vignesh')
  await hr.getByRole('row', { name: /Vignesh Ravi/ }).click()
  await expect(hr.getByRole('heading', { name: 'Vignesh Ravi', level: 1 })).toBeVisible()
  await hr.getByLabel('Employee code').fill(code)
  await hr.getByRole('button', { name: 'Save the changes' }).click()
  await expect(hr.getByText(new RegExp(`is already used by Karthik Raja`))).toBeVisible()
  expect(refusals).toContain(409)
  await hr.getByRole('button', { name: 'Undo my edits' }).click()

  // The directory's filters: the department Karthik now has is offered, and picks him out.
  await hr.goto('/hrms/employees')
  await hr.getByLabel('Department', { exact: true }).selectOption('Sales')
  await expect(hr.getByRole('row', { name: /Karthik Raja/ })).toBeVisible()
  await expect(hr.getByRole('row', { name: /Vignesh Ravi/ })).toHaveCount(0)

  // Both recorded looks and changes are in the audit history.
  await hr.goto('/hrms/audit')
  await hr.getByLabel('Search the history').fill('Karthik Raja')
  await expect(hr.getByText(/Viewed the salary and bank details of Karthik Raja/).first()).toBeVisible()
  await expect(hr.getByText(/Changed the HR details of Karthik Raja/).first()).toBeVisible()
})

test('templates: install the standard set, edit with the live check, approve; the letter settings name who signs', async () => {
  await hr.goto('/hrms/templates')
  await expect(hr.getByRole('heading', { name: 'Document Templates', level: 1 })).toBeVisible()
  await hr.getByRole('button', { name: 'Install the standard set' }).first().click()
  const ask = sheetOf(hr, 'Install the standard set of letter templates?')
  await expect(ask).toContainText('not legal advice')
  await ask.getByRole('button', { name: 'Install the drafts' }).click()
  await expect(hr.getByText(/standard templates? added as drafts|Nothing was added/).first()).toBeVisible()
  const offers = hr.getByRole('list', { name: 'Offer letter templates' })
  await expect(offers).toBeVisible()

  // The offer letter: approve the standard text (after the warning), then edit it.
  await offers.getByRole('button').first().click()
  const editor = sheetOf(hr, /./).filter({ has: hr.getByRole('form', { name: 'Template' }) })
  await expect(editor.getByRole('list', { name: 'Allowed placeholders' }).getByRole('button', { name: /Insert Employee name \{\{employee_name\}\}/ })).toBeVisible()
  await expect(editor.getByRole('textbox', { name: 'The letter', exact: true })).toBeVisible()
  const approveBtn = editor.getByRole('button', { name: /^Approve version \d+/ })
  if (await approveBtn.isVisible()) {
    await approveBtn.click()
    const sure = sheetOf(hr, /^Approve “/)
    await expect(sure).toContainText('not legal advice')
    await sure.getByRole('button', { name: 'Approve', exact: true }).click()
  }
  await expect(editor.getByText('Letters are made from this version')).toBeVisible()

  // A placeholder the server does not know is flagged as it is typed, and refused when it is saved.
  const body = editor.getByRole('textbox', { name: 'The letter', exact: true })
  const original = await body.inputValue()
  await body.fill(`${original}\n\nRef: {{foo_bar}}`)
  await expect(editor.getByRole('alert').filter({ hasText: 'not allowed' })).toContainText('foo_bar')
  await editor.getByRole('button', { name: /^Save as a new version/ }).click()
  await expect(editor.getByText('The server refused it')).toBeVisible()
  expect(refusals).toContain(422)

  // A good edit is a new version and puts the template back to draft until it is approved again.
  await body.fill(`${original}\n\nIssued by {{company_name}}.`)
  await expect(editor.getByText('Every placeholder in this text is allowed.')).toBeVisible()
  await editor.getByRole('button', { name: /^Save as a new version/ }).click()
  await expect(editor.getByText('It makes no letters until it is approved.')).toBeVisible()
  await editor.getByRole('button', { name: /^Approve version 2/ }).click()
  await sheetOf(hr, /^Approve “/).getByRole('button', { name: 'Approve', exact: true }).click()
  await expect(editor.getByText('Letters are made from this version')).toBeVisible()
  await expect(editor.getByText(/Earlier versions \(\d+\)/)).toBeVisible()

  // The extra-value inserter adds a placeholder HR types each time.
  await editor.getByLabel('Name of a value to type when the letter is made').fill('last_working_day')
  await editor.getByRole('button', { name: 'Insert it' }).click()
  await expect(body).toHaveValue(/\{\{extra\.last_working_day\}\}/)
  // The inserted value is not saved, so closing asks first: "Keep writing" leaves the letter as typed, "Throw it away" closes it.
  await hr.keyboard.press('Escape')
  const discard = sheetOf(hr, 'Throw away what you wrote?')
  await expect(discard).toBeVisible()
  await discard.getByRole('button', { name: 'Keep writing' }).click()
  await expect(discard).toBeHidden()
  await expect(editor).toBeVisible()
  await expect(body).toHaveValue(/\{\{extra\.last_working_day\}\}/)
  await hr.keyboard.press('Escape')
  await expect(discard).toBeVisible()
  await discard.getByRole('button', { name: 'Throw it away' }).click()
  await expect(editor).toBeHidden()
  await expect(hr.getByRole('list', { name: 'Offer letter templates' }).getByRole('button').first()).toContainText('Approved')

  // Approve the appointment letter and the others HR will use next (they are standard drafts).
  for (const type of ['Appointment letter', 'Relieving letter']) {
    const list = hr.getByRole('list', { name: `${type} templates` })
    await list.getByRole('button').first().click()
    const ed = sheetOf(hr, /./).filter({ has: hr.getByRole('form', { name: 'Template' }) })
    await expect(ed.getByRole('textbox', { name: 'The letter', exact: true })).toBeVisible()
    const approve = ed.getByRole('button', { name: /^Approve version \d+/ })
    if (await approve.isVisible()) {
      await approve.click()
      await sheetOf(hr, /^Approve “/).getByRole('button', { name: 'Approve', exact: true }).click()
    }
    await expect(ed.getByText('Letters are made from this version')).toBeVisible()
    await closeAll(hr)
  }

  // Letter settings: who signs. Until it is set no letter can be made, and the server says so (409) with a way to the settings.
  await hr.getByRole('tab', { name: 'Letter settings' }).click()
  await expect(hr).toHaveURL(/tab=settings/)
  const signer = hr.getByLabel('Signatory name')
  await expect(signer).toBeVisible()
  if (!(await signer.inputValue())) {
    await expect(hr.getByText('No letters can be made yet')).toBeVisible()
    await hr.goto('/hrms/documents')
    await hr.getByRole('button', { name: 'Generate a letter' }).first().click()
    const ask = sheetOf(hr, 'Generate a letter')
    await pick(ask, 'Karthik Raja')
    await ask.getByLabel('Letter type').selectOption({ label: 'Offer letter' })
    await ask.getByRole('button', { name: 'Make the draft' }).click()
    await expect(ask.getByText('Say who signs the letters first')).toBeVisible()
    expect(refusals).toContain(409)
    await ask.getByRole('link', { name: 'Open the letter settings' }).click()
    await expect(hr).toHaveURL(/tab=settings/)
  }
  await hr.getByLabel('Signatory name').fill('Harini Gopal')
  await hr.getByLabel('Signatory title').fill('HR Manager')
  await expect(hr.getByText(/The next one looks like [A-Z]+\/\d{4}\/\d{4}/).first()).toBeVisible()
  await hr.getByRole('button', { name: 'Save the letter settings' }).click()
  await expect(hr.getByText('No letters can be made yet')).toHaveCount(0)
  await hr.reload()
  await expect(hr.getByLabel('Signatory name')).toHaveValue('Harini Gopal')
})

test('a letter: generate, preview, another person approves, release says what happened, versions, access log, revoke', async () => {
  await hr.goto('/hrms/documents')
  await expect(hr.getByRole('heading', { name: 'Employee Documents', level: 1 })).toBeVisible()
  await hr.getByRole('button', { name: 'Generate a letter' }).first().click()
  const dlg = sheetOf(hr, 'Generate a letter')
  await pick(dlg, 'Karthik Raja')
  await dlg.getByLabel('Letter type').selectOption({ label: 'Offer letter' })
  await expect(dlg.getByText(/Made from the approved template/)).toBeVisible()
  const made_ = hr.waitForResponse((r) => r.url().endsWith('/hrms/documents/generate') && r.request().method() === 'POST')
  await dlg.getByRole('button', { name: 'Make the draft' }).click()
  const res = await made_
  // A blank in the letter would be refused with the list of what is missing (422); say so plainly instead of guessing.
  expect(res.status(), `The offer letter was refused: ${await res.text()}`).toBe(201)
  made.offerId = ((await res.json()).data as { id: string }).id

  const sheet = sheetOf(hr, 'Offer letter')
  await expect(sheet.getByText('Draft', { exact: true }).first()).toBeVisible()
  await expect(sheet.getByText(/^OFR\/\d{4}\/\d{4}$/)).toBeVisible()
  // HR made it, so HR cannot approve it: the button is not offered and the page says who can.
  await expect(sheet.getByRole('button', { name: 'Approve', exact: true })).toHaveCount(0)
  await expect(sheet.getByText('Another person approves this')).toBeVisible()
  await opensPdf(hr, () => sheet.getByRole('button', { name: 'Preview (watermarked draft)' }).click(), true)

  // The Super Admin, a different person, approves it.
  await admin.goto(`/hrms/documents?doc=${made.offerId}`)
  const asAdmin = sheetOf(admin, 'Offer letter')
  await expect(asAdmin.getByRole('button', { name: 'Approve', exact: true })).toBeVisible()
  await expect(asAdmin.getByText('Another person approves this')).toHaveCount(0)
  await asAdmin.getByRole('button', { name: 'Approve', exact: true }).click()
  await sheetOf(admin, /^Approve “/).getByRole('button', { name: 'Approve', exact: true }).click()
  await expect(asAdmin.getByText('Approved', { exact: true }).first()).toBeVisible()
  await expect(asAdmin.getByRole('button', { name: 'Release' })).toBeVisible()
  await parked(admin)

  // HR releases it and asks for the email: the answer is what really happened, and releasing does not show the employee anything.
  await hr.goto(`/hrms/documents?doc=${made.offerId}`)
  await expect(sheet.getByRole('button', { name: 'Release' })).toBeVisible()
  await sheet.getByRole('button', { name: 'Release' }).click()
  const rel = sheetOf(hr, /^Release “/)
  await expect(rel).toContainText('HR hands it over: print it or send it')
  await rel.getByLabel('Also email the PDF to the employee').check()
  const released = hr.waitForResponse((r) => /\/release$/.test(r.url()) && r.request().method() === 'POST')
  await rel.getByRole('button', { name: 'Release', exact: true }).click()
  const out = (await (await released).json()).data as { email: { requested: boolean; delivered: boolean; attached: boolean; status: string }; notified: boolean }
  expect(out.email.requested).toBe(true)
  const said = hr.getByRole('status').filter({ hasText: 'Releasing does not show the document to the employee' })
  await expect(said).toBeVisible()
  if (out.email.delivered) await expect(said).toContainText(/was emailed/)
  else {
    await expect(said).not.toContainText(/was emailed to the employee/)
    await expect(said).toContainText(out.email.status === 'mail not configured' ? /nothing was emailed/ : /not delivered/)
  }
  await expect(said).toContainText(out.notified ? /told in the app/ : /could not be told/)

  // Versions open through the audited opener, and the access log shows who did what.
  await sheet.getByRole('tab', { name: /^Versions/ }).click()
  await opensPdf(hr, () => sheet.getByRole('button', { name: 'Open version 1 in a new tab' }).click(), false)
  await sheet.getByRole('tab', { name: 'Access log' }).click()
  const log = sheet.getByRole('list', { name: 'Access log' })
  for (const what of ['Made', 'Approved', 'Released', 'Opened']) await expect(log.getByText(what, { exact: true }).first()).toBeVisible()
  await expect(log).toContainText('Harini Gopal')

  // Make it again: a new version, back to draft. Then revoke it with a reason; the record stays and nothing more can be done.
  await sheet.getByRole('tab', { name: 'Details' }).click()
  await sheet.getByRole('button', { name: 'Make it again' }).click()
  const again = sheetOf(hr, /^Make “/)
  await again.getByRole('button', { name: 'Make a new version' }).click()
  await expect(sheet.getByText('Version 2').first()).toBeVisible()
  await expect(sheet.getByText('Draft', { exact: true }).first()).toBeVisible()
  await sheet.getByRole('button', { name: 'Revoke' }).click()
  const why = sheetOf(hr, /^Revoke “/)
  await expect(why.getByRole('button', { name: 'Revoke', exact: true })).toBeDisabled()
  await why.getByLabel('Why is it revoked?').fill('The offer was withdrawn before it was signed')
  await why.getByRole('button', { name: 'Revoke', exact: true }).click()
  await expect(sheet.getByText('The offer was withdrawn before it was signed')).toBeVisible()
  await expect(sheet.getByRole('button', { name: 'Make it again' })).toHaveCount(0)
  await sheet.getByRole('tab', { name: /^Versions/ }).click()
  await expect(sheet.getByRole('list', { name: 'Versions' }).getByRole('listitem')).toHaveCount(2)
  await closeAll(hr)

  // The list finds it under Revoked.
  await hr.getByRole('radio', { name: /^Revoked/ }).click()
  await expect(hr.getByRole('row', { name: /Offer letter.*Karthik Raja/ })).toBeVisible()
})

test('a letter that would print a blank is refused with a checklist; the person puts it right and the letter is made; the Super Admin may approve their own', async () => {
  await hr.goto('/hrms/employees')
  await hr.getByLabel('Search the directory').fill('Anand')
  await hr.getByRole('row', { name: /Anand Kumar/ }).click()
  await expect(hr.getByRole('heading', { name: 'Anand Kumar', level: 1 })).toBeVisible()
  made.anandId = hr.url().split('/').pop()

  const required = hr.getByRole('region', { name: 'Required documents' })
  await expect(required.getByText('Appointment letter')).toBeVisible()
  await hr.getByRole('button', { name: 'Generate the appointment letter' }).click()
  const dlg = sheetOf(hr, 'Generate a letter')
  // The person and the kind of letter are already chosen.
  await expect(dlg.getByLabel('Letter type')).toHaveValue('appointment_letter')
  await expect(dlg).toContainText('Anand Kumar')
  const first = hr.waitForResponse((r) => r.url().endsWith('/hrms/documents/generate'))
  await dlg.getByRole('button', { name: 'Make the draft' }).click()
  const r1 = await first
  const blank = r1.status() === 422
  if (blank) {
    const list = dlg.getByRole('list', { name: 'What is missing' })
    await expect(dlg.getByText('This letter cannot be made yet').first()).toBeVisible()
    await expect(list.getByText('Department')).toBeVisible()
    expect(refusals).toContain(422)
    await dlg.getByRole('button', { name: 'Close this and fill it in below' }).first().click()
    await expect(dlg).toBeHidden()
    // Fill in what the checklist named (a department; a code or a joining date if those were missing too).
    await hr.getByLabel('Department', { exact: true }).fill('Service')
    const code = hr.getByLabel('Employee code')
    if (!(await code.inputValue())) await code.fill(`E2E-A-${stamp}`)
    const joined = hr.getByLabel('Joining date')
    if (!(await joined.inputValue())) await joined.fill('2024-04-01')
    await hr.getByRole('button', { name: 'Save the changes' }).click()
    await expect(hr.getByText('No unsaved changes')).toBeVisible()
    await hr.getByRole('button', { name: 'Generate the appointment letter' }).click()
    const again = sheetOf(hr, 'Generate a letter')
    const second = hr.waitForResponse((r) => r.url().endsWith('/hrms/documents/generate'))
    await again.getByRole('button', { name: 'Make the draft' }).click()
    const r2 = await second
    expect(r2.status(), `The appointment letter was refused again: ${await r2.text()}`).toBe(201)
    made.anandAppointmentId = ((await r2.json()).data as { id: string }).id
  } else {
    expect(r1.status(), `The appointment letter was refused: ${await r1.text()}`).toBe(201)
    made.anandAppointmentId = ((await r1.json()).data as { id: string }).id
  }
  const sheet = sheetOf(hr, 'Appointment letter')
  await expect(sheet.getByText('Another person approves this')).toBeVisible()
  await closeAll(hr)
  await expect(required.getByText('Draft waiting for approval')).toBeVisible()

  // The Super Admin makes it again (so the Super Admin made this version) and may still approve it.
  await admin.goto(`/hrms/documents?doc=${made.anandAppointmentId}`)
  const asAdmin = sheetOf(admin, 'Appointment letter')
  await asAdmin.getByRole('button', { name: 'Make it again' }).click()
  await sheetOf(admin, /^Make “/).getByRole('button', { name: 'Make a new version' }).click()
  await expect(asAdmin.getByText('Version 2').first()).toBeVisible()
  await expect(asAdmin.getByText('Another person approves this')).toHaveCount(0)
  await asAdmin.getByRole('button', { name: 'Approve', exact: true }).click()
  await sheetOf(admin, /^Approve “/).getByRole('button', { name: 'Approve', exact: true }).click()
  await expect(asAdmin.getByRole('button', { name: 'Release' })).toBeVisible()
  await closeAll(admin)
  await parked(admin)

  // The vault now holds it: the required paper is held, not missing.
  await hr.reload()
  await expect(required.getByText('Appointment letter')).toBeVisible()
  await expect(hr.getByRole('region', { name: 'Required documents' }).getByRole('button', { name: 'Open the appointment letter' })).toBeVisible()
})

test('a scanned paper: a wrong file is refused, a PDF is filed with a past last day, a newer scan makes a second version; the missing report offers each person the papers they lack', async () => {
  await hr.goto('/hrms/documents')
  await hr.getByRole('button', { name: 'Upload a scanned paper' }).first().click()
  const dlg = sheetOf(hr, 'Upload a scanned paper')
  await pick(dlg, 'Vignesh Ravi')
  await dlg.getByLabel('What kind of paper is it?').selectOption({ label: 'Personal verification documents' })
  await dlg.getByLabel('Title', { exact: true }).fill(`Aadhaar card ${stamp}`)

  // Nothing is filed before a file has gone up; a file of the wrong kind is refused in words.
  await dlg.getByRole('button', { name: 'File the paper' }).click()
  await expect(dlg.getByText('Choose the scanned paper and wait for it to finish uploading')).toBeVisible()
  await dlg.locator('input[type=file]').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('not a scan') })
  await expect(dlg.getByText('notes.txt is not a PDF or a picture')).toBeVisible()
  await dlg.getByRole('button', { name: 'Dismiss notes.txt' }).click()

  await dlg.locator('input[type=file]').setInputFiles({ name: 'aadhaar.pdf', mimeType: 'application/pdf', buffer: pdf('aadhaar') })
  await expect(dlg.getByText(/· uploaded/)).toBeVisible()
  await dlg.getByLabel('Valid until (optional)').fill('2020-01-31')
  await expect(dlg.getByText(/has passed: the paper will show as expired/)).toBeVisible()
  const filed = hr.waitForResponse((r) => r.url().endsWith('/hrms/documents') && r.request().method() === 'POST')
  await dlg.getByRole('button', { name: 'File the paper' }).click()
  const res = await filed
  expect(res.status(), await res.text()).toBe(201)
  made.scanId = ((await res.json()).data as { id: string }).id

  const sheet = sheetOf(hr, `Aadhaar card ${stamp}`)
  await expect(sheet.getByText('Expired', { exact: true })).toBeVisible()
  await opensPdf(hr, () => sheet.getByRole('button', { name: 'Open the file' }).click())

  // A newer scan is a second version; the first still opens.
  await sheet.getByRole('button', { name: 'Add a newer scan' }).click()
  const more = sheetOf(hr, /^Add a newer scan to/)
  await more.locator('input[type=file]').setInputFiles({ name: 'aadhaar-new.pdf', mimeType: 'application/pdf', buffer: pdf('aadhaar new') })
  await expect(more.getByText(/· uploaded/)).toBeVisible()
  await more.getByRole('button', { name: 'Add the scan' }).click()
  await expect(sheet.getByRole('tab', { name: 'Versions (2)' })).toBeVisible()
  await expect(sheet.getByRole('list', { name: 'Versions' }).getByRole('listitem')).toHaveCount(2)
  await opensPdf(hr, () => sheet.getByRole('button', { name: 'Open version 1 in a new tab' }).click())
  await closeAll(hr)

  // The list's "Valid until" filter finds the expired paper.
  await hr.getByLabel('Valid until', { exact: true }).selectOption('expired')
  await expect(hr.getByRole('row', { name: new RegExp(`Aadhaar card ${stamp}`) })).toBeVisible()
  await hr.getByLabel('Valid until', { exact: true }).selectOption('')

  // The missing report: Karthik's offer letter was revoked, so it does not count; the buttons start the dialogs with him and the paper chosen.
  await hr.getByRole('tab', { name: 'Missing documents' }).click()
  await hr.getByLabel('Search the missing-documents report').fill('Karthik')
  await expect(hr.getByText(/Required of every employee:/)).toBeVisible()
  await hr.getByRole('button', { name: 'Generate the offer letter for Karthik Raja' }).click()
  const g = sheetOf(hr, 'Generate a letter')
  await expect(g).toContainText('Karthik Raja')
  await expect(g.getByLabel('Letter type')).toHaveValue('offer_letter')
  await g.getByRole('button', { name: 'Cancel' }).click()
  await hr.getByRole('button', { name: 'Upload the offer letter for Karthik Raja' }).click()
  const u = sheetOf(hr, 'Upload a scanned paper')
  await expect(u).toContainText('Karthik Raja')
  await expect(u.getByLabel('What kind of paper is it?')).toHaveValue('offer_letter')
  await u.getByRole('button', { name: 'Cancel' }).click()
  await hr.getByLabel('Search the missing-documents report').fill('Vignesh')
  await expect(hr.getByRole('list', { name: 'What Vignesh Ravi is missing' })).not.toContainText('Personal verification documents')
})

test('payslip files: a month that is not finalised is refused in words; a finalised month makes one file each, the page shows no amounts, and a second press changes nothing', async () => {
  await hr.goto('/hrms/payslips')
  await expect(hr.getByRole('heading', { name: 'Payslip Files', level: 1 })).toBeVisible()
  const month = hr.getByLabel('Payroll month')

  // This month is not finalised.
  const options = await month.locator('option').allInnerTexts()
  await month.selectOption({ label: options[0] })
  await expect(hr.getByText(new RegExp(`Payroll for ${options[0]} is not finalised\\. Payslip files are made only from a finalised month`)).first()).toBeVisible()
  await expect(hr.getByRole('button', { name: 'Generate payslips' })).toBeDisabled()

  // Last month is finalised by the demo data.
  await month.selectOption({ label: options[1] })
  await expect(hr.getByRole('button', { name: 'Generate payslips' })).toBeEnabled()
  await expect(hr.getByRole('list', { name: `Payslips for ${options[1]}` })).toBeVisible()
  await hr.getByRole('button', { name: 'Generate payslips' }).click()
  const result = hr.getByRole('status').filter({ hasText: `Payslip files for ${options[1]}` })
  // One PDF per person, made one after another: a few seconds, longer on a busy machine.
  await expect(result).toBeVisible({ timeout: 90_000 })
  await expect(result).toContainText(/[1-9]\d* new payslip files?/)
  const rows = hr.getByRole('list', { name: `Payslips for ${options[1]}` }).getByRole('listitem')
  await expect(rows.first()).toContainText('Generated')
  // Every figure is on the PDF, none is on the page.
  await expect(hr.locator('main')).not.toContainText(/₹|\d,\d{2},\d{3}/)
  await opensPdf(hr, () => rows.first().getByRole('button', { name: /^Open the payslip of / }).click(), false)

  // The record of a payslip is a document like the others.
  await rows.first().getByRole('button', { name: /^Open the document record of / }).click()
  const sheet = sheetOf(hr, /Payslip/)
  await expect(sheet).toContainText('A payslip file made from a finalised payroll month')
  await expect(sheet.getByRole('button', { name: 'Make it again' })).toHaveCount(0)
  await closeAll(hr)

  // A second press makes nothing new.
  await hr.getByRole('button', { name: 'Generate payslips' }).click()
  await expect(hr.getByRole('status').filter({ hasText: /0 new payslip files?, 0 new versions?/ })).toBeVisible({ timeout: 30_000 })
})

test('the manager sees none of it, a partner login goes to its own portal', async ({ browser }) => {
  // The payslip run sent one live update per file; leave the HR page so its refetches do not eat the API's per-minute allowance.
  await parked(hr)
  const m = await person(browser, 'manager@demo.local')
  try {
    for (const path of ['/hrms/employees', `/hrms/employees/${made.karthikId}`, '/hrms/documents', '/hrms/templates', '/hrms/payslips']) {
      await m.page.goto(path)
      await expect(m.page.getByText('This page is for HR only')).toBeVisible()
    }
    // Their menu has no Employee Management group, and no page of it appears under Human Resources.
    await m.page.goto('/hrms/updates')
    await expect(menu(m.page).getByRole('group', { name: 'Employee Management' })).toHaveCount(0)
    await expect(menu(m.page).getByRole('link', { name: 'Employee Directory' })).toHaveCount(0)
    await expect(menu(m.page).getByRole('link', { name: 'Payslip Files' })).toHaveCount(0)
    expect(problems.filter((p) => !/^http 403/.test(p))).toEqual([])
    problems = []
  } finally {
    await m.ctx.close()
  }
  const v = await person(browser, 'vendor@demo.local')
  try {
    await v.page.goto('/hrms/documents')
    await expect(v.page).toHaveURL(/\/portal/, { timeout: 15_000 })
    await v.page.goto('/hrms/payslips')
    await expect(v.page).toHaveURL(/\/portal/, { timeout: 15_000 })
  } finally {
    await v.ctx.close()
  }
})

test('on a phone every page and panel fits the width', async () => {
  await hr.setViewportSize({ width: 390, height: 844 })
  const fits = async (what: string) => {
    const w = await hr.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth))
    expect(w, `${what} is ${w}px wide on a 390px phone`).toBeLessThanOrEqual(390)
  }
  await hr.goto('/hrms/employees')
  await expect(hr.getByRole('heading', { name: 'Employee Directory', level: 1 })).toBeVisible()
  await expect(hr.getByRole('list', { name: 'Employees' })).toBeVisible()
  await fits('the directory')
  await hr.goto(`/hrms/employees/${made.karthikId}`)
  await expect(hr.getByRole('heading', { name: 'Karthik Raja', level: 1 })).toBeVisible()
  await fits('the employee page')
  await hr.getByRole('button', { name: /Show salary and bank details/ }).click()
  await expect(hr.getByRole('region', { name: 'Salary' })).toBeVisible()
  await fits('the pay details')
  await hr.goto('/hrms/documents')
  await expect(hr.getByRole('list', { name: 'Documents' })).toBeVisible()
  await fits('the documents list')
  await hr.goto(`/hrms/documents?doc=${made.offerId}`)
  await expect(sheetOf(hr, 'Offer letter')).toBeVisible()
  await fits('a document')
  await hr.getByRole('tab', { name: 'Access log' }).click()
  await expect(hr.getByRole('list', { name: 'Access log' })).toBeVisible()
  await fits('the access log')
  await closeAll(hr)
  await hr.getByRole('button', { name: 'Generate a letter' }).first().click()
  await expect(sheetOf(hr, 'Generate a letter')).toBeVisible()
  await fits('the generate dialog')
  await closeAll(hr)
  await hr.getByRole('tab', { name: 'Missing documents' }).click()
  await expect(hr.getByRole('list', { name: 'Employees with missing documents' })).toBeVisible()
  await fits('the missing report')
  await hr.goto('/hrms/templates')
  await expect(hr.getByRole('list', { name: 'Offer letter templates' })).toBeVisible()
  await fits('the templates')
  await hr.getByRole('list', { name: 'Offer letter templates' }).getByRole('button').first().click()
  await expect(hr.getByRole('form', { name: 'Template' })).toBeVisible()
  await fits('the template editor')
  await closeAll(hr)
  await hr.getByRole('tab', { name: 'Letter settings' }).click()
  await expect(hr.getByLabel('Signatory name')).toBeVisible()
  await fits('the letter settings')
  await hr.goto('/hrms/payslips')
  await expect(hr.getByRole('heading', { name: 'Payslip Files', level: 1 })).toBeVisible()
  await expect(hr.getByRole('list', { name: /^Payslips for / })).toBeVisible()
  await fits('the payslip files')
  await hr.setViewportSize({ width: 1440, height: 900 })
})

// ---------- Review round: what a reviewer found by using the pages, each kept as a test ----------

/** Moves inside the app the way a link in a notice or a Help article does: the address changes, the page is not reloaded. */
const moveTo = (page: Page, path: string) => page.evaluate((u) => { history.pushState({}, '', u); window.dispatchEvent(new PopStateEvent('popstate')) }, path)
/** Answers the page's own GET of one address with the server's answer changed by `change`. */
async function rewrite(page: Page, match: RegExp, change: (data: Record<string, any>) => void, when: () => boolean = () => true) {
  await page.route(match, async (route) => {
    if (route.request().method() !== 'GET' || !when()) return route.fallback()
    const res = await route.fetch()
    const json = await res.json()
    change(json.data)
    await route.fulfill({ response: res, json })
  })
}
const LONG = 'Venkatanarasimharajuvaripetaramakrishnamurthysubrahmanyeswaraprasadasarmavelluri'

test('pay details: a double click is one recorded look, focus follows the button, and another person\'s page never shows the first one\'s pay', async () => {
  const looks: string[] = []
  const onRequest = (r: { url: () => string }) => { if (/include=pay/.test(r.url())) looks.push(r.url()) }
  hr.on('request', onRequest)
  try {
    // Anand's page is opened first, so it is in the browser's memory when the move back to it is made without a reload.
    await hr.goto(`/hrms/employees/${made.anandId}`)
    await expect(hr.getByRole('heading', { name: 'Anand Kumar', level: 1 })).toBeVisible()
    await moveTo(hr, `/hrms/employees/${made.karthikId}`)
    await expect(hr.getByRole('heading', { name: 'Karthik Raja', level: 1 })).toBeVisible()

    await hr.getByRole('button', { name: /Show salary and bank details/ }).dblclick()
    const pay = hr.getByRole('region', { name: 'Pay details' })
    await expect(pay).toBeVisible()
    // One press, however fast: each look is recorded in the audit history.
    await hr.waitForTimeout(600)
    expect(looks, 'a double click asked for the pay twice').toHaveLength(1)
    // The button that was pressed is gone: focus goes into the pay, and back to the Show button when it is hidden.
    await expect(pay).toBeFocused()
    await hr.keyboard.press('Tab')
    await expect(hr.getByRole('button', { name: /Hide the pay details/ })).toBeFocused()
    await hr.keyboard.press('Enter')
    await expect(hr.getByRole('button', { name: /Show salary and bank details/ })).toBeFocused()

    // Pay shown, then a move to somebody else without a reload: nothing of the first person stays on screen.
    await hr.getByRole('button', { name: /Show salary and bank details/ }).click()
    await expect(hr.getByRole('region', { name: 'Salary' })).toBeVisible()
    await moveTo(hr, `/hrms/employees/${made.anandId}`)
    await expect(hr.getByRole('heading', { name: 'Anand Kumar', level: 1 })).toBeVisible()
    await expect(hr.getByRole('region', { name: 'Salary' })).toHaveCount(0)
    await expect(hr.getByRole('button', { name: /Show salary and bank details/ })).toBeVisible()
  } finally {
    hr.off('request', onRequest)
  }
})

test('a link to the page HR is already on is followed: a document, the missing tab, the letter settings and a template', async () => {
  await hr.goto('/hrms/documents')
  await expect(hr.getByRole('list', { name: 'Documents' }).or(hr.getByRole('table')).first()).toBeVisible()
  await moveTo(hr, `/hrms/documents?doc=${made.anandAppointmentId}`)
  await expect(sheetOf(hr, 'Appointment letter')).toBeVisible()
  await closeAll(hr)
  await moveTo(hr, '/hrms/documents?tab=missing')
  await expect(hr.getByRole('tab', { name: 'Missing documents' })).toHaveAttribute('aria-selected', 'true')
  // Choosing the other tab puts it in the address too, so a reload or a second link lands where the person is.
  await hr.getByRole('tab', { name: /^All documents/ }).click()
  await expect(hr).not.toHaveURL(/tab=missing/)
  await hr.getByRole('tab', { name: 'Missing documents' }).click()
  await expect(hr).toHaveURL(/tab=missing/)
  await hr.reload()
  await expect(hr.getByRole('tab', { name: 'Missing documents' })).toHaveAttribute('aria-selected', 'true')

  const listed = hr.waitForResponse((r) => /\/api\/v1\/hrms\/templates(\?|$)/.test(r.url()) && r.request().method() === 'GET')
  await hr.goto('/hrms/templates')
  const templateId = ((await (await listed).json()).data.items as { id: string }[])[0].id
  await moveTo(hr, '/hrms/templates?tab=settings')
  await expect(hr.getByLabel('Signatory name')).toBeVisible()
  await moveTo(hr, `/hrms/templates?template=${templateId}`)
  await expect(hr.getByRole('form', { name: 'Template' })).toBeVisible()
  await closeAll(hr)
})

test('a form the system made (no template) is not offered "Make it again"; a letter from a template is', async () => {
  const docUrl = new RegExp(`/api/v1/hrms/documents/${made.anandAppointmentId}$`)
  // A letter from a template offers it, and says where it came from.
  await hr.goto(`/hrms/documents?doc=${made.anandAppointmentId}`)
  const sheet = sheetOf(hr, 'Appointment letter')
  await expect(sheet.getByRole('button', { name: 'Make it again' })).toBeVisible()
  await expect(sheet.getByText(/Made from a letter template/)).toBeVisible()
  await closeAll(hr)
  // The same document as an asset handover form is: generated, type "other", no template. The server answers 409 to making one of those again.
  await rewrite(hr, docUrl, (d) => { d.template = null; d.type = 'other'; d.typeLabel = 'Other' })
  await hr.goto(`/hrms/documents?doc=${made.anandAppointmentId}`)
  await expect(sheet.getByRole('button', { name: 'Release' })).toBeVisible()
  await expect(sheet.getByRole('button', { name: 'Make it again' })).toHaveCount(0)
  await expect(sheet.getByText(/A form made by the system/)).toBeVisible()
  await expect(sheet.getByText(/Made from a letter template/)).toHaveCount(0)
  await closeAll(hr)
  await hr.unroute(docUrl)
})

test('after "changed by someone else" (409) the panel asks again and shows the truth instead of the old status and buttons', async () => {
  const docUrl = new RegExp(`/api/v1/hrms/documents/${made.anandAppointmentId}$`)
  let revoked = false
  await rewrite(hr, docUrl, (d) => { d.status = 'revoked'; d.revokedAt = new Date().toISOString(); d.revokedReason = 'Revoked in another session' }, () => revoked)
  await hr.route(/\/api\/v1\/hrms\/documents\/[0-9a-f]{24}\/release$/, (route) => {
    revoked = true
    return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ success: false, error: { code: 'CONFLICT', message: 'Only an approved document can be released. This one is revoked.' } }) })
  })
  await hr.goto(`/hrms/documents?doc=${made.anandAppointmentId}`)
  const sheet = sheetOf(hr, 'Appointment letter')
  await expect(sheet.getByRole('button', { name: 'Release' })).toBeVisible()
  await sheet.getByRole('button', { name: 'Release' }).click()
  const dlg = sheetOf(hr, /^Release “/)
  await dlg.getByRole('button', { name: 'Release', exact: true }).click()
  await expect(dlg.getByRole('alert')).toContainText('Only an approved document can be released')
  await dlg.getByRole('button', { name: 'Cancel' }).click()
  // The panel behind the dialog was refreshed by the refusal: it is revoked now and offers no release.
  await expect(sheet.getByText('Revoked', { exact: true }).first()).toBeVisible()
  await expect(sheet.getByRole('button', { name: 'Release' })).toHaveCount(0)
  await closeAll(hr)
  await hr.unroute(docUrl)
  await hr.unroute(/\/api\/v1\/hrms\/documents\/[0-9a-f]{24}\/release$/)
})

test('backing out of a confirmation puts focus back on the button that asked', async () => {
  // Inside a document panel: the confirmation lives outside the panel, and focus used to go to the panel's first control.
  await hr.goto(`/hrms/documents?doc=${made.anandAppointmentId}`)
  const sheet = sheetOf(hr, 'Appointment letter')
  const revoke = sheet.getByRole('button', { name: 'Revoke' })
  await expect(revoke).toBeVisible()
  await revoke.focus()
  await hr.keyboard.press('Enter')
  await expect(hr.getByRole('dialog', { name: /^Revoke “/ })).toBeVisible()
  await expect(hr.getByLabel('Why is it revoked?')).toBeFocused()
  // The dialog that opened on top takes over the Escape key one render after it shows; a person cannot press that fast, a test can.
  await hr.waitForTimeout(400)
  await hr.keyboard.press('Escape')
  await expect(hr.getByRole('dialog', { name: /^Revoke “/ })).toHaveCount(0)
  await expect(revoke).toBeFocused()
  await closeAll(hr)
  // On a page.
  await hr.goto('/hrms/templates')
  const install = hr.getByRole('button', { name: 'Install the standard set' }).first()
  await expect(install).toBeVisible()
  await install.focus()
  await hr.keyboard.press('Enter')
  await expect(hr.getByRole('dialog', { name: /Install the standard set/ })).toBeVisible()
  await hr.keyboard.press('Escape')
  await expect(hr.getByRole('dialog')).toHaveCount(0)
  await expect(install).toBeFocused()
  // The employee box and its chip replace each other: focus follows to the control that took the place of the one pressed.
  await hr.goto('/hrms/documents')
  await hr.getByRole('button', { name: 'Generate a letter' }).first().click()
  const dlg = sheetOf(hr, 'Generate a letter')
  await pick(dlg, 'Karthik Raja')
  const change = dlg.getByRole('button', { name: /^Change the employee/ })
  await expect(change).toBeFocused()
  await hr.keyboard.press('Enter')
  await expect(dlg.getByRole('textbox', { name: /Search for the employee/ })).toBeFocused()
  await closeAll(hr)
})

test('a very long name or reference number without spaces wraps on a phone: the page, the list, the panel and the pay notice', async () => {
  await hr.setViewportSize({ width: 390, height: 844 })
  const fits = async (what: string) => {
    const w = await hr.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth))
    expect(w, `${what} is ${w}px wide on a 390px phone`).toBeLessThanOrEqual(390)
  }
  try {
    const profile = new RegExp(`/api/v1/hrms/employees/${made.karthikId}(\\?.*)?$`)
    await rewrite(hr, profile, (d) => { d.name = LONG; d.title = 'Senior'.repeat(14) })
    await hr.goto(`/hrms/employees/${made.karthikId}`)
    await expect(hr.getByRole('heading', { name: LONG, level: 1 })).toBeVisible()
    await fits('the employee page with a long name')
    await hr.getByRole('button', { name: /Show salary and bank details/ }).click()
    await expect(hr.getByRole('region', { name: 'Salary' })).toBeVisible()
    await fits('the pay notice with a long name')
    await hr.unroute(profile)

    const list = /\/api\/v1\/hrms\/documents\?/
    const longDocs = (d: Record<string, any>) => {
      for (const x of (d.items || []) as Record<string, any>[]) {
        x.referenceNo = `OFR/2027/${'9'.repeat(60)}`
        if (x.employee) Object.assign(x.employee, { name: LONG, employeeCode: 'C'.repeat(29) })
      }
    }
    await rewrite(hr, list, longDocs)
    await hr.goto('/hrms/documents')
    await expect(hr.getByRole('list', { name: 'Documents' })).toBeVisible()
    await fits('the documents list with long names')
    await hr.unroute(list)

    const docUrl = new RegExp(`/api/v1/hrms/documents/${made.anandAppointmentId}$`)
    await rewrite(hr, docUrl, (d) => { d.referenceNo = `OFR/2027/${'9'.repeat(60)}`; d.employee = { ...d.employee, name: LONG, employeeCode: 'C'.repeat(29) } })
    await hr.goto(`/hrms/documents?doc=${made.anandAppointmentId}`)
    await expect(sheetOf(hr, 'Appointment letter')).toBeVisible()
    const box = await sheetOf(hr, 'Appointment letter').boundingBox()
    await fits('a document panel with a long reference number')
    // Nothing inside the panel is pushed out past its right edge.
    const out = await hr.evaluate((right) => [...document.querySelectorAll('[role=dialog] *')].filter((e) => e.getBoundingClientRect().right > right + 1 && getComputedStyle(e).position !== 'fixed').length, (box?.x ?? 0) + (box?.width ?? 390))
    expect(out, 'elements of the panel stick out of it').toBe(0)
    await closeAll(hr)
    await hr.unroute(docUrl)
  } finally {
    await hr.setViewportSize({ width: 1440, height: 900 })
  }
})
