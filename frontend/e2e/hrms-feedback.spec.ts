import type { Browser, BrowserContext, Locator, Page, Route } from '@playwright/test'
import { test, expect as baseExpect, signIn } from './fixtures'
import { keepPagesMoving } from './keep-moving'

/**
 * Human Resources, phase H2: feedback, complaints and grievances (docs/modules/hrms.md, "Phase H2").
 * An employee (staff@demo.local) sends feedback and complaints; HR (hr@demo.local) and the Super Admin (admin@demo.local) work
 * the inbox under the visibility rule; a manager and a partner login cannot open the inbox. The tests run in order and share
 * their browsers (one sign-in per person: the sign-in limit is 30 in 15 minutes), so each builds on the one before.
 *
 * The demo company starts with six sample tickets (backend/src/modules/hrms/grievance-seed.js): a closed suggestion (sales), a laptop
 * question waiting for its sender (tech), a new leave query (support), an air-conditioning complaint in review (staff), a harassment
 * ticket the Super Admin gave to HR (manager) and one about HR that only the Super Admin reads (sales). Set SHOTS to a folder to
 * also take screenshots (desktop light and phone dark) at the key moments.
 */

/**
 * Every wait here ends the moment what it waits for is true, so a long ceiling costs nothing when the computer is quick. The default five seconds
 * is too short for a computer that is busy with other test runs: a page that has just been opened (it must load its scripts, ask who is signed in
 * and then its lists) took longer than that, and the wait gave up on a screen that was only slow.
 *
 * Fifteen seconds was not enough either, on a review run: sending a ticket was answered by the server in 89 ms, yet the browser opened the ticket 15 s later
 * (the server's log shows the ticket's own request, answered in 35 ms, arriving 15.5 s after the send; nothing on the server was slow, and the machine was
 * busy with other runs). The ceiling is 30 s, and every wait still ends the moment its screen is there.
 */
const expect = baseExpect.configure({ timeout: 30_000 })

const stamp = () => String(Date.now() % 100000)
/** A 1x1 picture: an attachment a browser shows inline, so opening it through the audited link can be seen. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

type Who = { ctx: BrowserContext; page: Page; problems: string[] }
const who: Record<string, Who> = {}
/** Requests a test provokes on purpose (the hourly limit), by status. */
let expected = new Set<number>()

async function person(browser: Browser, email: string): Promise<Who> {
  const ctx = await browser.newContext()
  // The page asks Google for its web fonts before it paints: on a slow network that one request held a page back for seconds (7.5 s for one cold
  // sign-in page on the computer this was reviewed on), which is longer than any of the waits below were meant to take.
  await keepPagesMoving(ctx)
  // The month-end backup reminder opens a dialog over an admin's page 2.5 s after it loads, in the first days of a month: "Remind me later" is
  // what it keeps for the session, so say it up front, or a run on such a day waits behind a dialog that has nothing to do with these pages.
  await ctx.addInitScript(() => { try { sessionStorage.setItem('backup:later', '1') } catch { /* private mode */ } })
  const page = await ctx.newPage()
  const problems: string[] = []
  page.on('console', (m) => { if (m.type() === 'error' && !(expected.size && /status of (\d+)/.test(m.text()) && expected.has(Number(/status of (\d+)/.exec(m.text())?.[1])))) problems.push(`console: ${m.text()}`) })
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
  page.on('response', (r) => {
    if (r.url().includes('/api/') && r.status() >= 400 && !expected.has(r.status())) problems.push(`http ${r.status()} ${r.request().method()} ${r.url()}`)
  })
  await signIn(page, email)
  return { ctx, page, problems }
}

/** Screenshots of the screen as it is: desktop light, then phone dark (also checks the page does not scroll sideways at 390 px). */
async function shot(page: Page, name: string, { scroll = false, focus }: { scroll?: boolean; focus?: Locator } = {}) {
  const dir = process.env.SHOTS
  // Polled: a page that has just been narrowed plans its rows again a frame later (its cards answer to the width they really have), and is measured once it has.
  const sideways = async (label: string) => expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth), { message: `${label}: the page scrolls sideways at 390 px` }).toBeLessThanOrEqual(390)
  if (!dir) {
    await page.setViewportSize({ width: 390, height: 844 })
    await sideways(name)
    await page.setViewportSize({ width: 1440, height: 900 })
    return
  }
  // A list further down the page is brought to the middle of the screen first, so the shot shows it.
  const show = async () => {
    if (!focus) return
    await focus.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await page.waitForTimeout(200)
  }
  const down = () => page.evaluate(() => document.querySelectorAll('[role=dialog] .overflow-y-auto').forEach((e) => { e.scrollTop = e.scrollHeight }))
  const up = () => page.evaluate(() => document.querySelectorAll('[role=dialog] .overflow-y-auto').forEach((e) => { e.scrollTop = 0 }))
  await page.emulateMedia({ colorScheme: 'light' })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.waitForTimeout(400)
  await page.screenshot({ path: `${dir}/${name}-desktop-light.png` })
  if (scroll) { await down(); await page.waitForTimeout(150); await page.screenshot({ path: `${dir}/${name}-desktop-light-end.png` }); await up() }
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.waitForTimeout(500)
  await show()
  await page.screenshot({ path: `${dir}/${name}-phone-dark.png` })
  if (scroll) { await down(); await page.waitForTimeout(150); await page.screenshot({ path: `${dir}/${name}-phone-dark-end.png` }); await up() }
  await sideways(name)
  await page.emulateMedia({ colorScheme: 'light' })
  await page.setViewportSize({ width: 1440, height: 900 })
}

/** The sidebar. */
const menu = (page: Page) => page.getByRole('navigation', { name: 'Main' })
const ticketIdIn = (text: string) => /GRV-\d{4}-\d{4}/.exec(text)?.[0] || ''
const T: Record<string, string> = {}

test.describe.configure({ mode: 'serial', timeout: 180_000 })

test.beforeAll(async ({ browser }) => {
  // A hook has its own 30 s (the 180 s above is for the tests): two sign-ins on a busy computer take longer than that, and the whole file then did not run.
  test.setTimeout(120_000)
  who.staff = await person(browser, 'staff@demo.local')
  who.hr = await person(browser, 'hr@demo.local')
})
test.afterAll(async () => {
  const bad = Object.entries(who).flatMap(([name, w]) => w.problems.map((p) => `${name}: ${p}`))
  await Promise.all(Object.values(who).map((w) => w.ctx.close()))
  expect(bad, bad.join('\n')).toEqual([])
})

