import { mkdirSync } from 'node:fs'
import net from 'node:net'
import { request as pwRequest, type APIRequestContext, type BrowserContext, type Locator, type Page } from '@playwright/test'
import { test, expect, signIn, PASSWORD } from './fixtures'
import { startSink, type Sink } from './smtp-sink'

/**
 * Review of the emailed invitation screens, in states the story spec does not reach: a slow answer, a mail server that cannot be
 * reached, one that never answers, the minute still running on the server, every screen that gives a login (Team, the company's
 * network sheet, the vendor sheet, a partner's own team, a distributor's dealers), and the wording each time.
 * Each test sets the company's mail itself (no mail, a working server, a closed port, a server that never answers) and leaves none.
 * Shots (light at 1440, dark at 390) go to $SHOTS. Run inside the throwaway stack with MAIL_ALLOW_PRIVATE_HOSTS=true.
 */
test.describe.configure({ timeout: 240_000 })

const S = String(Date.now() % 1_000_000).padStart(6, '0')
const API_URL = process.env.API_URL || ''
const SHOTS = process.env.SHOTS
const V = `${API_URL}/api/v1`
const DEALER = `Review Clinic ${S}`

let sink: Sink
let hang: net.Server
let hangPort = 0
let api: APIRequestContext
let token = ''
let dealerId = ''
const contexts: BrowserContext[] = []
const problems: string[] = []

const bearer = () => ({ Authorization: `Bearer ${token}` })
const masked = (a: string) => `${a[0]}***${a.slice(a.lastIndexOf('@'))}`
const toastOf = (page: Page, text: string | RegExp) => page.locator('[data-sonner-toast]').filter({ hasText: text }).first()

function watch(page: Page) {
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) problems.push(`console: ${m.text()}`) })
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
  page.on('response', (r) => { if (r.url().includes('/api/') && r.status() >= 500) problems.push(`http ${r.status()} ${r.url()}`) })
}

async function person(browser: import('@playwright/test').Browser, email: string) {
  const ctx = await browser.newContext()
  contexts.push(ctx)
  await ctx.addInitScript(() => sessionStorage.setItem('backup:later', '1'))
  const page = await ctx.newPage()
  watch(page)
  await signIn(page, email)
  return { ctx, page }
}

const freePort = () => new Promise<number>((resolve) => {
  const s = net.createServer()
  s.listen(0, '127.0.0.1', () => { const p = (s.address() as net.AddressInfo).port; s.close(() => resolve(p)) })
})

type Mode = 'off' | 'ok' | 'closed' | 'hang'
async function setRelay(mode: Mode) {
  if (mode === 'off') {
    const r = await api.delete(`${V}/mail/relay`, { headers: bearer() })
    expect(r.ok(), await r.text()).toBeTruthy()
    return
  }
  const port = mode === 'ok' ? sink.port : mode === 'hang' ? hangPort : await freePort()
  const r = await api.put(`${V}/mail/relay`, { headers: bearer(), data: { enabled: true, host: '127.0.0.1', port, security: 'none', username: 'relay-user', password: `pw-${S}-aA1`, fromEmail: `crm.${S}@company.example.test`, fromName: 'Review Company' } })
  expect(r.status(), await r.text()).toBe(200)
}

async function shot(page: Page, name: string, ours: string[] = []) {
  if (SHOTS) mkdirSync(SHOTS, { recursive: true })
  const small = () => page.evaluate((selectors) => {
    const out: string[] = []
    for (const sel of selectors) {
      document.querySelectorAll<HTMLElement>(sel).forEach((el) => {
        const r = el.getBoundingClientRect()
        const h = el.offsetHeight
        if (r.width > 0 && h > 0 && h < 35.9) out.push(`${sel} "${(el.textContent || '').trim().slice(0, 30)}" is ${h} px high`)
      })
    }
    return out
  }, ours)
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

let admin: Page
test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000)
  if (!API_URL) throw new Error('Run this spec inside the throwaway stack')
  sink = await startSink()
  hang = net.createServer((s) => { s.on('error', () => undefined) }) // accepts the connection and never says a word
  await new Promise<void>((r) => hang.listen(0, '127.0.0.1', () => r()))
  hangPort = (hang.address() as net.AddressInfo).port
  api = await pwRequest.newContext({ extraHTTPHeaders: { 'X-Requested-With': 'crm' } })
  const login = await api.post(`${V}/auth/login`, { data: { email: 'admin@demo.local', password: PASSWORD } })
  expect(login.ok()).toBeTruthy()
  token = (await login.json()).data.accessToken
  const c = await api.post(`${V}/customers`, { headers: bearer(), data: { name: DEALER, company: DEALER, phone: `8${S}123` } })
  expect(c.status(), await c.text()).toBe(201)
  const d = await api.post(`${V}/partners/network`, { headers: bearer(), data: { customerId: (await c.json()).data.id, kind: 'dealer' } })
  expect(d.status(), await d.text()).toBe(201)
  dealerId = (await d.json()).data.id
  admin = (await person(browser, 'admin@demo.local')).page
})

