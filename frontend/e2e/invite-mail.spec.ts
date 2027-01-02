import { randomBytes } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { request as pwRequest, type APIRequestContext, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test'
import { test, expect, signIn, PASSWORD } from './fixtures'
import { startSink, type Mail, type Sink } from './smtp-sink'

/**
 * The email with a person's set-password link goes to that person's own address, and the screens say only what really happened.
 *
 * One story in one stack, in order (the stack has no platform mail, so the only channel is the company's own):
 *  1. No mail channel: the "Give a portal login" dialog says, before anything is pressed, that the invitation will not be emailed; the
 *     toast after says no email was sent (and the non-production link shows only as it did before); the row says "Not emailed"; a
 *     partner person added in the portal is told to ask the company.
 *  2. The company connects its mail from the link in that notice (Mail > Settings, an SMTP server this spec runs on 127.0.0.1): the notice
 *     is gone, a new login is emailed ("Invitation emailed to a***@..."), the sink got ONE message to that address with the link, the row
 *     says when, Send again waits a minute, and the server refuses a second send inside that minute in plain words.
 *  3. After the minute the earlier "Not emailed" login is sent again with one press of a double click: one request, one email. An address
 *     the mail server refuses says so.
 *  4. The staff invitation from Team, the partner who opens the emailed link and signs in, the email check after an email change and its
 *     resend, and a password reset: each goes to the right address.
 * Screens are shot in light at 1440 and dark at 390 (no sideways scroll, every control of ours a finger high) into $SHOTS.
 *
 * The SMTP sink is this file's own (e2e/smtp-sink.ts). Run the stack with MAIL_ALLOW_PRIVATE_HOSTS=true, so the company's relay may be a
 * server on 127.0.0.1. Nothing here is sent anywhere else.
 */
test.describe.configure({ mode: 'serial', timeout: 300_000 })

const S = String(Date.now() % 1_000_000).padStart(6, '0')
const API_URL = process.env.API_URL || ''
const BASE_URL = process.env.BASE_URL || ''
const SHOTS = process.env.SHOTS
const V = `${API_URL}/api/v1`
const secret = () => `${randomBytes(9).toString('base64url')}aA1`

const DEALER = `Dr. Ravi Shankar Clinic ${S}`
const LONG_NAME = `Meera Krishnamurthy-Venkataraghavan ${S}`
const LONG_EMAIL = `meera.krishnamurthy.venkataraghavan.${S}@long-sub-domain-name.example.test`
const ANIL = { name: `Anil Kumar ${S}`, email: `anil.${S}@example.test` }
const REFUSED = { name: `Rejected Person ${S}`, email: `nobody.${S}@example.test` }
const STAFF = { name: `Staff Member ${S}`, email: `staff.${S}@example.test`, newEmail: `staff.${S}.new@example.test`, password: secret() }
const HIRE = { name: `Portal Hire ${S}`, email: `hire.${S}@example.test` }
const PARTNER_PASSWORD = secret()

let sink: Sink
let admin: { ctx: BrowserContext; page: Page; problems: string[] }
let api: APIRequestContext
let token = ''
let dealerId = ''
const state = { firstLoginAt: 0, firstLoginId: '', anilId: '', relayPassword: secret() }
const others: { ctx: BrowserContext; problems: string[] }[] = []

function watch(page: Page, problems: string[]) {
  // A 4xx the test asks for (a refused resend) is shown by the browser as "Failed to load resource": that is not a problem of the page.
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) problems.push(`console: ${m.text()}`) })
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
  page.on('response', (r) => { if (r.url().includes('/api/') && r.status() >= 500) problems.push(`http ${r.status()} ${r.url()}`) })
}