test('an employee sends feedback, a complaint with a file and a harassment complaint; the list shows only their own', async () => {
  const { page, ctx } = who.staff
  const sub = stamp()
  await page.goto('/hrms/feedback')
  await expect(page.getByRole('heading', { name: 'Feedback & Complaints', level: 1 })).toBeVisible()

  // An ordinary employee: the page is a flat menu entry, with no Human Resources group and no inbox.
  const nav = menu(page)
  await expect(nav.getByRole('link', { name: /^Feedback & Complaints/ })).toBeVisible()
  await expect(nav.getByRole('link', { name: 'Human Resources' })).toHaveCount(0)
  await expect(nav.getByRole('link', { name: /Complaints & Grievances/ })).toHaveCount(0)

  // Two clear ways to start; the list holds this person's own tickets and nobody else's.
  await expect(page.getByRole('button', { name: /^Send feedback/ })).toBeVisible()
  await expect(page.getByRole('button', { name: /^Send a confidential complaint/ })).toBeVisible()
  const mine = page.getByRole('list', { name: 'My tickets' })
  await expect(mine.getByRole('button', { name: /The air conditioning in the service bay does not work/ })).toBeVisible()
  await expect(page.getByText('How my probation review was handled')).toHaveCount(0)
  await expect(page.getByText('Remarks made in team meetings')).toHaveCount(0)
  await expect(page.getByText('The office laptop is very slow')).toHaveCount(0)
  await shot(page, 'employee-list', { focus: mine })

  // ----- Feedback -----
  await page.getByRole('button', { name: /^Send feedback/ }).click()
  const form = page.getByRole('dialog', { name: 'Send feedback' })
  await expect(form.getByRole('radiogroup', { name: 'Who this is about' })).toHaveCount(0) // feedback has no "about HR" choice
  await form.getByRole('button', { name: 'Send feedback' }).click()
  await expect(form.getByText('Choose what this is about')).toBeVisible()
  await expect(form.getByText('Give it a subject')).toBeVisible()
  await expect(form.getByText('Describe it in a few words')).toBeVisible()
  await form.getByLabel('What kind of feedback?').selectOption({ label: 'Improvement suggestion' })
  const subject = `Quiet corner for calls ${sub}`
  await form.getByLabel('Subject', { exact: true }).fill(subject)
  await expect(form.getByText(`${subject.length}/150`)).toBeVisible()
  const text = 'A small quiet corner near the stairs where we can take customer calls without the noise of the shop floor.'
  await form.getByLabel('Description', { exact: true }).fill(text)
  await expect(form.getByText(new RegExp(`^${text.length}/5000`))).toBeVisible()
  // Who reads it, said plainly before it is sent.
  const readers = form.getByRole('region', { name: 'Who will read this' })
  await expect(readers).toContainText('HR and the Super Admin.')
  await expect(readers).toContainText('not anonymous')
  await expect(readers).toContainText('Your manager')
  await expect(readers).toContainText('Nothing is emailed')
  await shot(page, 'employee-form-feedback', { scroll: true })
  await form.getByRole('button', { name: 'Send feedback' }).click()
  await expect(page.getByText(/Sent as GRV-\d{4}-\d{4}\. You will be told here in the app when HR replies\. Nothing is emailed\./)).toBeVisible()
  const sent = page.getByRole('dialog', { name: subject })
  await expect(sent).toBeVisible()
  T.feedback = ticketIdIn((await sent.textContent()) || '')
  expect(T.feedback).toMatch(/^GRV-\d{4}-\d{4}$/)
  T.feedbackSubject = subject
  await expect(sent.locator('[aria-current="step"]')).toContainText('Submitted')
  await expect(sent.getByText('No replies yet')).toBeVisible()
  await expect(sent.getByRole('textbox', { name: 'Add to this ticket' })).toBeVisible()
  await shot(page, 'employee-ticket-new', { scroll: true })
  await sent.getByRole('button', { name: 'Close' }).last().click()
  await expect(sent).toBeHidden()

  // ----- A complaint with a picture; "about HR" changes who reads it, and back -----
  await page.getByRole('button', { name: /^Send a confidential complaint/ }).click()
  const cform = page.getByRole('dialog', { name: 'Send a confidential complaint' })
  await cform.getByLabel('What is it about?').selectOption({ label: 'Workplace complaint' })
  const csubject = `Broken chair in the service bay ${sub}`
  await cform.getByLabel('Subject', { exact: true }).fill(csubject)
  await cform.getByLabel('Description', { exact: true }).fill('The chair at the second bench has lost its backrest and two of us have hurt our backs using it this month.')
  await cform.getByLabel('Attach files to the ticket').setInputFiles({ name: 'chair.png', mimeType: 'image/png', buffer: PNG })
  await expect(cform.getByRole('list', { name: /the files/ }).getByText('chair.png')).toBeVisible()
  await expect(cform.getByRole('button', { name: 'Send the complaint' })).toBeEnabled()
  const choose = cform.getByRole('radiogroup', { name: 'Who this is about' })
  await expect(choose.getByRole('radio', { name: /Nothing special/ })).toBeChecked()
  await choose.getByRole('radio', { name: /It is about HR/ }).check()
  await expect(cform.getByRole('region', { name: 'Who will read this' })).toContainText('Only the Super Admin')
  await expect(cform.getByRole('region', { name: 'Who will read this' })).toContainText('HR staff cannot see it')
  await shot(page, 'employee-form-complaint', { scroll: true })
  await choose.getByRole('radio', { name: /It is about the Super Admin/ }).check()
  await expect(cform.getByRole('region', { name: 'Who will read this' })).toContainText('The Super Admin cannot see it')
  await choose.getByRole('radio', { name: /Nothing special/ }).check()
  await expect(cform.getByRole('region', { name: 'Who will read this' })).toContainText('HR and the Super Admin.')
  await cform.getByRole('button', { name: 'Send the complaint' }).click()
  const complaint = page.getByRole('dialog', { name: csubject })
  await expect(complaint).toBeVisible()
  T.complaint = ticketIdIn((await complaint.textContent()) || '')
  T.complaintSubject = csubject
  expect(T.complaint).toMatch(/^GRV-\d{4}-\d{4}$/)
  // The attachment opens through the audited link, in a new tab, and only when asked.
  const [tab] = await Promise.all([ctx.waitForEvent('page'), complaint.getByRole('button', { name: 'Open chair.png' }).click()])
  await tab.waitForURL(/\/files\/[a-f0-9]{24}\/raw/, { timeout: 20_000 })
  await tab.close()
  await complaint.getByRole('button', { name: 'Close' }).last().click()

  // ----- A harassment complaint: a sensitive category, read only by the Super Admin and whoever the Super Admin gives it to -----
  await page.getByRole('button', { name: /^Send a confidential complaint/ }).click()
  const hform = page.getByRole('dialog', { name: 'Send a confidential complaint' })
  await hform.getByLabel('What is it about?').selectOption({ label: 'Harassment' })
  await expect(hform.getByRole('region', { name: 'Who will read this' })).toContainText('Other HR staff cannot see it')
  const hsubject = `Comments about my appearance ${sub}`
  await hform.getByLabel('Subject', { exact: true }).fill(hsubject)
  await hform.getByLabel('Description', { exact: true }).fill('A colleague keeps making comments about how I look in front of the team and will not stop when asked.')
  await hform.getByRole('button', { name: 'Send the complaint' }).click()
  const hd = page.getByRole('dialog', { name: hsubject })
  await expect(hd).toBeVisible()
  T.harassment = ticketIdIn((await hd.textContent()) || '')
  T.harassmentSubject = hsubject
  await hd.getByRole('button', { name: 'Close' }).last().click()

  // The three are in the list, the person's own.
  await expect(mine.getByRole('button', { name: new RegExp(T.feedback) })).toBeVisible()
  await expect(mine.getByRole('button', { name: new RegExp(T.complaint) })).toBeVisible()
  await expect(mine.getByRole('button', { name: new RegExp(T.harassment) })).toBeVisible()
  await page.getByLabel('Show tickets that are').selectOption({ label: 'Submitted' })
  await expect(mine.getByRole('button', { name: new RegExp(T.feedback) })).toBeVisible()
  await expect(mine.getByRole('button', { name: /air conditioning/ })).toHaveCount(0)
  await page.getByLabel('Show tickets that are').selectOption({ label: 'All tickets' })
})

test('the hourly limit is explained in the form, with the time to try again', async () => {
  const { page } = who.staff
  expected = new Set([429])
  try {
    await page.route('**/api/v1/hrms/my/feedback', (route) =>
      route.request().method() === 'POST'
        ? route.fulfill({ status: 429, contentType: 'application/json', body: JSON.stringify({ error: { code: 'TOO_MANY', message: 'You have already sent 10 tickets this hour. Please try again after 5 Jan, 4:30 pm.', details: { nextAt: '2027-01-05T11:00:00.000Z', limit: 10 } } }) })
        : route.fallback(),
    )
    await page.goto('/hrms/feedback')
    await page.getByRole('button', { name: /^Send feedback/ }).click()
    const form = page.getByRole('dialog', { name: 'Send feedback' })
    await form.getByLabel('What kind of feedback?').selectOption({ label: 'General feedback' })
    await form.getByLabel('Subject', { exact: true }).fill('Limit check')
    await form.getByLabel('Description', { exact: true }).fill('Only here to see what the page says when the hourly limit is reached.')
    await form.getByRole('button', { name: 'Send feedback' }).click()
    await expect(form.getByRole('alert')).toContainText('Too many tickets for now')
    await expect(form.getByRole('alert')).toContainText('Please try again after 5 Jan, 4:30 pm.')
    // The text is still there: nothing was lost.
    await expect(form.getByLabel('Subject', { exact: true })).toHaveValue('Limit check')
    await shot(page, 'employee-form-limit')
    // Giving the form up asks first, because there is text in it.
    await form.getByRole('button', { name: 'Cancel' }).click()
    const confirmDiscard = page.getByRole('dialog', { name: 'Throw away what you wrote?' })
    await expect(confirmDiscard).toBeVisible()
    await confirmDiscard.getByRole('button', { name: 'Throw it away' }).click()
    await expect(form).toBeHidden()
  } finally {
    await page.unroute('**/api/v1/hrms/my/feedback')
    expected = new Set()
  }
})