test.afterEach(() => {
  const all = problems.splice(0)
  expect(all, all.join('\n')).toEqual([])
})

test.afterAll(async () => {
  await setRelay('off').catch(() => undefined)
  for (const c of contexts) await c.close().catch(() => undefined)
  await api?.dispose()
  await sink?.close()
  await new Promise<void>((r) => (hang ? hang.close(() => r()) : r()))
})

const sheetUrl = () => `/partners?view=network&partner=${dealerId}`
async function openGive(page: Page) {
  await page.goto(sheetUrl())
  await expect(page.getByRole('heading', { name: DEALER })).toBeVisible({ timeout: 20_000 })
  const opener = page.getByRole('button', { name: 'Give a login' })
  await opener.click()
  const dialog = page.getByRole('dialog', { name: /a portal login/ })
  await expect(dialog).toBeVisible()
  return dialog
}
const who = (tag: string) => ({ name: `Review ${tag} ${S}`, email: `review.${tag}.${S}@example.test` })
async function fillGive(dialog: Locator, p: { name: string; email: string }) {
  await dialog.getByLabel('Name').fill(p.name)
  await dialog.getByLabel('Email').fill(p.email)
}

// ---------------------------------------------------------------- the company network sheet
test('a slow answer: one request however many presses, the button says it is working, and the words come after', async () => {
  await setRelay('ok')
  const page = admin
  let posts = 0
  await page.route('**/partners/network/*/logins', async (route) => {
    if (route.request().method() === 'POST') {
      posts += 1
      await new Promise((r) => setTimeout(r, 4000))
    }
    await route.continue()
  })
  const p = who('slow')
  const dialog = await openGive(page)
  await fillGive(dialog, p)
  const send = dialog.getByRole('button', { name: 'Send invitation' })
  await send.click()
  await expect(send).toBeDisabled()
  await expect(dialog.getByLabel('Name')).toHaveValue(p.name) // what was typed is still there while it works
  await shot(page, 'r1-slow-pending')
  await expect(toastOf(page, 'Invitation emailed')).toContainText(`Invitation emailed to ${masked(p.email)}`, { timeout: 20_000 })
  expect(posts).toBe(1)
  await expect(dialog).toBeHidden()
  await page.unroute('**/partners/network/*/logins')
  await expect.poll(() => sink.mails.filter((m) => m.to.includes(p.email)).length).toBe(1)
  await shot(page, 'r1-slow-done', ['button[aria-label*="invitation for"]', '[data-sonner-toast] a[href]'])
})

test('a mail server that cannot be reached: the login is made, the words say the email could not be sent, and the button says wait', async () => {
  await setRelay('closed')
  const page = admin
  const p = who('down')
  const dialog = await openGive(page)
  await expect(dialog.getByTestId('no-mail-notice')).toHaveCount(0) // a relay is set up: the notice is about no channel only
  await fillGive(dialog, p)
  const made = page.waitForResponse((r) => r.url().endsWith(`/partners/network/${dealerId}/logins`) && r.request().method() === 'POST')
  await dialog.getByRole('button', { name: 'Send invitation' }).click()
  const reply = (await (await made).json()).data
  expect(reply).toMatchObject({ emailDelivered: false, emailVia: null, emailReason: 'SEND_FAILED', emailTo: masked(p.email) })
  const t = toastOf(page, 'could not be sent')
  await expect(t).toContainText('The login was made, but the email could not be sent just now.')
  await expect(t).toContainText('Press Send again in a minute.')
  await expect(t.getByRole('link')).toHaveCount(0)
  await expect(page.locator('[data-sonner-toast]').getByText(/Invitation emailed/)).toHaveCount(0) // no toast claims it was sent
  const row = page.getByRole('listitem').filter({ hasText: p.email })
  await expect(row.getByTestId('invite-line')).toHaveText('Not emailed: could not send')
  const wait = row.getByRole('button', { name: /invitation for/ })
  await expect(wait).toHaveText('Try again in a minute') // never "sent"
  await expect(wait).toHaveAttribute('aria-disabled', 'true')
  await shot(page, 'r2-send-failed', ['button[aria-label*="invitation for"]', '[data-sonner-toast] a[href]'])
})

