import { test, expect, signIn } from './fixtures'
import type { Page } from '@playwright/test'

/**
 * Attendance: today with the live clock, the three asks, My attendance first, the month with its
 * tiles and daily log, my requests, the apply dialogs (leave, permission, week off) and the check in /
 * out request with a location pin and a CRM customer. Every expectation is read from the API the page
 * uses, never hardcoded. Requests this spec sends are deleted at the end, so the demo data stays as it was.
 */

type Punch = { time: string } | null
type Today = { date: string; checkIn: Punch; checkOut: Punch; settings: { offices: { name: string }[]; geofence: 'flag' | 'request' | 'block' } }
type Day = { date: string; code: string; in: string | null; out: string | null; missingOut: boolean; pending: string[]; permissions: unknown[]; leaveType: string | null }
type Register = { today: string; days: Day[]; locked: boolean; rules: { shiftStart: string; shiftEnd: string; weeklyOff: number[] } }
type Req = { id: string; kind: string; from: string; to: string; workDate?: string; reason: string; status: string; decidedByName?: string }
type Customer = { id: string; name: string }

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
/** How the Today banner names where the location is checked: the one office, or "the nearest office". */
const checkedAgainst = (t: Today) => (t.settings.offices.length > 1 ? 'the nearest office' : t.settings.offices[0]?.name)
const OFFICE_AWAY ={ latitude: 13.0827, longitude: 80.2707 } // about 3 km from the demo office
const t12 = (hm: string) => {
  const [h, m] = hm.split(':').map(Number)
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`
}
const fromMin = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
const toMin = (hm: string) => { const [h, m] = hm.split(':').map(Number); return h * 60 + m }
const addMonths = (m: string, n: number) => { const d = new Date(`${m}-01T12:00:00Z`); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 7) }
/** Dates formatted by the browser, the same way the page does (en-IN). */
const label = (page: Page, d: string, opts: Intl.DateTimeFormatOptions) =>
  page.evaluate(([d, o]) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-IN', { ...(o as Intl.DateTimeFormatOptions), timeZone: 'UTC' }), [d, opts] as const)

/** Signs in as the demo admin and returns a getter for the API with the page's own token. */
async function open(page: Page) {
  const authed = page.waitForRequest((r) => r.url().includes('/api/v1/') && !!r.headers().authorization)
  await signIn(page, 'admin@demo.local')
  const h = { headers: { authorization: (await authed).headers().authorization } }
  const api = async <T,>(path: string) => {
    const r = await page.request.get(`/api/v1${path}`, h)
    expect(r.status(), path).toBe(200)
    return (await r.json()).data as T
  }
  return { h, api }
}

test('Attendance: today with a live clock, the three asks, My attendance first, the month and my requests', async ({ page, problems }) => {
  void problems
  const { api } = await open(page)
  const todayRes = page.waitForResponse((r) => r.url().endsWith('/api/v1/attendance/today') && r.ok())
  await page.goto('/attendance')
  const today = (await (await todayRes).json()).data as Today
  await expect(page.getByRole('heading', { name: 'Attendance', level: 1 })).toBeVisible()
  await expect(page.getByText('Month-wise attendance, leave & permission')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Special leave given' })).toBeVisible()

  const banner = page.getByRole('region', { name: 'Today' })
  await test.step('today: checked in or not, the live clock, in / out / worked and the button', async () => {
    const headline = today.checkOut ? 'You are checked out' : today.checkIn ? 'You are checked in' : null
    if (headline) await expect(banner.getByRole('heading', { name: headline })).toBeVisible()
    await expect(banner).toContainText(await label(page, today.date, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }))
    const clock = banner.getByTestId('clock')
    await expect(clock).toHaveText(/^\d{1,2}:\d{2}:\d{2}\s?(am|pm)$/i)
    const first = await clock.textContent()
    await expect.poll(() => clock.textContent(), { timeout: 4000, message: 'the clock ticks every second' }).not.toBe(first)
    await expect(banner).toContainText(`In ${today.checkIn ? t12(today.checkIn.time) : '—'}`)
    await expect(banner).toContainText(`Out ${today.checkOut ? t12(today.checkOut.time) : '—'}`)
    await expect(banner).toContainText('Worked')
    if (today.checkIn && !today.checkOut) await expect(banner.getByRole('button', { name: 'Check out', exact: true })).toBeVisible()
    if (!today.checkIn) await expect(banner.getByRole('button', { name: 'Check in', exact: true })).toBeVisible()
    const office = checkedAgainst(today)
    if (office) await expect(banner).toContainText(office) // where the location is checked
  })

  await test.step('the three asks, and the tabs with My attendance first and selected', async () => {
    for (const name of ['Apply leave Full or half days off', 'Apply permission Morning or evening', 'Attendance request Outside office / forgot']) {
      await expect(page.getByRole('button', { name, exact: true })).toBeVisible()
    }
    const tabs = page.getByRole('tab')
    await expect(tabs.first()).toHaveText('My attendance')
    await expect(tabs.first()).toHaveAttribute('aria-selected', 'true')
    const waiting = await api<Req[]>('/leave?scope=team&status=waiting')
    await expect(page.getByRole('tab', { name: waiting.length ? `Requests (${waiting.length})` : 'Requests', exact: true })).toBeVisible()
    await expect(page.getByRole('tab', { name: 'Team report' })).toBeVisible()
  })

  const reg = await api<Register>('/attendance/register')
  const month = reg.today.slice(0, 7)
  await test.step('the month: rules with "Change this week", the tiles, the legend and the daily log', async () => {
    const cal = page.locator('section').filter({ has: page.getByRole('heading', { name: 'My calendar' }) })
    await expect(cal.getByText(await page.evaluate((m) => new Date(`${m}-01T12:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' }), month))).toBeVisible()
    await expect(cal.getByRole('button', { name: 'Change this week' })).toBeVisible()
    for (const tile of ['Morning perm.', 'Evening perm.', 'Hours worked', 'Working days']) await expect(cal.getByText(tile, { exact: true }).first()).toBeVisible()
    for (const tile of ['Present', 'Absent', 'Leave', 'Late in']) await expect(cal.getByText(tile, { exact: true }).first()).toBeVisible()
    await expect(cal.getByText(/^Daily log · \d+ days?$/)).toBeVisible()
    // One button per day of the month.
    const days = reg.days.length
    await expect(cal.getByRole('button', { name: /^[A-Z][a-z]+day\b[^:]*: / })).toHaveCount(days)
  })

  await test.step('My requests for the month, and the other months under Other requests', async () => {
    const mine = await api<Req[]>('/leave?scope=mine')
    const inMonthOf = (m: string) => (r: Req) => (r.from <= `${m}-31` && r.to >= `${m}-01`) || !!r.workDate?.startsWith(m)
    // The month shown: this one, unless nothing in it is decided yet. On the first days of a month no day of it is past
    // (and the 1st may be a holiday), so the demo's decided requests are in the month before: the page is taken back to it.
    const decidedIn = (m: string) => mine.some((r) => inMonthOf(m)(r) && r.status === 'approved' && r.decidedByName)
    const shown = decidedIn(month) ? month : addMonths(month, -1)
    if (shown !== month) await page.getByRole('button', { name: 'Previous month' }).click()
    const inMonth = inMonthOf(shown)
    const these = mine.filter(inMonth)
    const others = mine.filter((r) => !inMonth(r))
    const panel = page.locator('section').filter({ has: page.getByRole('heading', { name: 'My requests', exact: true }) })
    expect(these.length, `the demo admin has requests in ${shown}`).toBeGreaterThan(0)
    for (const r of these) await expect(panel.getByText(r.reason, { exact: true })).toBeVisible()
    const decided = these.find((r) => r.status === 'approved' && r.decidedByName)
    expect(decided, 'one of them was approved by someone').toBeTruthy()
    await expect(panel.getByText(`Approved by ${decided!.decidedByName}`).first()).toBeVisible()
    await expect(panel.getByText(/^Sent /).first()).toBeVisible()
    if (others.length) {
      const other = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Other requests', exact: true }) })
      await expect(other.getByText(`${others.length} in other months`)).toBeVisible()
      for (const r of others.slice(0, 6)) if (r.reason) await expect(other.getByText(r.reason, { exact: true })).toBeVisible() // optional on attendance requests
      const rejected = others.find((r) => r.status === 'rejected' && r.decidedByName)
      if (rejected && others.indexOf(rejected) < 6) await expect(other.getByText(`Rejected by ${rejected.decidedByName}`).first()).toBeVisible()
    }
    if (shown !== month) await page.getByRole('button', { name: 'Next month' }).click() // back to the month the page opened on
  })

  // Outside the office a punch needs a request only when the company asks for approval or blocks it;
  // with "Allow and flag" (the demo) the link is for a forgotten check-in or check-out.
  const askLink = today.settings.offices.length && today.settings.geofence !== 'flag' ? 'Not at office? Send request' : 'Forgot to check in or out? Send request'
  await test.step(`"${askLink}" opens the check in / out request for today`, async () => {
    await banner.getByRole('button', { name: askLink }).click()
    const dialog = page.getByRole('dialog', { name: 'Check in / out request' })
    await expect(dialog).toBeVisible()
    await expect(dialog.getByRole('region', { name: 'Your location pin' })).toBeVisible()
    await expect(dialog.getByLabel('Date', { exact: true })).toHaveValue(today.date)
    if (today.checkIn && !today.checkOut) {
      await expect(dialog.getByText(`You already checked in today at ${t12(today.checkIn.time)}. Fill only the check-out time.`)).toBeVisible()
      await expect(dialog.getByLabel('Check-in time')).toBeDisabled()
    }
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(dialog).toBeHidden()
  })
})