test('HR sees only the tickets the rule allows, opens one, sets the priority, assigns it, writes a note and a reply', async () => {
  const { page, ctx } = who.hr
  const listed = page.waitForResponse((r) => r.url().includes('/api/v1/hrms/grievances?') && r.url().includes('page=1') && r.request().method() === 'GET' && r.ok())
  await page.goto('/hrms/grievances')
  await expect(page.getByRole('heading', { name: 'Complaints & Grievances', level: 1 })).toBeVisible()
  const body = (await (await listed).json()) as { data: { items: { ticketId: string; sensitive: boolean; subject: string | null; submittedBy: { name: string } | null }[]; counts: { total: number } }; meta: { total: number } }

  // Menu: the group holds the inbox and the employee page.
  const group = menu(page).getByRole('group', { name: 'Employee Engagement' })
  await expect(group.getByRole('link', { name: /^Complaints & Grievances/ })).toBeVisible()
  await expect(group.getByRole('link', { name: /^Feedback & Complaints/ })).toBeVisible()
  // The badge counts what needs an officer (new tickets nobody has looked at, and requests to reopen), as the server counts them.
  await expect(menu(page).getByRole('link', { name: /Complaints & Grievances.*\d+ need attention/ })).toBeVisible()

  // The rule: the ticket about HR (the sixth sample) and the harassment ticket just sent are not in this inbox, the counts agree with the list,
  // and a confidential ticket in the list carries neither its subject nor its sender.
  const ids = body.data.items.map((i) => i.ticketId)
  T.sender = body.data.items.find((i) => i.ticketId === T.feedback)?.submittedBy?.name || ''
  expect(T.sender).not.toBe('')
  expect(ids).toContain(T.feedback)
  expect(ids).toContain(T.complaint)
  expect(ids).not.toContain(T.harassment)
  expect(ids.filter((i) => i.endsWith('-0006'))).toEqual([])
  expect(body.data.counts.total).toBe(body.meta.total)
  for (const i of body.data.items.filter((x) => x.sensitive)) {
    expect(i.subject).toBeNull()
    expect(i.submittedBy).toBeNull()
  }
  const inbox = page.getByRole('list', { name: 'Tickets' })
  await expect(inbox.getByRole('button', { name: new RegExp(T.feedback) })).toBeVisible()
  // The assigned harassment sample shows as confidential, without its subject and sender.
  const sample = inbox.getByRole('button', { name: /confidential/i }).first()
  await expect(sample).toContainText('Confidential')
  await expect(sample).toContainText('Subject hidden until you open it')
  await expect(sample).toContainText('Sender shown when opened')
  // Searching for a ticket this person may not see finds nothing.
  await page.getByLabel('Search tickets').fill(T.harassment)
  await expect(page.getByText('No tickets match')).toBeVisible()
  await page.getByLabel('Search tickets').fill('-0006')
  await expect(page.getByText('No tickets match')).toBeVisible()
  await page.getByLabel('Search tickets').fill('')

  // No escalation contact yet: the page says what that means.
  await expect(page.getByText('No escalation contact is named.').first()).toBeVisible()
  await expect(page.getByText(/read by the Super Admin alone/).first()).toBeVisible()
  // The export button says what is in the file.
  const exp = page.getByRole('button', { name: 'Export CSV' })
  await expect(exp).toHaveAccessibleDescription(/no employee names and no text/)
  await shot(page, 'hr-inbox', { focus: inbox })

  // Filters: by status chip, kind and a word; the numbers stay for everything the person can read.
  await page.getByRole('group', { name: 'Show tickets that are' }).getByRole('button', { name: /^Submitted/ }).click()
  await expect(inbox.getByRole('button', { name: new RegExp(T.feedback) })).toBeVisible()
  await expect(inbox.getByRole('button', { name: /air conditioning/ })).toHaveCount(0)
  await page.getByRole('group', { name: 'Show tickets that are' }).getByRole('button', { name: /^All/ }).click()
  await page.getByLabel('Kind', { exact: true }).selectOption({ label: 'Feedback' })
  await expect(inbox.getByRole('button', { name: new RegExp(T.feedback) })).toBeVisible()
  await expect(inbox.getByRole('button', { name: new RegExp(T.complaint) })).toHaveCount(0)
  await page.getByLabel('Kind', { exact: true }).selectOption({ label: 'All kinds' })
  await page.getByLabel('Search tickets').fill(T.complaint)
  await expect(inbox.getByRole('button', { name: new RegExp(T.complaint) })).toBeVisible()
  await expect(inbox.getByRole('button')).toHaveCount(1)

  // Open the complaint: the ticket, its steps, the notice about the audit history, the attachment through its audited link.
  await inbox.getByRole('button', { name: new RegExp(T.complaint) }).click()
  const sheet = page.getByRole('dialog', { name: T.complaint })
  await expect(sheet).toBeVisible()
  await expect(sheet.getByText('Opening a ticket is recorded in the audit history')).toBeVisible()
  await expect(sheet.getByText(T.complaintSubject)).toBeVisible()
  await expect(sheet.getByRole('list', { name: 'Where the ticket is' }).locator('[aria-current="step"]')).toContainText('Submitted')
  await expect(sheet.getByText('You read it as')).toBeVisible()
  const [tab] = await Promise.all([ctx.waitForEvent('page'), sheet.getByRole('button', { name: 'Open chair.png' }).click()])
  await tab.waitForURL(/\/files\/[a-f0-9]{24}\/raw/, { timeout: 20_000 })
  await tab.close()
  await shot(page, 'hr-ticket-new', { scroll: true })

  // Priority and assignment.
  await sheet.getByLabel('Priority', { exact: true }).selectOption('high')
  await expect(page.getByText('Priority set to high')).toBeVisible()
  await expect(sheet.getByText('High priority')).toBeVisible()
  const officer = sheet.getByLabel('Assigned officer')
  const value = await officer.locator('option', { hasText: 'Harini Gopal' }).getAttribute('value')
  expect(value).toMatch(/^[a-f0-9]{24}$/)
  await officer.selectOption(value!)
  await expect(page.getByText('The ticket was given to the officer')).toBeVisible()
  await expect(sheet.getByText('Assigned to', { exact: true })).toBeVisible()

  // The composer: the two kinds are separate drafts, and a reply asks first.
  const composer = sheet.getByRole('region', { name: 'Write a message' })
  await composer.getByRole('radio', { name: 'Internal note' }).click()
  await expect(composer.getByText('Only HR sees this note')).toBeVisible()
  const note = `Check the bench log before answering ${stamp()}`
  await composer.getByRole('textbox', { name: 'Your internal note' }).fill(note)
  await shot(page, 'hr-composer-note', { scroll: true })
  await composer.getByRole('button', { name: 'Save internal note' }).click()
  await expect(page.getByText(/Internal note saved/)).toBeVisible()
  T.note = note
  const thread = sheet.getByRole('list', { name: 'The conversation' })
  const noted = thread.getByRole('listitem', { name: /Internal note by .*Only HR sees this note/ })
  await expect(noted).toContainText(note)
  await composer.getByRole('radio', { name: 'Reply to the employee' }).click()
  // The note's words did not travel into the reply box.
  await expect(composer.getByRole('textbox', { name: 'Your reply to the employee' })).toHaveValue('')
  const answer = `Thank you, we will order a new chair this week ${stamp()}`
  T.reply = answer
  await composer.getByRole('textbox', { name: 'Your reply to the employee' }).fill(answer)
  await composer.getByRole('checkbox', { name: /Ask the employee to answer/ }).check()
  await composer.getByRole('button', { name: 'Send reply' }).click()
  const confirm = page.getByRole('dialog', { name: 'Send this to the employee?' })
  await expect(confirm).toContainText(answer)
  await expect(confirm).toContainText('cannot be taken back')
  await expect(confirm).toContainText('use Internal note')
  await shot(page, 'hr-confirm-reply')
  // Cancelling sends nothing; the text stays.
  await confirm.getByRole('button', { name: 'Cancel' }).click()
  await expect(composer.getByRole('textbox', { name: 'Your reply to the employee' })).toHaveValue(answer)
  await composer.getByRole('button', { name: 'Send reply' }).click()
  await confirm.getByRole('button', { name: 'Send to the employee' }).click()
  await expect(page.getByText(/Reply sent\..*Nothing is emailed/)).toBeVisible()
  await expect(sheet.getByText('Waiting for the employee').first()).toBeVisible()
  await expect(thread).toContainText(answer)
  await shot(page, 'hr-ticket-after-reply', { scroll: true })
})