test('a mail server that never answers: the request ends within a bounded time and says it could not be sent', async () => {
  test.setTimeout(120_000)
  await setRelay('hang')
  const page = admin
  const p = who('hung')
  const dialog = await openGive(page)
  await fillGive(dialog, p)
  const t0 = Date.now()
  const made = page.waitForResponse((r) => r.url().endsWith(`/partners/network/${dealerId}/logins`) && r.request().method() === 'POST', { timeout: 60_000 })
  await dialog.getByRole('button', { name: 'Send invitation' }).click()
  await expect(dialog.getByRole('button', { name: 'Send invitation' })).toBeDisabled()
  await shot(page, 'r3-hung-pending')
  const reply = (await (await made).json()).data
  const took = Date.now() - t0
  expect(reply).toMatchObject({ emailDelivered: false, emailReason: 'SEND_FAILED' })
  expect(took, `the reply took ${took} ms`).toBeLessThan(35_000)
  await expect(toastOf(page, 'could not be sent')).toBeVisible()
})

test('the minute still running on the server: a plain warning, not a red error, and the page stays as it was', async ({ browser }) => {
  await setRelay('ok')
  const p = who('minute')
  const late = await person(browser, 'admin@demo.local')
  await late.page.clock.setFixedTime(new Date(Date.now() + 10 * 60_000)) // this browser thinks the minute is over
  await late.page.goto(sheetUrl())
  await expect(late.page.getByRole('heading', { name: DEALER })).toBeVisible({ timeout: 20_000 })
  // The login is made only now, so the server's minute is still running however slow this machine is.
  const made = await api.post(`${V}/partners/network/${dealerId}/logins`, { headers: bearer(), data: p })
  expect(made.status(), await made.text()).toBe(201)
  await late.page.reload()
  const row = late.page.getByRole('listitem').filter({ hasText: p.email })
  const button = row.getByRole('button', { name: /Send again/ })
  await button.click()
  const t = toastOf(late.page, 'An invitation was sent a moment ago')
  await expect(t).toContainText('Wait a minute and try again')
  await expect(button).toBeFocused()
  await shot(late.page, 'r4-throttled', ['button[aria-label*="invitation for"]', '[data-sonner-toast] a[href]'])
  await late.ctx.close()
})

// ---------------------------------------------------------------- Team (staff)
test('Team: no mail says so before anything is pressed and the keyboard keeps its place; with mail the member is emailed', async () => {
  const page = admin
  await setRelay('off')
  await page.goto('/team')
  const opener = page.getByRole('button', { name: 'Add member' }).first()
  await opener.focus()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: /Add team member|Add a branch admin/ })
  await expect(dialog).toBeVisible()
  const notice = dialog.getByTestId('no-mail-notice')
  await expect(notice).toContainText('Email is not set up yet, so the invitation will not be emailed.')
  await expect(notice).toHaveAttribute('role', 'status')
  await shot(page, 'r5-team-dialog-nochannel', ['[role=dialog] [data-testid=no-mail-notice] a[href]'])
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(opener).toBeFocused()

  await setRelay('ok')
  await opener.click()
  await expect(dialog).toBeVisible()
  await expect(dialog.getByTestId('no-mail-notice')).toHaveCount(0)
  const p = who('team')
  await expect(dialog.getByLabel('Role', { exact: true })).not.toHaveValue('')
  await dialog.getByLabel('Name', { exact: true }).fill(p.name)
  await dialog.getByLabel('Email (their username)').fill(p.email)
  await dialog.getByRole('button', { name: 'Add member' }).click()
  await expect(toastOf(page, 'Invitation emailed')).toContainText(`Invitation emailed to ${masked(p.email)}`)
  await page.getByPlaceholder('Search name, email or phone').fill(p.email)
  const row = page.getByRole('listitem').filter({ hasText: p.name })
  await expect(row.getByTestId('invite-line')).toHaveText(/^Invitation emailed /, { timeout: 30_000 })
  const b = row.getByRole('button', { name: /invitation for/ })
  await expect(b).toHaveText('Sent a moment ago')
  await expect(b).toHaveAccessibleName(`Sent a moment ago: invitation for ${p.name}`)
  await shot(page, 'r5-team-row', ['button[aria-label*="invitation for"]'])
  const mail = sink.mails.find((m) => m.to.includes(p.email))!
  expect(mail.subject).toMatch(/^Set your password for /)
  // Usernames & passwords (Super Admin): the same last send.
  await page.goto('/team?tab=logins')
})