test('Attendance: apply for leave, permission and a week-off change; a permission is sent and listed', async ({ page, problems }) => {
  void problems
  const { h, api } = await open(page)
  await page.goto('/attendance')
  const reg = await api<Register>('/attendance/register')
  const { rules } = reg
  let made: string | null = null

  try {
    await test.step('leave: types, how long, the working-day preview and the half day', async () => {
      await page.getByRole('button', { name: 'Apply leave Full or half days off' }).click()
      await expect(page.getByRole('dialog', { name: 'Apply for leave' })).toBeVisible()
      const dialog = page.getByRole('dialog') // its title follows the kind picked
      const settings = await api<{ leaveTypes: { name: string }[] }>('/attendance/settings')
      for (const t of settings.leaveTypes) await expect(dialog.getByRole('radio', { name: new RegExp(`^${t.name}`) })).toBeVisible()
      await expect(dialog.getByRole('radio', { name: settings.leaveTypes[0].name, exact: true })).toHaveAttribute('aria-checked', 'true')
      for (const n of ['Full day', 'First half', 'Second half']) await expect(dialog.getByRole('radio', { name: n, exact: true })).toBeVisible()
      await expect(dialog.getByText(/ · (\d+ working days?|no working days — no leave needed)/)).toBeVisible()
      await expect(dialog.getByPlaceholder('e.g. Family function')).toBeVisible()
      await dialog.getByRole('radio', { name: 'First half', exact: true }).click()
      await expect(dialog.getByText(/half day \(first half\) · counts as ½ leave$/)).toBeVisible()
      await expect(dialog.getByLabel('To', { exact: true })).toHaveCount(0)

      await test.step('permission: morning or evening, the times from the shift', async () => {
        await dialog.getByRole('radio', { name: 'Permission', exact: true }).click()
        await expect(page.getByRole('dialog', { name: 'Apply for permission' })).toBeVisible()
        await expect(dialog.getByRole('radio', { name: 'Morning Come in late' })).toHaveAttribute('aria-checked', 'true')
        await expect(dialog.getByLabel('From', { exact: true })).toHaveValue(rules.shiftStart)
        await expect(dialog.getByPlaceholder('e.g. Bank work in the morning')).toBeVisible()
        await dialog.getByRole('radio', { name: 'Evening Leave early' }).click()
        await expect(dialog.getByLabel('From', { exact: true })).toHaveValue(fromMin(toMin(rules.shiftEnd) - 120))
        await expect(dialog.getByLabel('To', { exact: true })).toHaveValue(rules.shiftEnd)
      })

      await test.step('week off: the usual day, the day picked and the swap preview', async () => {
        await dialog.getByRole('radio', { name: 'Week off', exact: true }).click()
        await expect(page.getByRole('dialog', { name: 'Take a different day off this week' })).toBeVisible()
        const offNames = rules.weeklyOff.map((d) => WEEKDAYS[d]).join(' or ')
        await expect(dialog.getByText(`Your usual week off is ${offNames}.`, { exact: false })).toBeVisible()
        await expect(dialog.getByLabel('Take my week off on')).toBeVisible()
        if (!rules.weeklyOff.includes(new Date(`${reg.today}T12:00:00Z`).getUTCDay())) {
          await expect(dialog.getByText(/^Off on .+ · work on .+ instead$/)).toBeVisible()
        }
      })
      await dialog.getByRole('button', { name: 'Cancel' }).click()
      await expect(dialog).toBeHidden()
    })

    await test.step('"Change this week" opens the week-off change', async () => {
      await page.getByRole('button', { name: 'Change this week' }).click()
      const dialog = page.getByRole('dialog', { name: 'Take a different day off this week' })
      await expect(dialog).toBeVisible()
      await dialog.getByRole('button', { name: 'Cancel' }).click()
      await expect(dialog).toBeHidden()
    })

    await test.step('an evening permission on a free working day is sent and shows under my requests', async () => {
      // A working day ahead with nothing on it, from the calendar the page shows (this month or next).
      const next = await api<Register>(`/attendance/register?month=${addMonths(reg.today.slice(0, 7), 1)}`)
      const free = [...reg.days, ...next.days].find((d) => d.code === 'future' && d.date > reg.today && !d.pending.length && !d.permissions.length && !d.leaveType)
      expect(free, 'a free working day ahead').toBeTruthy()
      await page.getByRole('button', { name: 'Apply permission Morning or evening' }).click()
      const dialog = page.getByRole('dialog', { name: 'Apply for permission' })
      await dialog.getByLabel('Date', { exact: true }).fill(free!.date)
      await dialog.getByRole('radio', { name: 'Evening Leave early' }).click()
      const reason = `E2E evening permission ${Date.now()}`
      await dialog.getByLabel('Reason', { exact: true }).fill(reason)
      const sent = page.waitForResponse((r) => r.url().endsWith('/api/v1/leave') && r.request().method() === 'POST')
      await dialog.getByRole('button', { name: 'Send for approval' }).click()
      const res = await sent
      expect(res.status()).toBe(201)
      made = (await res.json()).data.id
      expect(res.request().postDataJSON()).toMatchObject({ kind: 'permission', slot: 'evening', date: free!.date, fromTime: fromMin(toMin(rules.shiftEnd) - 120), toTime: rules.shiftEnd, reason })
      await expect(dialog).toBeHidden()
      await expect(page.getByText('Sent for approval')).toBeVisible()
      const card = page.locator('div.rounded-2xl').filter({ hasText: reason })
      await expect(card.getByText('Evening', { exact: false }).first()).toBeVisible()
      await expect(card.getByText('Waiting', { exact: true })).toBeVisible()
    })
  } finally {
    if (made) expect((await page.request.delete(`/api/v1/leave/${made}`, h)).status()).toBe(204)
  }
})