async function fresh(browser: Browser): Promise<{ ctx: BrowserContext; page: Page; problems: string[] }> {
  const ctx = await browser.newContext()
  await ctx.addInitScript(() => sessionStorage.setItem('backup:later', '1'))
  const page = await ctx.newPage()
  const problems: string[] = []
  watch(page, problems)
  others.push({ ctx, problems })
  return { ctx, page, problems }
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000) // the first sign-in of a busy machine
  if (!API_URL || !BASE_URL) throw new Error('Run this spec inside the throwaway stack (API_URL and BASE_URL are set by it)')
  sink = await startSink()
  api = await pwRequest.newContext({ extraHTTPHeaders: { 'X-Requested-With': 'crm' } })
  const login = await api.post(`${V}/auth/login`, { data: { email: 'admin@demo.local', password: PASSWORD } })
  expect(login.ok()).toBeTruthy()
  token = (await login.json()).data.accessToken
  const auth = { Authorization: `Bearer ${token}` }
  const c = await api.post(`${V}/customers`, { headers: auth, data: { name: DEALER, company: DEALER, phone: `9${S}123` } })
  expect(c.status(), await c.text()).toBe(201)
  const d = await api.post(`${V}/partners/network`, { headers: auth, data: { customerId: (await c.json()).data.id, kind: 'dealer' } })
  expect(d.status(), await d.text()).toBe(201)
  dealerId = (await d.json()).data.id
  admin = await fresh(browser)
  await signIn(admin.page, 'admin@demo.local')
})

test.afterEach(() => {
  const all = [admin?.problems, ...others.map((o) => o.problems)].flatMap((p) => p?.splice(0) ?? [])
  expect(all, all.join('\n')).toEqual([])
})

test.afterAll(async () => {
  for (const o of others) await o.ctx.close().catch(() => undefined)
  await api?.dispose()
  await sink?.close()
})

// ----- helpers -----
const bearer = () => ({ Authorization: `Bearer ${token}` })
const toastOf = (page: Page, text: string | RegExp) => page.locator('[data-sonner-toast]').filter({ hasText: text }).first()
const sheetUrl = () => `/partners?view=network&partner=${dealerId}`
const masked = (address: string) => `${address[0]}***${address.slice(address.lastIndexOf('@'))}`
const mailTo = (address: string) => sink.mails.filter((m) => m.to.includes(address.toLowerCase()))
const linkOf = (m: Mail) => {
  const found = /https?:\/\/[^\s"<>]+\/(?:accept-invite|verify-email|reset-password)\?token=[\w%.-]+/.exec(m.text)
  if (!found) throw new Error(`no link in the message "${m.subject}"`)
  const u = new URL(found[0])
  return { path: u.pathname + u.search, kind: u.pathname }
}
const rowOf = (page: Page, text: string) => page.getByRole('listitem').filter({ hasText: text })

async function openLoginDialog(page: Page) {
  await page.goto(sheetUrl())
  await expect(page.getByRole('heading', { name: DEALER })).toBeVisible()
  await page.getByRole('button', { name: 'Give a login' }).click()
  const dialog = page.getByRole('dialog', { name: /a portal login/ })
  await expect(dialog).toBeVisible()
  return dialog
}

async function fillLogin(dialog: Locator, who: { name: string; email: string }) {
  await dialog.getByLabel('Name').fill(who.name)
  await dialog.getByLabel('Email').fill(who.email)
}

/** Shot in light at 1440, then in dark at 390: no sideways scroll, and every control of ours at least a finger high. */
async function shot(page: Page, name: string, ours: string[] = []) {
  const small = async () => page.evaluate((selectors) => {
    const out: string[] = []
    for (const sel of selectors) {
      document.querySelectorAll<HTMLElement>(sel).forEach((el) => {
        // offsetHeight is the laid-out size: sonner scales a toast that sits behind a newer one to 95%, which is not a smaller control
        const r = el.getBoundingClientRect()
        const h = el.offsetHeight
        if (r.width > 0 && h > 0 && h < 35.9) out.push(`${sel} "${(el.textContent || '').trim().slice(0, 30)}" is ${h} px high`)
      })
    }
    return out
  }, ours)
  if (SHOTS) mkdirSync(SHOTS, { recursive: true })
  await page.emulateMedia({ colorScheme: 'light' })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.waitForTimeout(400)
  expect(await small(), `${name} at 1440`).toEqual([])
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}-1440-light.png` })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.waitForTimeout(500)
  expect(await page.evaluate(() => document.documentElement.scrollWidth), `${name}: the page scrolls sideways at 390`).toBeLessThanOrEqual(390)
  expect(await small(), `${name} at 390`).toEqual([])
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}-390-dark.png` })
  await page.emulateMedia({ colorScheme: 'light' })
  await page.setViewportSize({ width: 1440, height: 900 })
}