// ---------------------------------------------------------------- the vendor sheet
test('the vendor sheet: a login is emailed from the company mail; a vendor switched off has no Send again', async () => {
  await setRelay('ok')
  const page = admin
  const v = await api.post(`${V}/billing/vendors`, { headers: bearer(), data: { name: `Review Vendor ${S}`, phone: `7${S}456` } })
  expect(v.status(), await v.text()).toBe(201)
  const vid = (await v.json()).data.id
  expect(vid).toBeTruthy()
  await page.goto('/billing?tab=vendors')
  await page.getByPlaceholder(/Search name, phone, GSTIN/).fill(`Review Vendor ${S}`)
  await page.getByRole('button', { name: `Review Vendor ${S}`, exact: true }).first().click()
  await expect(page.getByText('Partner portal').first()).toBeVisible({ timeout: 20_000 })
  await page.getByRole('button', { name: 'Give a login' }).click()
  const p = who('vendor')
  await page.getByLabel('Name', { exact: true }).fill(p.name)
  await page.getByLabel('Email', { exact: true }).fill(p.email)
  await page.getByRole('button', { name: 'Send invitation' }).click()
  await expect(toastOf(page, 'Invitation emailed')).toContainText(`Invitation emailed to ${masked(p.email)}`)
  const row = page.getByRole('listitem').filter({ hasText: p.email })
  await expect(row.getByTestId('invite-line')).toHaveText(/^Invitation emailed /)
  await shot(page, 'r6-vendor-sheet', ['button[aria-label*="invitation for"]'])
  // Switched off: the login cannot sign in, so an invitation is not offered.
  await page.getByRole('button', { name: 'Switch off' }).first().click()
  await page.getByRole('dialog').getByRole('button', { name: 'Switch off' }).click()
  await expect(page.getByText('Switched off').first()).toBeVisible()
  await expect(row.getByRole('button', { name: /invitation for/ })).toHaveCount(0)
  await shot(page, 'r6-vendor-sheet-off', ['button[aria-label*="invitation for"]'])
})

// ---------------------------------------------------------------- the partner's own screens
test('a partner adds a person from its portal: with no company mail it is told to ask the company; with it, the person is emailed', async ({ browser }) => {
  const { page } = await person(browser, 'vendor@demo.local')
  await setRelay('off')
  await page.goto('/portal/team')
  const opener = page.getByRole('button', { name: 'Add a person' })
  await opener.click()
  const dialog = page.getByRole('dialog', { name: 'Add a person' })
  await expect(dialog.getByTestId('no-mail-notice')).toContainText('Ask the company that runs this portal to connect its email first.')
  await shot(page, 'r7-portal-team-nochannel')
  await page.keyboard.press('Escape')
  await expect(opener).toBeFocused()
  await setRelay('ok')
  await opener.click()
  await expect(dialog.getByTestId('no-mail-notice')).toHaveCount(0)
  const p = who('portal')
  await dialog.getByLabel('Name').fill(p.name)
  await dialog.getByLabel('Email').fill(p.email)
  await dialog.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(toastOf(page, 'Invitation emailed')).toContainText(`Invitation emailed to ${masked(p.email)}`)
  const row = page.getByRole('listitem').filter({ hasText: p.email })
  await expect(row.getByTestId('invite-line')).toHaveText(/^Invitation emailed /)
  await shot(page, 'r7-portal-team-row', ['button[aria-label*="invitation for"]'])
})