test.describe('with the location allowed', () => {
  test.use({ geolocation: OFFICE_AWAY, permissions: ['geolocation'] })

  test('Attendance: a forgotten check-out is asked for from the calendar with the pin and a CRM customer', async ({ page, problems }) => {
    void problems
    const { h, api } = await open(page)

    // A recent day with a check-in and no check-out, nothing waiting (the demo has one within the last days): in this month, or,
    // when none of this month's past days is such a day (on the first days of a month, or after a holiday on the 1st), in the month before.
    const forgotten = (r: Register) => r.days.find((d) => d.missingOut && d.in && !d.out && !d.pending.length && d.date < r.today)
    let reg = await api<Register>('/attendance/register')
    let month = reg.today.slice(0, 7)
    let day = forgotten(reg)
    if (!day) {
      month = addMonths(month, -1)
      reg = await api<Register>(`/attendance/register?month=${month}`)
      day = forgotten(reg)
    }
    expect(day, 'a day without a check-out this month or the month before').toBeTruthy()
    const customers = await api<Customer[]>('/customers/pick')
    expect(customers.length, 'customers to pick from').toBeGreaterThan(0)
    // The demo's payroll of the month before is finalised, and a request for a day of a finalised month is refused ("Reopen that month in
    // Payroll"). When the day is in it, payroll is reopened as that message says, and finalised again at the end.
    let reopened: string | null = null
    if (reg.locked) {
      expect((await page.request.post(`/api/v1/payroll/runs/${month}/reopen`, h)).status()).toBe(200)
      reopened = month
    }
    let made: string | null = null

    try {
      await page.goto('/attendance')
      const today = await api<Today>('/attendance/today')
      const office = checkedAgainst(today)
      if (office) await expect(page.getByRole('region', { name: 'Today' })).toContainText(`Location is on · saved and checked against ${office}`)

      if (month !== reg.today.slice(0, 7)) await page.getByRole('button', { name: 'Previous month' }).click() // the calendar opens on this month
      const cell = await label(page, day!.date, { weekday: 'long', day: 'numeric', month: 'long' })
      await page.getByRole('button', { name: new RegExp(`^${cell}: `) }).click()
      const dayDialog = page.getByRole('dialog', { name: await label(page, day!.date, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) })
      await expect(dayDialog.getByText('Forgot to check out?')).toBeVisible()
      await dayDialog.getByRole('button', { name: 'Check in / out request' }).click()
      await expect(dayDialog).toBeHidden()

      const dialog = page.getByRole('dialog', { name: 'Check in / out request' })
      await test.step('1 · the location pin is taken as it opens', async () => {
        const pin = dialog.getByRole('region', { name: 'Your location pin' })
        await expect(pin.getByText('Location captured')).toBeVisible()
        // The pin names the office nearest to it: the head office, about 3 km away (the first office).
        const nearest = today.settings.offices[0]?.name
        if (nearest) await expect(pin).toContainText(`km from ${nearest}`)
        await expect(pin.getByRole('link', { name: 'View on map' })).toBeVisible()
      })

      const c = customers[0]
      await test.step('2 · where they worked: nothing picked yet; Customer site asks for the customer, searched and picked from the CRM', async () => {
        const which = dialog.getByRole('region', { name: 'Where you worked' })
        const choices = which.getByRole('radiogroup', { name: 'Where did you work?' })
        await expect(choices.getByRole('radio')).toHaveText(['Office', 'Home', 'Customer site', 'Other place'])
        await expect(choices.getByRole('radio', { checked: true })).toHaveCount(0)
        // Office and Home need no customer.
        await choices.getByRole('radio', { name: 'Home', exact: true }).click()
        await expect(which.getByText('Sent as Home (work from home). No customer needed.')).toBeVisible()
        await expect(which.getByLabel('Search customer')).toHaveCount(0)
        await choices.getByRole('radio', { name: 'Customer site', exact: true }).click()
        await which.getByLabel('Search customer').fill(c.name)
        const option = which.getByRole('radio', { name: new RegExp(`^${c.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`) }).first()
        await option.click()
        await expect(option).toHaveAttribute('aria-checked', 'true')
        await expect(which.getByPlaceholder('e.g. New customer site, Srirangam')).toHaveValue('')
      })

      await test.step('3 · the day opened, the check-in already there, only the check-out to fill', async () => {
        await expect(dialog.getByLabel('Date', { exact: true })).toHaveValue(day!.date)
        await expect(dialog.getByLabel('Check-in time')).toBeDisabled()
        await expect(dialog.getByLabel('Check-in time')).toHaveValue(day!.in!)
        await expect(dialog.getByText(`You already checked in on ${await label(page, day!.date, { weekday: 'short', day: 'numeric', month: 'short' })} at ${t12(day!.in!)}. Fill only the check-out time.`)).toBeVisible()
      })

      const out = fromMin(Math.min(toMin(day!.in!) + 8 * 60, 23 * 60))
      const reason = `E2E forgot to check out ${Date.now()}`
      await dialog.getByLabel('Check-out time').fill(out)
      await dialog.getByLabel('Reason (optional)', { exact: true }).fill(reason)
      const sent = page.waitForResponse((r) => r.url().endsWith('/api/v1/attendance/requests') && r.request().method() === 'POST')
      await dialog.getByRole('button', { name: 'Send for approval' }).click()
      const res = await sent
      expect(res.status()).toBe(201)
      made = (await res.json()).data.id
      const body = res.request().postDataJSON()
      expect(body).toMatchObject({ date: day!.date, checkOut: out, where: 'customer', customerId: c.id, reason })
      expect(body.checkIn).toBeUndefined()
      expect(body.lat).toBeCloseTo(OFFICE_AWAY.latitude, 3)
      expect(body.lng).toBeCloseTo(OFFICE_AWAY.longitude, 3)
      await expect(dialog).toBeHidden()
      await expect(page.getByText('Attendance request sent for approval')).toBeVisible()

      const card = page.locator('div.rounded-2xl').filter({ hasText: reason })
      await expect(card.getByText('Attendance request · check-out')).toBeVisible()
      await expect(card.getByText('Waiting', { exact: true })).toBeVisible()
      await expect(card.getByText(c.name, { exact: false }).first()).toBeVisible()
      await expect(card.getByRole('link', { name: 'Open customer' })).toHaveAttribute('href', `/customers/${c.id}`)
    } finally {
      if (made) expect((await page.request.delete(`/api/v1/leave/${made}`, h)).status()).toBe(204)
      if (reopened) expect((await page.request.post(`/api/v1/payroll/runs/${reopened}/finalise`, h)).status()).toBe(200)
    }
  })
})