test('the employee sees the reply and not the note, the badge, and answers; HR is told the page has newer activity', async () => {
  const { page } = who.staff
  // The link a notification carries opens the ticket.
  await page.goto(`/hrms/feedback?ticket=${await ticketLinkId(page, T.complaint)}`)
  const dlg = page.getByRole('dialog', { name: T.complaintSubject })
  await expect(dlg).toBeVisible()
  await expect(dlg.getByText('HR is waiting for your reply.')).toBeVisible()
  await expect(dlg.getByRole('list', { name: 'The conversation' })).toContainText(T.reply)
  await expect(dlg.getByRole('list', { name: 'The conversation' }).getByText('HR', { exact: true }).first()).toBeVisible()
  // What the employee must never see.
  await expect(dlg).not.toContainText(T.note)
  await expect(dlg).not.toContainText('Only HR sees this note')
  await expect(dlg).not.toContainText('Internal note')
  await expect(dlg).not.toContainText(/priority/i)
  await expect(dlg.getByText('Looked after by Harini Gopal')).toBeVisible()
  await shot(page, 'employee-ticket-waiting', { scroll: true })
  // The menu badge counts what waits for this person.
  await page.keyboard.press('Escape')
  await expect(menu(page).getByRole('link', { name: /Feedback & Complaints.*1 waiting for you/ })).toBeVisible()
  await page.getByRole('list', { name: 'My tickets' }).getByRole('button', { name: new RegExp(T.complaint) }).click()
  const again = page.getByRole('dialog', { name: T.complaintSubject })
  const mineReply = `The chair is at the second bench, the one by the window ${stamp()}`
  T.employeeReply = mineReply
  await again.getByRole('textbox', { name: 'Your reply to HR' }).fill(mineReply)
  await again.getByRole('button', { name: 'Send reply' }).click()
  await expect(page.getByText(/Your reply was sent to HR/)).toBeVisible()
  await expect(again.getByRole('list', { name: 'The conversation' })).toContainText(mineReply)
  await expect(again.getByText('Being looked at').first()).toBeVisible()
  await expect(again.getByText('HR is waiting for your reply.')).toHaveCount(0)
})

test('HR loads the newer activity, resolves the complaint with an answer, and the employee accepts it', async () => {
  const { page } = who.hr
  const sheet = page.getByRole('dialog', { name: T.complaint })
  // The sheet was left open: the inbox heard of the employee's reply, and says the copy on screen is behind (a read is audited, so it does not reload by itself).
  await expect(sheet.getByText('There is newer activity on this ticket.')).toBeVisible({ timeout: 30_000 })
  await expect(sheet.getByRole('list', { name: 'The conversation' })).not.toContainText(T.employeeReply)
  await sheet.getByRole('button', { name: 'Load it again' }).click()
  await expect(sheet.getByRole('list', { name: 'The conversation' })).toContainText(T.employeeReply)
  await expect(sheet.getByText('There is newer activity on this ticket.')).toHaveCount(0)
  await expect(sheet.getByText('In review').first()).toBeVisible()

  // Resolve needs the answer text.
  await sheet.getByRole('button', { name: /^Resolve/ }).click()
  const resolve = page.getByRole('dialog', { name: 'Resolve the ticket' })
  await resolve.getByRole('button', { name: 'Resolve the ticket' }).click()
  await expect(resolve.getByText(/Write at least 5 characters/)).toBeVisible()
  const finalWords = `A new chair has been bought and is at the second bench from today ${stamp()}`
  T.resolution = finalWords
  await resolve.getByLabel('The answer the employee will read').fill(finalWords)
  await shot(page, 'hr-resolve')
  await resolve.getByRole('button', { name: 'Resolve the ticket' }).click()
  await expect(page.getByText(/The ticket was resolved\..*Nothing is emailed/)).toBeVisible()
  await expect(sheet.getByText('The answer', { exact: true })).toBeVisible()
  // A resolved ticket offers the moves that remain; "Resolve" is gone.
  await expect(sheet.getByRole('button', { name: /^Resolve/ })).toHaveCount(0)

  // The employee reads the answer and accepts it.
  const e = who.staff.page
  await e.goto('/hrms/feedback')
  await e.getByRole('list', { name: 'My tickets' }).getByRole('button', { name: new RegExp(T.complaint) }).click()
  const dlg = e.getByRole('dialog', { name: T.complaintSubject })
  await expect(dlg.getByText('HR has answered.')).toBeVisible()
  await expect(dlg.getByRole('list', { name: 'The conversation' })).toContainText(finalWords)
  await expect(dlg.getByRole('list', { name: 'The conversation' }).getByText('The answer', { exact: true })).toBeVisible()
  await shot(e, 'employee-ticket-resolved', { scroll: true })
  await dlg.getByRole('button', { name: 'Accept the answer' }).click()
  const sure = e.getByRole('dialog', { name: 'Accept the answer?' })
  await shot(e, 'employee-accept-confirm')
  await sure.getByRole('button', { name: 'Accept the answer' }).click()
  await expect(e.getByText(/Thank you\. You accepted the answer and the ticket is closed\./)).toBeVisible()
  await expect(dlg.getByText('This ticket is closed')).toBeVisible()
  await expect(dlg.getByText(/You accepted the answer on/)).toBeVisible()
  await expect(dlg.getByRole('list', { name: 'Where the ticket is' }).locator('[aria-current="step"]')).toContainText('Closed')
})