test('a distributor registers a dealer with a login: emailed once, and the dealer logins list shows it', async ({ browser }) => {
  const { page } = await person(browser, 'distributor@demo.local')
  await setRelay('off')
  await page.goto('/portal/selling')
  await page.getByRole('radio', { name: 'My dealers' }).or(page.getByRole('tab', { name: 'My dealers' })).or(page.getByRole('button', { name: 'My dealers' })).first().click()
  const opener = page.getByRole('button', { name: 'Add a dealer' })
  await opener.click()
  const dialog = page.getByRole('dialog', { name: 'Add a dealer' })
  // No company mail yet: the dealer's login section says so before anything is pressed (and the keyboard comes back to the opener).
  await dialog.getByLabel('Phone').fill(`5${S}321`)
  await dialog.getByRole('button', { name: /Check|Look up|Continue/ }).first().click()
  await expect(dialog.getByLabel('Dealer name')).toBeVisible()
  const notice = dialog.getByTestId('no-mail-notice')
  await expect(notice).toContainText('Ask the company that runs this portal to connect its email first.')
  await notice.scrollIntoViewIfNeeded()
  await shot(page, 'r8-dealer-add-nochannel')
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(opener).toBeFocused()
  await setRelay('ok')
  await opener.click()
  const phone = `6${S}789`
  await dialog.getByLabel('Phone').fill(phone)
  await dialog.getByRole('button', { name: /Check|Look up|Continue/ }).first().click()
  await expect(dialog.getByLabel('Dealer name')).toBeVisible()
  const p = who('dealer')
  await dialog.getByLabel('Dealer name').fill(`Review Dealer ${S}`)
  await expect(dialog.getByTestId('no-mail-notice')).toHaveCount(0)
  await dialog.getByLabel('Login name').fill(p.name)
  await dialog.getByLabel('Login email').fill(p.email)
  await shot(page, 'r8-dealer-add')
  await dialog.getByRole('button', { name: /Register|Add the dealer|Save/ }).last().click()
  await expect(toastOf(page, 'Invitation emailed')).toContainText(`Invitation emailed to ${masked(p.email)}`)
  await expect.poll(() => sink.mails.filter((m) => m.to.includes(p.email)).length).toBe(1)
  const logins = page.getByRole('row').filter({ hasText: `Review Dealer ${S}` }).getByRole('button', { name: 'Logins' })
  await logins.click()
  const ld = page.getByRole('dialog', { name: /Logins of/ })
  const row = ld.getByRole('listitem').filter({ hasText: p.email })
  await expect(row.getByTestId('invite-line')).toHaveText(/^Invitation emailed /)
  await shot(page, 'r8-dealer-logins', ['[role=dialog] button[aria-label*="invitation for"]'])
})

// ---------------------------------------------------------------- the person's own account
test('forgot password answers the same for an address nobody has; the page says nothing about whether a mail went', async ({ browser }) => {
  const ctx = await browser.newContext()
  contexts.push(ctx)
  const page = await ctx.newPage()
  watch(page)
  await setRelay('ok')
  await page.goto('/forgot-password')
  await page.getByLabel('Email').fill(`nobody.${S}@example.test`)
  await page.getByRole('button', { name: /send|reset/i }).first().click()
  await expect(page.getByText(/If an account exists|check your email|reset link/i).first()).toBeVisible()
  const text = (await page.locator('main, body').first().innerText()).replace(/\s+/g, ' ')
  await shot(page, 'r9-forgot-password')
  expect(text).not.toMatch(/token=|reset-password\?/)
})

test('Profile: changing the login email shows the check was sent to the new address, in words that match what happened', async ({ browser }) => {
  await setRelay('ok')
  const staff = who('profile')
  const made = await api.post(`${V}/users`, { headers: bearer(), data: { name: staff.name, email: staff.email, password: PASSWORD, roleId: await roleOf('sales_executive') } })
  expect(made.status(), await made.text()).toBe(201)
  const { page } = await person(browser, staff.email)
  await page.goto('/profile')
  await page.getByRole('button', { name: 'Edit your details' }).click()
  const dialog = page.getByRole('dialog', { name: 'Edit your details' })
  const next = `review.profile.new.${S}@example.test`
  await dialog.getByLabel('Email').fill(next)
  await dialog.getByLabel('Current password').fill(PASSWORD)
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(toastOf(page, 'Verification email sent')).toContainText(`Verification email sent to ${masked(next)}`)
  await expect.poll(() => sink.mails.filter((m) => m.to.includes(next)).length).toBe(1)
  await shot(page, 'r10-profile', ['button[aria-label^="Email unverified"]'])
})

async function roleOf(key: string): Promise<string> {
  const r = await api.get(`${V}/roles`, { headers: bearer() })
  return (await r.json()).data.roles.find((x: { key: string }) => x.key === key).id
}
