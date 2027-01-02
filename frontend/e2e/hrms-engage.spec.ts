import type { Browser, Page } from '@playwright/test'
import { test, expect, signIn } from './fixtures'

/**
 * Human Resources, phases H0 and H1: the menu group and landing page, the audit history, company news
 * and company events. HR (hr@demo.local) and the Super Admin run everything; every other employee only
 * reads the news and answers event invitations; a partner (vendor@demo.local) sees none of it.
 *
 * The demo company starts with posts and events written by HR in every state (backend/src/modules/hrms/seed.js):
 * a draft "Revised leave policy (draft for review)", a scheduled "Annual day greetings", the events "Team lunch
 * at the Head Office" and "Night-vision camera training", and the past "Safety training day" with attendance
 * marked. Live seeded notices drop out of the feed on their last day, so the tests that need one write their own
 * with a unique name; a second run does not clash.
 */

const stamp = () => String(Date.now() % 100000)
const dayAhead = (days: number) => new Date(Date.now() + days * 864e5).toISOString().slice(0, 10)

/** A second person, in a browser of their own, signed in. Close the context when done. */
async function otherPerson(browser: Browser, email: string) {
  const ctx = await browser.newContext()
  const page = await ctx.newPage()
  await signIn(page, email)
  return { ctx, page }
}

/** The sidebar. */
const menu = (page: Page) => page.getByRole('navigation', { name: 'Main' })

const confirmDialog = (page: Page, name: RegExp) => page.getByRole('alertdialog').or(page.getByRole('dialog', { name }))

test('HR sees the Human Resources group with its headings, the landing page and the audit history', async ({ page, problems }) => {
  void problems
  await signIn(page, 'hr@demo.local')
  await page.goto('/hrms')
  await expect(page.getByRole('heading', { name: 'Human Resources', level: 1 })).toBeVisible()

  // The sidebar group is open on its own page and groups its pages under headings; only pages that exist are in it.
  const nav = menu(page)
  await expect(nav.getByRole('link', { name: 'Human Resources' })).toBeVisible()
  const engagement = nav.getByRole('group', { name: 'Employee Engagement' })
  await expect(engagement.getByRole('link', { name: /^Company News/ })).toBeVisible()
  await expect(engagement.getByRole('link', { name: /^Company Events/ })).toBeVisible()
  await expect(nav.getByRole('group', { name: 'Administration' }).getByRole('link', { name: 'Audit History' })).toBeVisible()
  await expect(nav.getByRole('group', { name: 'Exit Management' }).getByRole('link', { name: /^Resignations/ })).toBeVisible()

  // The landing page: a card for each area, with counts read from the server.
  const news = page.getByRole('link', { name: 'Company News & Announcements: open' })
  await expect(news).toBeVisible()
  await expect(news).toContainText('Waiting for acknowledgement')
  await expect(news).toContainText('Drafts')
  await expect(page.getByRole('link', { name: 'Company Events: open' })).toContainText('Coming up')
  await expect(page.getByRole('link', { name: 'Audit History: open' })).toContainText('Latest action')

  // The audit history: real rows or an honest empty state; a filter that matches nothing says so.
  await page.getByRole('link', { name: 'Audit History: open' }).click()
  await expect(page).toHaveURL(/\/hrms\/audit$/)
  await expect(page.getByRole('heading', { name: 'HR audit history' })).toBeVisible()
  await expect(page.getByRole('list', { name: 'HR actions' }).or(page.getByText('Nothing has been recorded yet'))).toBeVisible()
  await page.getByLabel('Search the history').fill('zzzz no such words zzzz')
  await expect(page.getByText('Nothing matches these filters')).toBeVisible()
  await page.getByLabel('Search the history').fill('')

  // A "to" day before the "from" day is refused in words, not by an empty list.
  await page.getByLabel('From (day)').fill(dayAhead(0))
  await page.getByLabel('To (day)').fill(dayAhead(-3))
  await expect(page.getByText('The first day must not be after the last day')).toBeVisible()

  // On a phone the All pages sheet carries the same group and headings, and the page does not scroll sideways.
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/hrms')
  await expect(page.getByRole('heading', { name: 'Human Resources', level: 1 })).toBeVisible()
  await page.getByRole('button', { name: /^More/ }).click()
  const sheet = page.getByRole('dialog', { name: 'All pages' })
  const group = sheet.getByRole('group', { name: 'Human Resources' })
  await expect(group.getByRole('group', { name: 'Employee Engagement' })).toBeVisible()
  await expect(group.getByRole('group', { name: 'Administration' })).toBeVisible()
  await page.keyboard.press('Escape')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
})