test('a closed ticket is reopened by request: refused with a reason, asked again, approved', async () => {
  const e = who.staff.page
  const h = who.hr.page
  const dlg = e.getByRole('dialog', { name: T.complaintSubject })
  // The employee asks, with a reason of some length.
  await dlg.getByRole('button', { name: 'Ask HR to reopen' }).click()
  const ask = e.getByRole('dialog', { name: 'Ask HR to reopen the ticket' })
  await ask.getByRole('button', { name: 'Ask HR to reopen' }).click()
  await expect(ask.getByText('Say why it should be reopened')).toBeVisible()
  await shot(e, 'employee-reopen-dialog')
  await ask.getByLabel('Why should it be reopened?').fill('The chair')
  await ask.getByLabel('Why should it be reopened?').fill('The new chair is also broken, the backrest comes off when you lean.')
  await ask.getByRole('button', { name: 'Ask HR to reopen' }).click()
  await expect(e.getByText(/HR has been asked to reopen the ticket/)).toBeVisible()
  await expect(dlg.getByText('You asked HR to reopen this ticket')).toBeVisible()
  // While the request waits for a decision one step of the tracker is still the current one: the request itself.
  await expect(dlg.getByRole('list', { name: 'Where the ticket is' }).locator('[aria-current="step"]')).toContainText('You asked to reopen it')
  await shot(e, 'employee-ticket-reopen-asked', { scroll: true })

  // HR sees the request and refuses it, with a reason.
  await h.goto('/hrms/grievances')
  await expect(h.getByRole('group', { name: 'Show tickets that are' }).getByRole('button', { name: /^Reopening asked for/ })).toContainText(/\d+/)
  await h.getByRole('group', { name: 'Show tickets that are' }).getByRole('button', { name: /^Reopening asked for/ }).click()
  const inbox = h.getByRole('list', { name: 'Tickets' })
  await inbox.getByRole('button', { name: new RegExp(T.complaint) }).click()
  const sheet = h.getByRole('dialog', { name: T.complaint })
  const req = sheet.getByRole('region', { name: 'Request to reopen' })
  await expect(req).toContainText('The new chair is also broken')
  await expect(sheet.getByRole('list', { name: 'Where the ticket is' }).locator('[aria-current="step"]')).toContainText('Reopening asked for')
  await shot(h, 'hr-reopen-request', { scroll: true })
  await req.getByRole('button', { name: /^Refuse/ }).click()
  const refuse = h.getByRole('dialog', { name: 'Refuse to reopen' })
  await refuse.getByRole('button', { name: 'Refuse' }).click()
  await expect(refuse.getByText(/Write at least 3 characters/)).toBeVisible()
  await shot(h, 'hr-refuse-dialog')
  await refuse.getByLabel('Why is it not being reopened?').fill('The chair was checked on site and is sound.')
  await refuse.getByRole('button', { name: 'Refuse' }).click()
  await expect(h.getByText(/The request to reopen was refused/)).toBeVisible()
  await expect(sheet.getByRole('region', { name: 'Request to reopen' })).toHaveCount(0)
  await sheet.getByRole('button', { name: 'Close' }).last().click()

  // The employee reads the refusal and asks again.
  await e.goto('/hrms/feedback')
  await e.getByRole('list', { name: 'My tickets' }).getByRole('button', { name: new RegExp(T.complaint) }).click()
  const again = e.getByRole('dialog', { name: T.complaintSubject })
  await expect(again.getByText('The chair was checked on site and is sound.')).toBeVisible()
  await expect(again.getByText('Not accepted')).toBeVisible()
  await again.getByRole('button', { name: 'Ask HR to reopen' }).click()
  const ask2 = e.getByRole('dialog', { name: 'Ask HR to reopen the ticket' })
  await ask2.getByLabel('Why should it be reopened?').fill('The backrest came off again this morning, with a photo to follow.')
  await ask2.getByRole('button', { name: 'Ask HR to reopen' }).click()
  await expect(again.getByText('You asked HR to reopen this ticket')).toBeVisible()

  // HR approves: the ticket is open again.
  await h.goto('/hrms/grievances')
  await h.getByRole('group', { name: 'Show tickets that are' }).getByRole('button', { name: /^Reopening asked for/ }).click()
  await h.getByRole('list', { name: 'Tickets' }).getByRole('button', { name: new RegExp(T.complaint) }).click()
  const sheet2 = h.getByRole('dialog', { name: T.complaint })
  await sheet2.getByRole('region', { name: 'Request to reopen' }).getByRole('button', { name: 'Approve reopening' }).click()
  await h.getByRole('dialog', { name: 'Reopen this ticket?' }).getByRole('button', { name: 'Reopen it' }).click()
  await expect(h.getByText(/The ticket was reopened\..*Nothing is emailed/)).toBeVisible()
  await expect(sheet2.getByText('Reopened').first()).toBeVisible()
  await sheet2.getByRole('button', { name: 'Close' }).last().click()

  await e.goto('/hrms/feedback')
  await e.getByRole('list', { name: 'My tickets' }).getByRole('button', { name: new RegExp(T.complaint) }).click()
  const last = e.getByRole('dialog', { name: T.complaintSubject })
  await expect(last.getByText('HR reopened this ticket.')).toBeVisible()
  await expect(last.getByRole('list', { name: 'Where the ticket is' }).locator('[aria-current="step"]')).toContainText('Reopened')
  await last.getByRole('button', { name: 'Close' }).last().click()
})

test('the Super Admin reads the confidential ticket, gives it to HR, and names the escalation contact', async ({ browser }) => {
  who.admin = await person(browser, 'admin@demo.local')
  const a = who.admin.page
  const h = who.hr.page
  await a.goto('/hrms/grievances')
  await expect(a.getByRole('heading', { name: 'Complaints & Grievances', level: 1 })).toBeVisible()
  // The Super Admin sees the harassment ticket (it is theirs to give), and the ticket about HR, but not the HR ones' own.
  await a.getByLabel('Search tickets').fill(T.harassment)
  const row = a.getByRole('list', { name: 'Tickets' }).getByRole('button', { name: new RegExp(T.harassment) })
  await expect(row).toContainText('Confidential')
  await expect(row).toContainText('Subject hidden until you open it')
  await row.click()
  const sheet = a.getByRole('dialog', { name: T.harassment })
  await expect(sheet.getByText(T.harassmentSubject)).toBeVisible()
  await expect(sheet.getByText('Confidential').first()).toBeVisible()
  await expect(sheet.getByText('Super Admin').first()).toBeVisible()
  await shot(a, 'admin-confidential-ticket', { scroll: true })
  // Only the Super Admin gives a confidential ticket to an officer: HR is offered to take it.
  const officer = sheet.getByLabel('Assigned officer')
  const hr = await officer.locator('option', { hasText: 'Harini Gopal' }).getAttribute('value')
  await officer.selectOption(hr!)
  await expect(a.getByText('The ticket was given to the officer')).toBeVisible()
  await sheet.getByRole('button', { name: 'Close' }).last().click()

  // HR now finds it, with its subject once opened; HR cannot hand it on.
  await h.goto('/hrms/grievances')
  await h.getByLabel('Search tickets').fill(T.harassment)
  await h.getByRole('list', { name: 'Tickets' }).getByRole('button', { name: new RegExp(T.harassment) }).click()
  const hs = h.getByRole('dialog', { name: T.harassment })
  await expect(hs.getByText(T.harassmentSubject)).toBeVisible()
  await expect(hs.getByText('Only the Super Admin gives a confidential ticket to an officer.')).toBeVisible()
  await expect(hs.getByLabel('Assigned officer')).toHaveCount(0)

  // Closing a ticket needs a reason the employee will read.
  await hs.getByRole('button', { name: 'Close…' }).click()
  const closing = h.getByRole('dialog', { name: 'Close the ticket' })
  await closing.getByRole('button', { name: 'Close the ticket' }).click()
  await expect(closing.getByText(/Write at least 3 characters/)).toBeVisible()
  await shot(h, 'hr-close-dialog')
  await closing.getByRole('button', { name: 'Cancel' }).click()
  await expect(closing).toBeHidden()
  await hs.getByRole('button', { name: 'Close' }).last().click()

  // The escalation contact: a banner while nobody is named; only the Super Admin can name one.
  await h.getByRole('button', { name: 'Settings', exact: true }).click()
  const hset = h.getByRole('dialog', { name: 'Complaint settings' })
  await expect(hset.getByText('No escalation contact is named.')).toBeVisible()
  await expect(hset.getByText('Only the Super Admin can name or change the escalation contact.')).toBeVisible()
  await expect(hset.getByLabel('Escalation contact')).toHaveCount(0)
  await shot(h, 'hr-settings-readonly')
  await hset.getByRole('button', { name: 'Close' }).last().click()

  await a.getByLabel('Search tickets').fill('')
  await expect(a.getByText('No escalation contact is named.').first()).toBeVisible()
  await a.getByRole('button', { name: 'Name a contact' }).click()
  const set = a.getByRole('dialog', { name: 'Complaint settings' })
  const contact = set.getByLabel('Escalation contact')
  const hrValue = await contact.locator('option', { hasText: 'Harini Gopal' }).getAttribute('value')
  await contact.selectOption(hrValue!)
  await shot(a, 'admin-settings')
  await set.getByRole('button', { name: 'Save' }).click()
  await expect(a.getByText('Harini Gopal is now the escalation contact for complaints')).toBeVisible()
  await set.getByRole('button', { name: 'Close' }).last().click()
  await expect(a.getByText('No escalation contact is named.')).toHaveCount(0)

  // With a contact named, the ticket about HR is theirs to read as well: HR (the contact) now finds it. Clearing it takes it away again.
  await h.goto('/hrms/grievances')
  await h.getByLabel('Search tickets').fill('-0006')
  await expect(h.getByRole('list', { name: 'Tickets' }).getByRole('button', { name: /-0006/ })).toBeVisible()
  await a.getByRole('button', { name: 'Settings', exact: true }).click()
  const set2 = a.getByRole('dialog', { name: 'Complaint settings' })
  await set2.getByLabel('Escalation contact').selectOption('')
  await set2.getByRole('button', { name: 'Save' }).click()
  await expect(a.getByText('The escalation contact was cleared')).toBeVisible()
  await set2.getByRole('button', { name: 'Close' }).last().click()
  await expect(a.getByText('No escalation contact is named.').first()).toBeVisible()
  await h.goto('/hrms/grievances')
  await h.getByLabel('Search tickets').fill('-0006')
  await expect(h.getByText('No tickets match')).toBeVisible()
})