/** The number of POSTs to an invitation route seen while `run` runs. */
async function invitePosts(page: Page, run: () => Promise<void>, settle = 1200) {
  let n = 0
  const on = (r: { url: () => string; method: () => string }) => { if (r.method() === 'POST' && /\/logins\/[^/]+\/invite$|\/team\/[^/]+\/invite$|\/resend-invite$/.test(r.url())) n += 1 }
  page.on('request', on)
  await run()
  await page.waitForTimeout(settle)
  page.off('request', on)
  return n
}

// ================================================================== 1. no mail channel
test('no mail channel: the dialog says so first, the toast says no email was sent, the row says Not emailed', async () => {
  const page = admin.page
  const dialog = await openLoginDialog(page)
  const text = dialog.getByText('They get an email to set their password, then see only their own purchases, stock, sales, money and claims.')
  await expect(text).toBeVisible()
  const notice = dialog.getByTestId('no-mail-notice')
  await expect(notice).toBeVisible()
  await expect(notice).toContainText('Email is not set up yet, so the invitation will not be emailed.')
  await expect(notice).toContainText('Connect company email in Mail › Settings first.')
  await expect(notice.getByRole('link', { name: 'Open Mail › Settings' })).toHaveAttribute('href', '/mail?tab=settings')
  // Under the words of the dialog, before anything is pressed; it never blocks the button.
  const [a, b] = [await text.boundingBox(), await notice.boundingBox()]
  expect(b!.y).toBeGreaterThan(a!.y + a!.height - 1)
  await expect(dialog.getByRole('button', { name: 'Send invitation' })).toBeDisabled() // only until a name and an email are typed
  await shot(page, 'invite-1-dialog-no-channel', ['[role=dialog] [data-testid=no-mail-notice] a[href]'])

  // Keyboard only: Escape closes it and the focus goes back to the button that opened it.
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  const give = page.getByRole('button', { name: 'Give a login' })
  await expect(give).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(dialog).toBeVisible()
  await page.keyboard.type(LONG_NAME)
  await page.keyboard.press('Tab')
  await page.keyboard.type(LONG_EMAIL)
  await page.keyboard.press('Tab') // phone
  const send = dialog.getByRole('button', { name: 'Send invitation' })
  for (let i = 0; i < 3 && !(await send.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press('Tab')
  await expect(send).toBeFocused()
  const made = page.waitForResponse((r) => r.url().endsWith(`/partners/network/${dealerId}/logins`) && r.request().method() === 'POST')
  await page.keyboard.press('Enter')
  const reply = (await (await made).json()).data
  state.firstLoginAt = Date.now()
  state.firstLoginId = reply.login.id
  // What the server says: not delivered, and why; a link only because this is not a production server.
  expect(reply).toMatchObject({ emailDelivered: false, emailVia: null, emailReason: 'NO_MAIL_CHANNEL' })
  expect(reply.emailTo).toBe(masked(LONG_EMAIL))
  expect(reply.devInviteLink).toContain('/accept-invite?token=')
  expect(reply.login.lastInviteMail).toMatchObject({ delivered: false, reason: 'NO_MAIL_CHANNEL' })

  const t = toastOf(page, 'no email was sent')
  await expect(t).toContainText('The login was made, but no email was sent: email is not set up.')
  await expect(t).toContainText('Connect your company email in Mail › Settings, then press Send again.')
  await expect(t.getByRole('link', { name: 'Open Mail › Settings' })).toHaveAttribute('href', '/mail?tab=settings')
  await expect(t).toContainText('/accept-invite?token=') // the link a non-production server hands back: shown as it was before
  await expect(page.getByText(/Invitation emailed/)).toHaveCount(0) // nothing claims it was sent
  await expect(dialog).toBeHidden()

  const row = rowOf(page, LONG_EMAIL)
  await expect(row).toContainText('Invited')
  await expect(row.getByTestId('invite-line')).toHaveText('Not emailed: email is not set up')
  // Nothing was emailed, so the server counted nothing: there is no minute to wait, and the button never says "sent".
  const wait = row.getByRole('button', { name: /invitation for/ })
  await expect(wait).toHaveText('Send again')
  await expect(wait).not.toHaveAttribute('aria-disabled', 'true')
  expect((await wait.boundingBox())!.height).toBeGreaterThanOrEqual(35.9)
  expect(sink.mails).toHaveLength(0)
  await shot(page, 'invite-1-row-not-emailed', ['button[aria-label*="invitation for"]', '[data-sonner-toast] a[href]'])
})

test('a partner person who cannot connect email is told to ask the company', async ({ browser }) => {
  const dealer = await fresh(browser)
  await signIn(dealer.page, 'dealer@demo.local')
  const page = dealer.page
  await page.goto('/portal/team')
  await page.getByRole('button', { name: 'Add a person' }).click()
  const dialog = page.getByRole('dialog', { name: 'Add a person' })
  const notice = dialog.getByTestId('no-mail-notice')
  await expect(notice).toContainText('Email is not set up yet, so the invitation will not be emailed. Ask the company that runs this portal to connect its email first.')
  await expect(notice.getByRole('link')).toHaveCount(0) // a partner cannot open the company's Mail settings
  await dialog.getByLabel('Name').fill(HIRE.name)
  await dialog.getByLabel('Email').fill(HIRE.email)
  await dialog.getByRole('button', { name: 'Add', exact: true }).click()
  const t = toastOf(page, 'no email was sent')
  await expect(t).toContainText('The person was added, but no email was sent: email is not set up.')
  await expect(t).toContainText('Ask the company that runs this portal to connect its email, then press Send again.')
  await expect(t.getByRole('link')).toHaveCount(0)
  await expect(page.getByText(/Invitation emailed/)).toHaveCount(0)
  const row = page.getByRole('listitem').filter({ hasText: HIRE.email })
  await expect(row.getByTestId('invite-line')).toHaveText('Not emailed: email is not set up')
  await expect(row.getByRole('button', { name: /invitation for/ })).toHaveText('Send again')
  await shot(page, 'invite-1-portal-team', ['button[aria-label*="invitation for"]'])
  expect(sink.mails).toHaveLength(0)
})

// ================================================================== 2. the company connects its mail
test('connect company email from the link in the notice; the notice is gone; one press emails the invitation once', async () => {
  const page = admin.page
  const dialog = await openLoginDialog(page)
  await dialog.getByTestId('no-mail-notice').getByRole('link', { name: 'Open Mail › Settings' }).click()
  await expect(page).toHaveURL(/\/mail\?tab=settings/)
  const relay = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Organisation relay' }) })
  await expect(relay).toBeVisible()
  await relay.getByLabel('SMTP server').fill('127.0.0.1')
  await relay.getByLabel('Port').fill(String(sink.port))
  await relay.getByLabel('Security').selectOption('none')
  await relay.getByLabel('Username').fill('relay-user')
  await relay.getByLabel('Password').fill(state.relayPassword)
  await relay.getByLabel('From address').fill(`crm.${S}@company.example.test`)
  await relay.getByLabel('From name').fill('Demo Company')
  await relay.getByRole('button', { name: 'Save and test' }).click()
  await expect(toastOf(page, 'Relay saved and tested')).toBeVisible()
  expect(sink.auths).toBeGreaterThan(0) // the company's mail really reached this server

  // The notice is gone: asked again, the server says a company channel is ready (and shows nothing else).
  await page.goto(sheetUrl())
  await expect(page.getByRole('heading', { name: DEALER })).toBeVisible()
  const status = page.waitForResponse((r) => r.url().endsWith('/account-mail/status'))
  await page.getByRole('button', { name: 'Give a login' }).click()
  const body = (await (await status).json()).data
  expect(body).toEqual({ canEmail: true, via: 'company' })
  const dlg = page.getByRole('dialog', { name: /a portal login/ })
  await expect(dlg).toBeVisible()
  await expect(dlg.getByTestId('no-mail-notice')).toHaveCount(0)
  await shot(page, 'invite-2-dialog-ready', ['[role=dialog] [data-testid=no-mail-notice] a[href]'])

  await fillLogin(dlg, ANIL)
  const made = page.waitForResponse((r) => r.url().endsWith(`/partners/network/${dealerId}/logins`) && r.request().method() === 'POST')
  await dlg.getByRole('button', { name: 'Send invitation' }).click()
  const reply = (await (await made).json()).data
  state.anilId = reply.login.id
  expect(reply).toMatchObject({ emailDelivered: true, emailVia: 'company', emailReason: null, emailTo: masked(ANIL.email) })
  expect(reply.devInviteLink).toBeUndefined() // delivered: no link to show
  expect(JSON.stringify(reply)).not.toMatch(/token=/)
  const t = toastOf(page, 'Invitation emailed')
  await expect(t).toContainText(`Invitation emailed to ${masked(ANIL.email)}`)
  await expect(t).toContainText('Through the company mail.')
  await expect(page.locator('body')).not.toContainText('token=')

  // ONE message, to that address, with the link, from the company's mail.
  await expect.poll(() => sink.mails.length).toBe(1)
  await page.waitForTimeout(1500)
  expect(sink.mails).toHaveLength(1)
  const m = sink.mails[0]
  expect(m.to).toEqual([ANIL.email])
  expect(m.subject).toMatch(/^Set your password for .+ partner portal$/)
  expect(m.raw).toContain(`crm.${S}@company.example.test`) // from the company's own address
  expect(linkOf(m).kind).toBe('/accept-invite')
  expect(m.html).toMatch(/href="https?:\/\/[^"]+\/accept-invite\?token=/)
  expect(m.text).toContain('72 hours')
  expect(`${m.text}${m.html}`).not.toContain(state.relayPassword)

  // The row says when; Send again waits a minute and does nothing meanwhile.
  const row = rowOf(page, ANIL.email)
  await expect(row.getByTestId('invite-line')).toHaveText(/^Invitation emailed \d{1,2} [A-Z][a-z]{2}, \d{1,2}:\d{2} (am|pm)$/)
  const wait = row.getByRole('button', { name: /invitation for/ })
  await expect(wait).toHaveText('Sent a moment ago')
  await expect(wait).toHaveAttribute('aria-disabled', 'true')
  expect(await invitePosts(page, () => wait.click({ force: true }))).toBe(0)
  await shot(page, 'invite-2-emailed', ['button[aria-label*="invitation for"]'])

  // The server refuses a second send inside the minute, in plain words, and sends nothing.
  const again = await api.post(`${V}/partners/network/${dealerId}/logins/${state.anilId}/invite`, { headers: bearer() })
  expect(again.status()).toBe(429)
  const refusal = await again.json()
  expect(refusal.error.message).toBe('An invitation was sent a moment ago. Wait a minute and try again')
  expect(JSON.stringify(refusal)).not.toMatch(/token=|accept-invite/)
  expect(sink.mails).toHaveLength(1)
})

test('when the browser thinks the minute is over but the server does not, the plain words are shown and nothing is sent', async ({ browser }) => {
  const late = await fresh(browser)
  await signIn(late.page, 'admin@demo.local')
  await late.page.goto(sheetUrl())
  await expect(late.page.getByRole('heading', { name: DEALER })).toBeVisible()
  // This browser's clock is ten minutes ahead, so its Send again is free; the server's clock says otherwise.
  await late.page.clock.setFixedTime(new Date(Date.now() + 10 * 60_000))
  await late.page.reload()
  const row = rowOf(late.page, ANIL.email)
  const button = row.getByRole('button', { name: /Send again/ })
  await expect(button).toHaveText('Send again')
  const posts = await invitePosts(late.page, async () => {
    await button.click()
    const t = toastOf(late.page, 'An invitation was sent a moment ago')
    await expect(t).toContainText('Wait a minute and try again')
  })
  expect(posts).toBe(1)
  expect(sink.mails).toHaveLength(1)
  await expect(button).toBeFocused() // the focus comes back to it
  await late.ctx.close()
})

// ================================================================== 3. Send again once the minute is over
test('Send again for the login that was not emailed: at once once company mail is connected, one double click sends one request and one email', async () => {
  const page = admin.page
  await page.goto(sheetUrl())
  await expect(page.getByRole('heading', { name: DEALER })).toBeVisible()
  const row = rowOf(page, LONG_EMAIL)
  await expect(row.getByTestId('invite-line')).toHaveText('Not emailed: email is not set up') // what it was
  const button = row.getByRole('button', { name: /invitation for/ })
  await expect(button).toHaveText('Send again')
  const before = sink.mails.length
  const answer = page.waitForResponse((r) => r.url().endsWith(`/logins/${state.firstLoginId}/invite`))
  const posts = await invitePosts(page, () => button.dblclick(), 2500)
  expect(posts).toBe(1) // one request, not two
  const reply = (await (await answer).json()).data
  expect(reply).toMatchObject({ emailDelivered: true, emailVia: 'company', emailTo: masked(LONG_EMAIL) })
  await expect(toastOf(page, 'Invitation emailed')).toContainText(`Invitation emailed to ${masked(LONG_EMAIL)}`)
  await expect.poll(() => sink.mails.length).toBe(before + 1)
  expect(mailTo(LONG_EMAIL)).toHaveLength(1)
  await expect(row.getByTestId('invite-line')).toHaveText(/^Invitation emailed /)
  await expect(button).toHaveText('Sent a moment ago')
  await expect(button).toBeFocused()
})

test('an address the mail server refuses: the login is made, the words say the address was not accepted', async () => {
  const page = admin.page
  sink.refuse.add(REFUSED.email)
  const dialog = await openLoginDialog(page)
  await fillLogin(dialog, REFUSED)
  const before = sink.mails.length
  const made = page.waitForResponse((r) => r.url().endsWith(`/partners/network/${dealerId}/logins`) && r.request().method() === 'POST')
  await dialog.getByRole('button', { name: 'Send invitation' }).click()
  const reply = (await (await made).json()).data
  expect(reply).toMatchObject({ emailDelivered: false, emailReason: 'RECIPIENT_REJECTED' })
  const t = toastOf(page, 'did not accept the address')
  await expect(t).toContainText('The login was made, but no email was sent: the mail server did not accept the address.')
  await expect(t).toContainText('Check that the address is spelled right.')
  await expect(t.getByRole('link')).toHaveCount(0) // connecting email is not the fix here
  const row = rowOf(page, REFUSED.email)
  await expect(row.getByTestId('invite-line')).toHaveText('Not emailed: the address was refused')
  expect(sink.mails).toHaveLength(before)
  await shot(page, 'invite-3-refused', ['button[aria-label*="invitation for"]'])
})

// ================================================================== 4. staff, the partner, the email check, the reset
test('the partner opens the emailed link, sets a password and signs in', async ({ browser }) => {
  const mail = mailTo(ANIL.email)[0]
  expect(mail).toBeTruthy()
  const person = await fresh(browser)
  const page = person.page
  // The link names the server's own address for the app; the spec opens the same path on its own web server.
  await page.goto(`${BASE_URL}${linkOf(mail).path}`)
  await expect(page.getByRole('heading', { name: 'Join your team' })).toBeVisible()
  await page.getByLabel('New password').fill(PARTNER_PASSWORD)
  await page.getByLabel('Confirm password').fill(PARTNER_PASSWORD)
  await page.getByRole('button', { name: 'Activate account' }).click()
  await page.waitForURL(/\/portal/)
  // The used link no longer works, and the row on the company's side now says they joined.
  const used = await api.post(`${V}/auth/accept-invite`, { data: { token: new URL(`http://x${linkOf(mail).path}`).searchParams.get('token'), password: secret() } })
  expect(used.ok()).toBeFalsy()
  // Signing in again with that password.
  await page.context().clearCookies()
  await page.goto('/login')
  await page.getByLabel('Email').fill(ANIL.email)
  await page.getByLabel('Password').and(page.locator('input')).fill(PARTNER_PASSWORD)
  await page.getByRole('button', { name: /sign in/i }).click()
  await page.waitForURL(/\/portal/)
  await expect(page.getByRole('navigation').first()).toBeVisible()
  // The company's sheet: the login is no longer waiting for an invitation.
  await admin.page.goto(sheetUrl())
  const row = rowOf(admin.page, ANIL.email)
  await expect(row).toContainText('Active')
  await expect(row.getByTestId('invite-line')).toHaveCount(0)
  await expect(row.getByRole('button', { name: /invitation for/ })).toHaveCount(0)
})

test('a staff member added in Team is emailed; the link works', async ({ browser }) => {
  const page = admin.page
  await page.goto('/team')
  await page.getByRole('button', { name: 'Add member' }).first().click()
  const dialog = page.getByRole('dialog', { name: /Add team member|Add a branch admin/ })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByTestId('no-mail-notice')).toHaveCount(0) // company mail is connected
  await expect(dialog.getByLabel('Role', { exact: true })).not.toHaveValue('') // the form starts from the role list: typing before it arrives would be wiped
  await dialog.getByLabel('Name', { exact: true }).fill(STAFF.name) // not "Email (their username)"
  await dialog.getByLabel('Email (their username)').fill(STAFF.email)
  const made = page.waitForResponse((r) => r.url().endsWith('/users') && r.request().method() === 'POST')
  await dialog.getByRole('button', { name: 'Add member' }).click()
  const reply = (await (await made).json()).data
  expect(reply).toMatchObject({ emailDelivered: true, emailVia: 'company', emailTo: masked(STAFF.email) })
  expect(reply.devInviteLink).toBeUndefined()
  await expect(toastOf(page, 'Invitation emailed')).toContainText(`Invitation emailed to ${masked(STAFF.email)}`)
  await expect.poll(() => mailTo(STAFF.email).length).toBe(1)
  const mail = mailTo(STAFF.email)[0]
  expect(mail.subject).toMatch(/^Set your password for /)
  expect(mail.subject).not.toMatch(/partner portal/)
  expect(mail.text).toContain('72 hours')
  // The list says when, and Send again waits.
  await page.getByPlaceholder('Search name, email or phone').fill(STAFF.email)
  const row = page.getByRole('listitem').filter({ hasText: STAFF.name })
  await expect(row.getByTestId('invite-line')).toHaveText(/^Invitation emailed /)
  await expect(row.getByRole('button', { name: /invitation for/ })).toHaveText('Sent a moment ago')
  await shot(page, 'invite-4-team', ['button[aria-label*="invitation for"]'])

  // The link: set a password, land in the app.
  const person = await fresh(browser)
  await person.page.goto(`${BASE_URL}${linkOf(mail).path}`)
  await person.page.getByLabel('New password').fill(STAFF.password)
  await person.page.getByLabel('Confirm password').fill(STAFF.password)
  await person.page.getByRole('button', { name: 'Activate account' }).click()
  await person.page.waitForURL((u) => !u.pathname.startsWith('/accept-invite'))
  await expect(person.page.getByRole('navigation', { name: 'Main' })).toBeVisible()
  staffPage = person.page
})
let staffPage: Page