test('HR posts an announcement, an employee reads, acknowledges and comments, HR tracks it and reminds', async ({ page, browser, problems }) => {
  void problems
  const title = `Safety notice ${stamp()}`
  await signIn(page, 'hr@demo.local')
  await page.goto('/hrms/updates')
  await expect(page.getByRole('heading', { name: 'Company News & Announcements' })).toBeVisible()
  await expect(page.getByRole('tablist', { name: 'View' }).getByRole('tab', { name: 'Manage announcements' })).toHaveAttribute('aria-selected', 'true')

  // The seeded pinned notice is live; the draft is under Drafts, not in the live list.
  const list = page.getByRole('list', { name: 'Announcements' })
  await expect(list.getByRole('button', { name: 'Revised leave policy (draft for review): open' })).toHaveCount(0)
  await page.getByRole('radiogroup', { name: 'Show' }).getByRole('radio', { name: /^Drafts/ }).click()
  await expect(list.getByRole('button', { name: 'Revised leave policy (draft for review): open' })).toBeVisible()
  await page.getByRole('radiogroup', { name: 'Show' }).getByRole('radio', { name: /^Live/ }).click()

  // Writing one: a missing title and description are refused in words, then it is published at once.
  await page.getByRole('button', { name: 'New announcement' }).first().click()
  const form = page.getByRole('dialog', { name: 'New announcement' })
  await form.getByRole('radiogroup', { name: 'When it goes out' }).getByRole('radio', { name: 'Publish now' }).click()
  await form.getByRole('button', { name: 'Publish', exact: true }).click()
  await expect(form.getByText('Give the announcement a title')).toBeVisible()
  await expect(form.getByText('Write the announcement')).toBeVisible()
  await form.getByLabel('Title').fill(title)
  await form.getByLabel('Description').fill('Wear your safety shoes on every site visit from Monday. Ask your branch admin if you need a pair.')
  await form.getByRole('switch', { name: 'Ask employees to acknowledge it' }).click()
  await expect(form.getByRole('switch', { name: 'Ask employees to acknowledge it' })).toHaveAttribute('aria-checked', 'true')
  await expect(form.getByRole('radio', { name: 'Every employee' })).toBeChecked()
  // The file picker is real: it has an input for files, with its own name.
  await expect(form.getByLabel('Attach files to the announcement')).toBeAttached()
  await form.getByRole('button', { name: 'Publish', exact: true }).click()
  await expect(form).toBeHidden()
  // Honest about the channel: told in the app, nothing emailed.
  await expect(page.getByText(/Published\..*Nothing is emailed/)).toBeVisible()
  // The new post opens in its own panel straight away; closing it shows it in the live list.
  const opened = page.getByRole('dialog', { name: title })
  await expect(opened).toBeVisible()
  await opened.getByRole('button', { name: 'Close' }).last().click()
  await expect(opened).toBeHidden()
  await expect(list.getByRole('button', { name: `${title}: open` })).toBeVisible()

  // An employee sees it in the feed, opens it, acknowledges it and comments.
  const emp = await otherPerson(browser, 'staff@demo.local')
  try {
    const e = emp.page
    await e.goto('/hrms/updates')
    await expect(e.getByRole('heading', { name: 'Company Updates' })).toBeVisible()
    // An employee has no manage tools on this page.
    await expect(e.getByRole('button', { name: 'New announcement' })).toHaveCount(0)
    await expect(e.getByRole('tablist', { name: 'View' })).toHaveCount(0)
    const card = e.getByRole('list', { name: 'Company updates' }).getByRole('button', { name: `${title}: read it` })
    await expect(card).toBeVisible()
    await card.click()
    const reader = e.getByRole('dialog', { name: title })
    await expect(reader.getByText('Wear your safety shoes on every site visit')).toBeVisible()
    await reader.getByRole('button', { name: 'I have read and understood' }).click()
    await expect(e.getByText('Thank you: HR can see that you have read it')).toBeVisible()
    await expect(reader.getByText(/You acknowledged this on/)).toBeVisible()
    await reader.getByLabel('Write a comment').fill('Understood, I will collect my pair on Monday.')
    await reader.getByRole('button', { name: 'Post comment' }).click()
    await expect(reader.getByText('Understood, I will collect my pair on Monday.')).toBeVisible()
    await reader.getByRole('button', { name: 'Close' }).first().click()

    // The same person can filter to what still needs them: this one is done, so it is not under To acknowledge any more.
    await e.getByRole('radiogroup', { name: 'Show' }).getByRole('radio', { name: /^To acknowledge/ }).click()
    await expect(e.getByRole('list', { name: 'Company updates' }).getByRole('button', { name: `${title}: read it` })).toHaveCount(0)
  } finally {
    await emp.ctx.close()
  }

  // HR: who has read it, the reminder, the comment, then archive.
  await list.getByRole('button', { name: `${title}: open` }).click()
  const sheet = page.getByRole('dialog', { name: title })
  await sheet.getByRole('tab', { name: 'Who has read it' }).click()
  await expect(sheet.getByText('Acknowledged', { exact: true }).first()).toBeVisible()
  await sheet.getByLabel('Search people').fill('staff')
  await expect(sheet.getByRole('list', { name: 'People and what they have done' })).toBeVisible()
  await sheet.getByLabel('Search people').fill('')
  await sheet.getByRole('button', { name: 'Remind them' }).click()
  await expect(page.getByText(/Reminded .* in the app\. Nothing is emailed\./)).toBeVisible()
  await sheet.getByRole('tab', { name: /^Comments/ }).click()
  await expect(sheet.getByText('Understood, I will collect my pair on Monday.')).toBeVisible()
  await sheet.getByRole('tab', { name: 'Announcement' }).click()
  await sheet.getByRole('button', { name: 'Archive' }).click()
  await confirmDialog(page, /^Archive “/).getByRole('button', { name: 'Archive', exact: true }).click()
  await expect(page.getByText('Archived', { exact: true }).first()).toBeVisible()
})