test('HR exports the inbox as a CSV without names or text, and the landing page counts only what HR may read', async () => {
  const h = who.hr.page
  await h.goto('/hrms/grievances')
  const [download] = await Promise.all([h.waitForEvent('download'), h.getByRole('button', { name: 'Export CSV' }).click()])
  expect(download.suggestedFilename()).toMatch(/^grievances-\d{4}-\d{2}-\d{2}\.csv$/)
  const text = await (await import('node:fs/promises')).readFile((await download.path())!, 'utf8')
  const lines = text.replace(/^\uFEFF/, '').trim().split('\n')
  expect(lines[0]).toContain('Ticket id')
  expect(lines[0]).not.toMatch(/subject|description|name/i)
  expect(text).toContain(T.feedback)
  expect(text).toContain(T.harassment) // the Super Admin gave it to HR
  expect(text).not.toMatch(/-0006/) // the ticket about HR is not HR's to read
  expect(text).not.toContain(T.feedbackSubject)
  expect(text).not.toContain(T.sender) // no sender name
  await expect(h.getByText(/Exported \d+ tickets?\. The file has no employee names and no text/)).toBeVisible()

  // The landing page: one tile, with the counts the overview returns.
  await h.goto('/hrms')
  const tile = h.getByRole('link', { name: 'Complaints & Grievances: open' })
  await expect(tile).toBeVisible()
  await expect(tile).toContainText('Not assigned')
  await expect(tile).toContainText('Reopening asked for')
  await shot(h, 'hr-home')
})

test('a manager and a partner login cannot open the inbox', async ({ browser }) => {
  who.manager = await person(browser, 'manager@demo.local')
  const m = who.manager.page
  await m.goto('/hrms/grievances')
  await expect(m.getByText('This page is for HR only')).toBeVisible()
  await expect(m.getByRole('heading', { name: 'Complaints & Grievances' })).toHaveCount(0)
  await expect(menu(m).getByRole('link', { name: /Complaints & Grievances/ })).toHaveCount(0)
  await expect(menu(m).getByRole('link', { name: /^Feedback & Complaints/ })).toBeVisible()
  // The manager's own ticket (the harassment sample) is theirs to follow, and nobody else's is in the list.
  await m.goto('/hrms/feedback')
  const mine = m.getByRole('list', { name: 'My tickets' })
  await expect(mine.getByRole('button', { name: /Remarks made in team meetings/ })).toBeVisible()
  await expect(m.getByText('The office laptop is very slow')).toHaveCount(0)
  await expect(m.getByText(T.feedbackSubject)).toHaveCount(0)
  await mine.getByRole('button', { name: /Remarks made in team meetings/ }).click()
  const dlg = m.getByRole('dialog', { name: 'Remarks made in team meetings' })
  await expect(dlg.getByText('Looked after by Harini Gopal')).toBeVisible()
  await expect(dlg).not.toContainText(/priority/i)
  // Someone else's ticket by its address: the same words as one that does not exist.
  await dlg.getByRole('button', { name: 'Close' }).last().click()
  await m.goto(`/hrms/feedback?ticket=${'0'.repeat(24)}`)
  await expect(m.getByText('This ticket is not available')).toBeVisible()
  await who.manager.ctx.close()
  delete who.manager

  who.vendor = await person(browser, 'vendor@demo.local')
  const v = who.vendor.page
  await expect(v).toHaveURL(/\/portal/)
  await v.goto('/hrms/feedback')
  await expect(v).toHaveURL(/\/portal/)
  await v.goto('/hrms/grievances')
  await expect(v).toHaveURL(/\/portal/)
  await expect(v.getByRole('link', { name: /Feedback & Complaints|Complaints & Grievances/ })).toHaveCount(0)
  await who.vendor.ctx.close()
  delete who.vendor
})

test('the lists show a loading state, an empty state and an error with a way to try again', async () => {
  const MINE = /\/api\/v1\/hrms\/my\/feedback\?page=/
  const INBOX = /\/api\/v1\/hrms\/grievances\?sort=/
  const gate = (path: RegExp) => {
    let release = () => {}
    const held = new Promise<void>((r) => { release = r })
    return { release, route: (page: Page) => page.route(path, async (route) => { await held; await route.fallback() }) }
  }
  const e = who.staff.page
  const h = who.hr.page

  // Loading: the answer is held, so the skeleton rows can be seen.
  const mineGate = gate(MINE)
  await mineGate.route(e)
  await e.goto('/hrms/feedback')
  await expect(e.getByRole('heading', { name: 'Feedback & Complaints', level: 1 })).toBeVisible()
  await expect(e.getByRole('list', { name: 'My tickets' })).toHaveCount(0)
  await shot(e, 'employee-loading', { focus: e.getByText('My tickets').first() })
  mineGate.release()
  await expect(e.getByRole('list', { name: 'My tickets' })).toBeVisible()
  await e.unroute(MINE)

  const inboxGate = gate(INBOX)
  await inboxGate.route(h)
  await h.goto('/hrms/grievances')
  await expect(h.getByRole('heading', { name: 'Complaints & Grievances', level: 1 })).toBeVisible()
  await expect(h.getByRole('list', { name: 'Tickets' })).toHaveCount(0)
  await shot(h, 'hr-loading', { focus: h.getByLabel('Search tickets') })
  inboxGate.release()
  await expect(h.getByRole('list', { name: 'Tickets' })).toBeVisible()
  await h.unroute(INBOX)

  // Empty: a filter that matches nothing says so, and says what to do.
  await e.getByLabel('Show tickets that are').selectOption({ label: 'Waiting for your reply' })
  await expect(e.getByText('No ticket is like that')).toBeVisible()
  await shot(e, 'employee-empty-filter', { focus: e.getByText('No ticket is like that') })
  await e.getByLabel('Show tickets that are').selectOption({ label: 'All tickets' })
  await h.getByLabel('Search tickets').fill('zzzz-no-such-ticket')
  await expect(h.getByText('No tickets match')).toBeVisible()
  await shot(h, 'hr-empty-filter', { focus: h.getByText('No tickets match') })
  await h.getByRole('button', { name: 'Clear the filters' }).click()
  await expect(h.getByRole('list', { name: 'Tickets' })).toBeVisible()

  // Error: the server fails; the page says so in words and offers to try again, and the retry works once the server is back.
  expected = new Set([500])
  try {
    const fail = (route: Route) => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'INTERNAL', message: 'The server could not answer just now.' } }) })
    await e.route(MINE, fail)
    await e.goto('/hrms/feedback')
    await expect(e.getByText('Could not load this data')).toBeVisible({ timeout: 20_000 })
    await expect(e.getByText('The server could not answer just now.')).toBeVisible()
    await shot(e, 'employee-error', { focus: e.getByText('Could not load this data') })
    await e.unroute(MINE)
    await e.getByRole('button', { name: 'Try again' }).click()
    await expect(e.getByRole('list', { name: 'My tickets' })).toBeVisible()

    await h.route(INBOX, fail)
    await h.goto('/hrms/grievances')
    await expect(h.getByText('Could not load this data')).toBeVisible({ timeout: 20_000 })
    await shot(h, 'hr-error', { focus: h.getByText('Could not load this data') })
    await h.unroute(INBOX)
    await h.getByRole('button', { name: 'Try again' }).click()
    await expect(h.getByRole('list', { name: 'Tickets' })).toBeVisible()
  } finally {
    await e.unroute(MINE).catch(() => undefined)
    await h.unroute(INBOX).catch(() => undefined)
    expected = new Set()
  }
})