test('an email change sends the check to the new address and a notice to the old one; resend goes to the new address', async () => {
  const page = staffPage
  await page.goto('/profile')
  await page.getByRole('button', { name: 'Edit your details' }).click()
  const dialog = page.getByRole('dialog', { name: 'Edit your details' })
  await dialog.getByLabel('Email').fill(STAFF.newEmail)
  await dialog.getByLabel('Current password').fill(STAFF.password)
  await dialog.getByRole('button', { name: 'Save' }).click()
  const t = toastOf(page, 'Verification email sent')
  await expect(t).toContainText(`Verification email sent to ${masked(STAFF.newEmail)}`)
  await expect(t).toContainText('Open the link in it to verify the address.')
  await expect.poll(() => mailTo(STAFF.newEmail).length).toBe(1)
  const check = mailTo(STAFF.newEmail)[0]
  expect(check.subject).toMatch(/^Verify your (new )?email for /)
  expect(linkOf(check).kind).toBe('/verify-email')
  const notice = mailTo(STAFF.email).find((m) => /was changed/.test(m.subject))
  expect(notice, 'the old address is told of the change').toBeTruthy()
  expect(notice!.text).not.toMatch(/token=/) // a notice has no link to act on

  // Unverified: the badge is a real button, a finger high; pressing it sends the check again, once.
  const resend = page.getByRole('button', { name: /Email unverified/ })
  await expect(resend).toBeVisible()
  expect((await resend.boundingBox())!.height).toBeGreaterThanOrEqual(35.9)
  const posts = await (async () => {
    let n = 0
    const on = (r: { url: () => string; method: () => string }) => { if (r.method() === 'POST' && r.url().endsWith('/auth/resend-verification')) n += 1 }
    page.on('request', on)
    await resend.dblclick()
    await page.waitForTimeout(2000)
    page.off('request', on)
    return n
  })()
  expect(posts).toBe(1)
  await expect.poll(() => mailTo(STAFF.newEmail).length).toBe(2)
  expect(mailTo(STAFF.newEmail)[1].subject).toMatch(/^Verify your (new )?email for /)
  await shot(page, 'invite-4-profile', ['button[aria-label^="Email unverified"]'])

  // The link verifies it.
  const v = await fresh(page.context().browser()!)
  await v.page.goto(`${BASE_URL}${linkOf(mailTo(STAFF.newEmail)[1]).path}`)
  await expect(v.page.getByText('Your email is verified. Thank you!')).toBeVisible()
})

test('a password reset goes to the person, and the reply is the same for an address nobody has', async ({ browser }) => {
  const before = sink.mails.length
  const known = await api.post(`${V}/auth/forgot-password`, { data: { email: STAFF.newEmail } })
  const unknown = await api.post(`${V}/auth/forgot-password`, { data: { email: `nobody.else.${S}@example.test` } })
  expect(known.status()).toBe(unknown.status())
  expect(await known.json()).toEqual(await unknown.json()) // it cannot tell whether an account exists
  expect(JSON.stringify(await known.json())).not.toMatch(/emailDelivered|emailVia|emailReason|token=/)
  await expect.poll(() => sink.mails.length).toBe(before + 1)
  const reset = mailTo(STAFF.newEmail).at(-1)!
  expect(reset.subject).toMatch(/^Reset your password for /)
  expect(reset.text).toContain('1 hour')
  expect(linkOf(reset).kind).toBe('/reset-password')
  const person = await fresh(browser)
  await person.page.goto(`${BASE_URL}${linkOf(reset).path}`)
  await expect(person.page.getByRole('heading', { name: 'Choose a new password' })).toBeVisible()
})