test('HR creates an event, an employee answers, HR sees the answer and marks attendance of a past event', async ({ page, browser, problems }) => {
  void problems
  const name = `Safety walk ${stamp()}`
  await signIn(page, 'hr@demo.local')
  await page.goto('/hrms/events')
  await expect(page.getByRole('heading', { name: 'Company Events' })).toBeVisible()
  const events = page.getByRole('list', { name: 'Events' })
  await expect(events.getByRole('button', { name: 'Team lunch at the Head Office: open' })).toBeVisible()

  // Create one for everybody a week from now, invitations sent straight away.
  await page.getByRole('button', { name: 'New event' }).first().click()
  const form = page.getByRole('dialog', { name: 'New event' })
  await form.getByLabel('Event name').fill(name)
  await form.getByLabel('Starts (India time)').fill(`${dayAhead(7)}T10:00`)
  await form.getByLabel('Ends (optional)').fill(`${dayAhead(7)}T12:00`)
  await form.getByLabel('Place').fill('Head Office terrace')
  await form.getByLabel('Description').fill('A walk round the building to check exits, extinguishers and assembly points.')
  await expect(form.getByLabel('Choose the invitation picture')).toBeAttached()
  await expect(form.getByRole('list', { name: 'Reminders' })).toBeVisible()
  await form.getByRole('radiogroup', { name: 'When the invitations go out' }).getByRole('radio', { name: 'Publish now' }).click()
  await form.getByRole('button', { name: 'Publish and invite' }).click()
  await expect(form).toBeHidden()
  await expect(page.getByText(/Nothing is emailed/).first()).toBeVisible()
  // The new event opens in its own panel straight away; closing it shows it in the list.
  const openedEvent = page.getByRole('dialog', { name })
  await expect(openedEvent).toBeVisible()
  await openedEvent.getByRole('button', { name: 'Close' }).last().click()
  await expect(openedEvent).toBeHidden()
  await expect(events.getByRole('button', { name: `${name}: open` })).toBeVisible()

  // An employee sees the invitation and says they are coming; pressing it again takes the answer back.
  const emp = await otherPerson(browser, 'staff@demo.local')
  try {
    const e = emp.page
    await e.goto('/hrms/events')
    await expect(e.getByRole('heading', { name: 'Company Events' })).toBeVisible()
    await expect(e.getByRole('button', { name: 'New event' })).toHaveCount(0)
    const answer = e.getByRole('group', { name: `Your answer to ${name}` })
    await expect(answer).toBeVisible()
    await answer.getByRole('button', { name: 'Attending', exact: true }).click()
    await expect(e.getByText('Marked as attending: HR can see it')).toBeVisible()
    await expect(answer.getByRole('button', { name: 'Attending', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await answer.getByRole('button', { name: 'Not attending' }).click()
    await expect(answer.getByRole('button', { name: 'Not attending' })).toHaveAttribute('aria-pressed', 'true')
    await answer.getByRole('button', { name: 'Attending', exact: true }).click()
    await expect(answer.getByRole('button', { name: 'Attending', exact: true })).toHaveAttribute('aria-pressed', 'true')
    // Past events are in their own group.
    await e.getByRole('radiogroup', { name: 'When' }).getByRole('radio', { name: 'Past events' }).click()
    await expect(e.getByRole('list', { name: 'Company events' }).getByRole('button', { name: 'Safety training day: see the details' })).toBeVisible()
  } finally {
    await emp.ctx.close()
  }

  // HR sees who is coming.
  await events.getByRole('button', { name: `${name}: open` }).click()
  const sheet = page.getByRole('dialog', { name })
  await sheet.getByRole('tab', { name: /^Invitees/ }).click()
  await sheet.getByRole('radiogroup', { name: 'Answer' }).getByRole('radio', { name: 'Attending', exact: true }).click()
  // The event is still ahead, so attendance cannot be marked yet and the page says so.
  await expect(sheet.getByText('Attendance can be marked once the event has started.')).toBeVisible()
  await expect(sheet.getByRole('list', { name: 'Invitees' }).getByRole('group', { name: /^Attendance of / })).toHaveCount(0)
  await expect(sheet.getByRole('list', { name: 'Invitees' })).toContainText('Attending')

  // Calling the event off asks for a reason and tells the people invited.
  await sheet.getByRole('tab', { name: 'Event' }).click()
  await sheet.getByRole('button', { name: 'Cancel the event' }).click()
  const cancel = confirmDialog(page, /^Cancel “/)
  await cancel.getByLabel(/Reason/).fill('Moved to the next quarter')
  await cancel.getByRole('button', { name: 'Cancel the event' }).click()
  await expect(page.getByText(/Cancelled/).first()).toBeVisible()
  await sheet.getByRole('button', { name: 'Close' }).first().click()

  // The past "Safety training day": attendance is marked person by person, and can be put back.
  await page.getByRole('radiogroup', { name: 'Show' }).getByRole('radio', { name: /^Over/ }).click()
  await events.getByRole('button', { name: 'Safety training day: open' }).click()
  const past = page.getByRole('dialog', { name: 'Safety training day' })
  await past.getByRole('tab', { name: /^Invitees/ }).click()
  await past.getByRole('radiogroup', { name: 'Attendance' }).getByRole('radio', { name: 'Did not come' }).click()
  const person = past.getByRole('list', { name: 'Invitees' }).getByRole('group', { name: /^Attendance of / }).first()
  await expect(person).toBeVisible()
  const who = (await person.getAttribute('aria-label')) || ''
  await person.getByRole('button', { name: 'Came' }).click()
  await expect(past.getByRole('group', { name: who })).toHaveCount(0)
  await past.getByRole('radiogroup', { name: 'Attendance' }).getByRole('radio', { name: 'Came' }).click()
  await past.getByRole('group', { name: who }).getByRole('button', { name: 'Did not come' }).click()
  await expect(past.getByRole('group', { name: who })).toHaveCount(0)
  await past.getByRole('radiogroup', { name: 'Attendance' }).getByRole('radio', { name: 'Did not come' }).click()
  await expect(past.getByRole('group', { name: who }).getByRole('button', { name: 'Did not come' })).toHaveAttribute('aria-pressed', 'true')
})

test('an ordinary employee sees only Company Updates and Company Events, on a computer and on a phone', async ({ page, problems }) => {
  void problems
  await signIn(page, 'sales@demo.local')

  // Flat menu entries: no Human Resources group, no landing page, no audit history.
  await page.goto('/hrms/updates')
  const nav = menu(page)
  await expect(nav.getByRole('link', { name: /^Company Updates/ })).toBeVisible()
  await expect(nav.getByRole('link', { name: /^Company Events/ })).toBeVisible()
  await expect(nav.getByRole('link', { name: 'Human Resources' })).toHaveCount(0)
  await expect(nav.getByRole('link', { name: 'Audit History' })).toHaveCount(0)
  await expect(nav.getByRole('group', { name: 'Employee Engagement' })).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'Company Updates' })).toBeVisible()

  // The feed shows live notices or says there are none; an HR-only draft and a scheduled one are never in it.
  const feed = page.getByRole('list', { name: 'Company updates' })
  await expect(feed.or(page.getByText('No company updates yet'))).toBeVisible()
  await expect(feed.getByRole('button', { name: 'Revised leave policy (draft for review): read it' })).toHaveCount(0)
  await expect(feed.getByRole('button', { name: 'Annual day greetings: read it' })).toHaveCount(0)
  await page.getByLabel('Search updates').fill('zzzz no such notice zzzz')
  await expect(page.getByText('No updates match')).toBeVisible()
  await page.getByLabel('Search updates').fill('')

  // The HR pages are not theirs: the route's gate says so in words and none of the page is drawn (and no request for HR's data is made:
  // the "problems" fixture fails the test on a refused request that shows as a console error).
  await page.goto('/hrms')
  await expect(page.getByText('This page is for HR only')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Human Resources', level: 1 })).toHaveCount(0)
  await page.goto('/hrms/audit')
  await expect(page.getByText('This page is for HR only')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'HR audit history' })).toHaveCount(0)

  // The events list has no manage tools either.
  await page.goto('/hrms/events')
  await expect(page.getByRole('heading', { name: 'Company Events' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'New event' })).toHaveCount(0)
  await expect(page.getByRole('tablist', { name: 'View' })).toHaveCount(0)

  // On a phone the feed fits the screen and the two pages are in All pages.
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/hrms/updates')
  await expect(page.getByRole('heading', { name: 'Company Updates' })).toBeVisible()
  await expect(page.getByRole('list', { name: 'Company updates' }).or(page.getByText('No company updates yet'))).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await page.getByRole('button', { name: /^More/ }).click()
  const sheet = page.getByRole('dialog', { name: 'All pages' })
  await expect(sheet.getByRole('link', { name: /^Company Updates/ })).toBeVisible()
  await expect(sheet.getByRole('link', { name: /^Company Events/ })).toBeVisible()
  await expect(sheet.getByRole('group', { name: 'Human Resources' })).toHaveCount(0)
})

test('a partner login sees none of the Human Resources pages', async ({ page, problems }) => {
  void problems
  await signIn(page, 'vendor@demo.local')
  await expect(page).toHaveURL(/\/portal/)
  await page.goto('/hrms/updates')
  await expect(page).toHaveURL(/\/portal/)
  await page.goto('/hrms/events')
  await expect(page).toHaveURL(/\/portal/)
  await expect(page.getByRole('link', { name: /Company (Updates|Events|News)/ })).toHaveCount(0)
})