test('on a phone the pages fit the screen and every control can be tapped', async () => {
  // Only what is on these pages: the buttons, links and fields a thumb must hit are at least 36 px high.
  const small = async (page: Page) => {
    await page.waitForTimeout(500) // a dialog grows into place when it opens: measure it once it has
    return page.evaluate(() => {
      const found: string[] = []
      const q = 'main button, main a[href], main select, main input:not([type=radio]):not([type=checkbox]):not([type=file]), main textarea, [role=dialog] button, [role=dialog] select, [role=dialog] input:not([type=radio]):not([type=checkbox]):not([type=file]), [role=dialog] textarea, [role=dialog] summary'
      for (const el of document.querySelectorAll<HTMLElement>(q)) {
        const r = el.getBoundingClientRect()
        const hidden = r.width === 0 || r.height === 0 || getComputedStyle(el).visibility === 'hidden' || el.closest('[aria-hidden=true]')
        const shared = el.getAttribute('aria-label') === 'Close' || /^(Previous|Next) page$/.test(el.getAttribute('aria-label') || '')
        if (!hidden && !shared && r.height < 35.5) found.push(`${el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 40)}" ${Math.round(r.width)}x${Math.round(r.height)}`)
      }
      return found
    })
  }
  const e = who.staff.page
  await e.setViewportSize({ width: 390, height: 844 })
  await e.goto('/hrms/feedback')
  await expect(e.getByRole('heading', { name: 'Feedback & Complaints', level: 1 })).toBeVisible()
  expect(await e.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  expect(await small(e), 'employee page').toEqual([])
  await e.getByRole('button', { name: /^Send a confidential complaint/ }).click()
  const form = e.getByRole('dialog', { name: 'Send a confidential complaint' })
  await expect(form).toBeVisible()
  expect(await e.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  expect(await small(e), 'complaint form').toEqual([])
  await form.getByRole('button', { name: 'Cancel' }).click()
  await e.getByRole('list', { name: 'My tickets' }).getByRole('button', { name: new RegExp(T.complaint) }).click()
  await expect(e.getByRole('dialog', { name: T.complaintSubject })).toBeVisible()
  expect(await e.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  expect(await small(e), 'employee ticket').toEqual([])
  await e.keyboard.press('Escape')
  await e.setViewportSize({ width: 1440, height: 900 })

  const h = who.hr.page
  await h.setViewportSize({ width: 390, height: 844 })
  await h.goto('/hrms/grievances')
  await expect(h.getByRole('heading', { name: 'Complaints & Grievances', level: 1 })).toBeVisible()
  await expect(h.getByRole('list', { name: 'Tickets' })).toBeVisible()
  expect(await h.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  expect(await small(h), 'inbox').toEqual([])
  await h.getByRole('list', { name: 'Tickets' }).getByRole('button', { name: new RegExp(T.complaint) }).click()
  const sheet = h.getByRole('dialog', { name: T.complaint })
  await expect(sheet.getByText(T.complaintSubject)).toBeVisible()
  expect(await h.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  expect(await small(h), 'officer ticket').toEqual([])
  await h.keyboard.press('Escape')
  await h.setViewportSize({ width: 1440, height: 900 })
})

// ---------- Review of the screens: keyboard, screen reader, long names, refusals ----------

/** A question has taken focus into itself: only then does Escape belong to it (a key pressed in the instant it opens goes to the form under it). */
/**
 * The question has focus inside it and has finished opening. The second part is the honest wait: a question that has only just been drawn is not yet
 * the top layer for Escape (Radix adds it to its stack after it mounts and re-renders the layers one turn later), so an Escape sent the moment it
 * is visible can be ignored. That showed up as this test's flake, about one run in four on a busy computer. The question's opening animation is
 * over many turns later.
 */
const inside = async (question: Locator) => {
  await expect(question.locator(':focus')).toHaveCount(1)
  await question.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished.catch(() => undefined))))
}

test('keyboard focus stays where the person is: after a priority change, a move, a question about sending, and a question about throwing a form away', async () => {
  const e = who.staff.page
  const h = who.hr.page
  await e.goto('/hrms/feedback')
  await expect(e.getByRole('list', { name: 'My tickets' })).toBeVisible()

  // The question "Throw away what you wrote?" gives focus back to the field the person was in when they dismiss it.
  const start = e.getByRole('button', { name: /^Send feedback/ })
  await start.focus()
  await e.keyboard.press('Enter')
  const form = e.getByRole('dialog', { name: 'Send feedback' })
  const subject = form.getByLabel('Subject', { exact: true })
  await subject.fill('Only typed')
  await subject.focus()
  await e.keyboard.press('Escape')
  const question = e.getByRole('dialog', { name: 'Throw away what you wrote?' })
  await expect(question).toBeVisible()
  await inside(question)
  await e.keyboard.press('Escape')
  await expect(question).toBeHidden()
  await expect(subject).toBeFocused()
  await e.keyboard.press('Escape')
  await question.getByRole('button', { name: 'Throw it away' }).click()
  await expect(form).toBeHidden()
  await expect(start).toBeFocused()

  // A ticket to work on.
  const sub = `Review focus ${stamp()}`
  await start.click()
  await form.getByLabel('What kind of feedback?').selectOption({ label: 'General feedback' })
  await subject.fill(sub)
  await form.getByLabel('Description', { exact: true }).fill('A ticket for the keyboard checks of the review: where focus goes.')
  await form.getByRole('button', { name: 'Send feedback' }).click()
  const mine = e.getByRole('dialog', { name: sub })
  await expect(mine).toBeVisible()
  T.review = ticketIdIn((await mine.textContent()) || '')
  T.reviewSubject = sub
  T.reviewId = new URL(e.url()).searchParams.get('ticket') || ''
  expect(T.reviewId).toMatch(/^[a-f0-9]{24}$/)
  // Focus is inside the ticket that has just opened, not left behind on the page.
  expect(await e.evaluate(() => Boolean(document.activeElement?.closest('[role=dialog]')))).toBe(true)
  await mine.getByRole('button', { name: 'Close' }).last().click()

  // HR opens it with the keyboard.
  await h.goto('/hrms/grievances')
  await h.getByLabel('Search tickets').fill(T.review)
  const inbox = h.getByRole('list', { name: 'Tickets' })
  const row = inbox.getByRole('button', { name: new RegExp(T.review) })
  await expect(row).toBeVisible()
  await row.focus()
  await h.keyboard.press('Enter')
  const sheet = h.getByRole('dialog', { name: T.review })
  const handle = sheet.getByRole('region', { name: 'Handle this ticket' })
  await expect(handle).toBeVisible()

  // Changing the priority with the arrow keys: the select is locked while it saves and must get focus back.
  const priority = handle.getByLabel('Priority')
  await priority.focus()
  await h.keyboard.press('ArrowDown')
  await expect(h.getByText(/Priority set to/)).toBeVisible()
  await expect(priority).toBeFocused()

  // A move that removes the pressed button leaves focus on the panel of actions, inside the sheet.
  const move = handle.getByRole('button', { name: 'Move to in review' })
  await move.focus()
  await h.keyboard.press('Enter')
  await expect(h.getByText('Moved to in review')).toBeVisible()
  await expect(handle).toBeFocused()

  // The question before a reply goes out: Escape and Cancel give focus back to the button that asked.
  await sheet.getByLabel('Your reply to the employee').fill('We are looking into it.')
  const send = sheet.getByRole('button', { name: 'Send reply' })
  await send.focus()
  await h.keyboard.press('Enter')
  const sure = h.getByRole('dialog', { name: 'Send this to the employee?' })
  await expect(sure).toBeVisible()
  await inside(sure)
  await h.keyboard.press('Escape')
  await expect(sure).toBeHidden()
  await expect(send).toBeFocused()
  await send.click()
  await sure.getByRole('button', { name: 'Cancel' }).click()
  await expect(send).toBeFocused()
  // Closing the sheet with a reply still typed asks first. "Keep writing" leaves the words where they were; throwing them away closes the sheet
  // and puts focus back on the row that opened it.
  await h.keyboard.press('Escape')
  const drop = h.getByRole('dialog', { name: 'Throw away what you wrote?' })
  await expect(drop).toBeVisible()
  await inside(drop)
  await drop.getByRole('button', { name: 'Keep writing' }).click()
  await expect(drop).toBeHidden()
  await expect(sheet).toBeVisible()
  await expect(sheet.getByLabel('Your reply to the employee')).toHaveValue('We are looking into it.')
  await h.keyboard.press('Escape')
  await expect(drop).toBeVisible()
  await drop.getByRole('button', { name: 'Throw it away' }).click()
  await expect(sheet).toBeHidden()
  await expect(row).toBeFocused()
  await h.getByLabel('Search tickets').fill('')
})

test('focus comes back to the row that opened a ticket even while the question that closed it is still fading out', async () => {
  const h = who.hr.page
  await h.goto('/hrms/grievances')
  await h.getByLabel('Search tickets').fill(T.review)
  const row = h.getByRole('list', { name: 'Tickets' }).getByRole('button', { name: new RegExp(T.review) })
  await row.focus()
  await h.keyboard.press('Enter')
  const sheet = h.getByRole('dialog', { name: T.review })
  await expect(sheet.getByRole('region', { name: 'Handle this ticket' })).toBeVisible()
  // Every question leaves slowly here (it is 180 ms in the app, and longer on a busy computer), so the sheet is gone long before the question is.
  const slow = await h.addStyleTag({ content: ".dlg[data-state='closed'] { animation-duration: 1500ms !important }" })
  await sheet.getByLabel('Your reply to the employee').fill('Words that are thrown away.')
  await h.keyboard.press('Escape')
  const drop = h.getByRole('dialog', { name: 'Throw away what you wrote?' })
  await expect(drop).toBeVisible()
  await drop.getByRole('button', { name: 'Throw it away' }).click()
  await expect(sheet).toBeHidden()
  await expect(drop).toBeHidden({ timeout: 10_000 })
  await expect(row).toBeFocused()
  await slow.evaluate((el) => (el as Element).remove())
  await h.getByLabel('Search tickets').fill('')
})

test('long names do not push the pages sideways, and an inbox row says its priority, its sender and who has it', async () => {
  const h = who.hr.page
  const long = 'Q'.repeat(90)
  const listed = /\/api\/v1\/hrms\/grievances\?sort=/
  await h.route(listed, async (route) => {
    const res = await route.fetch()
    const j = (await res.json()) as { data: { items: { sensitive: boolean; submittedBy: { name: string } | null; assignedTo: unknown }[] } }
    j.data.items = j.data.items.map((i, n) => (n === 0 ? { ...i, submittedBy: i.submittedBy && { ...i.submittedBy, name: long }, assignedTo: { id: 'a'.repeat(24), name: long, title: 'HR' } } : i))
    await route.fulfill({ response: res, json: j })
  })
  try {
    await h.setViewportSize({ width: 390, height: 844 })
    await h.goto('/hrms/grievances')
    const inbox = h.getByRole('list', { name: 'Tickets' })
    await expect(inbox).toBeVisible()
    await expect(inbox.getByRole('button').first()).toContainText(long)
    expect(await h.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    // A screen reader hears what the eye sees: where it is, how urgent, from whom, and who has it.
    await expect(inbox.getByRole('button').first()).toHaveAccessibleName(new RegExp(`priority.*assigned to ${long}\\. Open it$`))
    await expect(inbox.getByRole('button', { name: /priority.*, not assigned\. Open it$/ }).first()).toBeVisible()
    await expect(inbox.getByRole('button', { name: /^GRV-\d{4}-\d{4}: .*, confidential, .*Open it$/ }).first()).toBeVisible()
  } finally {
    await h.unroute(listed)
    await h.setViewportSize({ width: 1440, height: 900 })
  }
})

test('a refused move is put in words, the employee page reads again after a refusal, a lost form request says so, and a cut export says so', async () => {
  const e = who.staff.page
  const h = who.hr.page
  expected = new Set([409, 500])
  try {
    // HR: the server refuses a move because someone else changed the ticket; the words are the ones HR reads, not codes.
    await h.goto(`/hrms/grievances?ticket=${T.reviewId}`)
    const sheet = h.getByRole('dialog', { name: T.review })
    await expect(sheet.getByRole('region', { name: 'Handle this ticket' })).toBeVisible()
    await h.route(`**/api/v1/hrms/grievances/${T.reviewId}/status`, (route) =>
      route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: { code: 'CONFLICT', message: 'A ticket that is “closed” cannot go to “waiting_employee” (it can go to: reopen_requested)' } }) }),
    )
    await sheet.getByRole('button', { name: 'Wait for the employee’s reply' }).click()
    const toast = h.locator('[data-sonner-toast]').filter({ hasText: 'cannot go to' })
    await expect(toast).toContainText('cannot go to “waiting for the employee” (it can go to: reopening asked for)')
    await expect(toast).not.toContainText('_')
    await h.unroute(`**/api/v1/hrms/grievances/${T.reviewId}/status`)
    await sheet.getByRole('button', { name: 'Close' }).last().click()

    // HR: an export the server cut at its limit says that it was cut.
    await h.route('**/api/v1/hrms/grievances/export*', (route) =>
      route.fulfill({ status: 200, headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="grievances-test.csv"', 'X-Row-Count': '5000', 'X-Truncated': 'true' }, body: 'Ticket\nGRV-2027-0001\n' }),
    )
    await h.getByRole('button', { name: 'Export CSV' }).click()
    await expect(h.getByText(/The file holds only the first 5000 tickets: more match\. Narrow the filters/)).toBeVisible()
    await h.unroute('**/api/v1/hrms/grievances/export*')

    // The employee: a reply the server refuses because the ticket moved on is followed by a fresh read of it.
    await e.goto(`/hrms/feedback?ticket=${T.reviewId}`)
    const mine = e.getByRole('dialog', { name: T.reviewSubject })
    await expect(mine).toBeVisible()
    let reads = 0
    e.on('request', (r) => { if (r.method() === 'GET' && r.url().endsWith(`/my/feedback/${T.reviewId}`)) reads++ })
    await e.route(`**/api/v1/hrms/my/feedback/${T.reviewId}/reply`, (route) =>
      route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: { code: 'CONFLICT', message: 'This ticket is closed: there is nobody to reply to until it is reopened' } }) }),
    )
    const before = reads
    await mine.getByLabel(/^(Add to this ticket|Your reply to HR)$/).fill('A reply the server will refuse')
    await mine.getByRole('button', { name: 'Send reply' }).click()
    await expect(e.getByText('This ticket is closed: there is nobody to reply to until it is reopened')).toBeVisible()
    await expect.poll(() => reads).toBeGreaterThan(before)
    await e.unroute(`**/api/v1/hrms/my/feedback/${T.reviewId}/reply`)
    await mine.getByRole('button', { name: 'Close' }).last().click()

    // The employee: when the form's options cannot be read, the page says so and offers another try (the buttons wait for them).
    const options = /\/api\/v1\/hrms\/my\/feedback\?limit=1$/
    await e.route(options, (route) => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'INTERNAL', message: 'The server could not answer just now.' } }) }))
    await e.goto('/hrms/feedback')
    await expect(e.getByRole('list', { name: 'My tickets' })).toBeVisible()
    const lost = e.getByRole('alert').filter({ hasText: 'Could not load this data' })
    await expect(lost).toBeVisible({ timeout: 20_000 })
    await expect(lost).toContainText('The server could not answer just now.')
    await expect(e.getByRole('button', { name: /^Send feedback/ })).toBeDisabled()
    await e.unroute(options)
    await lost.getByRole('button', { name: 'Try again' }).click()
    await expect(e.getByRole('button', { name: /^Send feedback/ })).toBeEnabled()
    await expect(lost).toHaveCount(0)
  } finally {
    expected = new Set()
    await h.unroute('**/api/v1/hrms/grievances/export*').catch(() => undefined)
    await e.unroute(/\/api\/v1\/hrms\/my\/feedback\?limit=1$/).catch(() => undefined)
  }
})

/**
 * The id a notification link carries (/hrms/feedback?ticket=<id>): the ticket's own id, as the address shows it once the person opens the ticket from
 * their own list. (It was read from the list's network response, which a page that was still loading or refreshing could take away: "response body
 * not available for a response that was navigated away from".)
 */
async function ticketLinkId(page: Page, ticketId: string) {
  await page.goto('/hrms/feedback')
  await page.getByRole('list', { name: 'My tickets' }).getByRole('button', { name: new RegExp(ticketId) }).click()
  await expect(page).toHaveURL(/[?&]ticket=[a-f0-9]{24}/)
  const id = new URL(page.url()).searchParams.get('ticket') || ''
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  return id
}
