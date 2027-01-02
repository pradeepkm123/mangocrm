import type { Browser, BrowserContext, Locator, Page } from '@playwright/test'
import { test, expect, signIn } from './fixtures'
import { measureContrast, type ContrastRow } from './contrast-measure'

/**
 * Review of the shared screens (docs/HRMS_PLAN.md, the closing round, track D): what the builder's own specs (ui-sheet, ui-contrast, hrms-assets, hrms-home,
 * hrms-feedback) do not reach.
 *
 *   1. Every side sheet that holds something typed or chosen and not yet saved asks "Throw away what you wrote?" before Escape, a click beside it, its Close
 *      button or its own Close button in the footer throws it away: the photographs chosen for an event, a note or papers on a resignation.
 *   2. Focus still goes back to the button or row that opened a sheet when the computer is slow (the bug that once failed the feedback spec's focus test).
 *   3. A toast never covers the Close button of a sheet at the widths between a phone and a desktop either.
 *   4. The colours that the tokens of src/index.css give to words: links and status words keep their deeper "text" colour on paper (print), the words of a white
 *      pill keep the brand colour in dark, a label that stands on the page itself reads at 4.5:1 under the strongest light of the page (read from the pixels).
 *
 * One sign-in per person (the limit is 30 in 15 minutes).
 */

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

type Who = { ctx: BrowserContext; page: Page; problems: string[] }
const who: Record<string, Who> = {}
/** Requests a test provokes on purpose, by status. */
let expected = new Set<number>()

async function person(browser: Browser, email: string): Promise<Who> {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  // The month-end backup reminder opens a dialog over the Super Admin's page in the first days of a month: "Remind me later" is remembered for the tab.
  await ctx.addInitScript(() => { try { sessionStorage.setItem('backup:later', '1') } catch { /* private mode */ } })
  // The page asks Google for its font; a computer that cannot reach it (or is busy) fails the request, which is not what this spec is about.
  await ctx.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, (r) => r.fulfill({ status: 200, contentType: 'text/css', body: '' }))
  const page = await ctx.newPage()
  const problems: string[] = []
  page.on('console', (m) => { if (m.type() === 'error' && !(expected.size && /status of (\d+)/.test(m.text()) && expected.has(Number(/status of (\d+)/.exec(m.text())?.[1])))) problems.push(`console: ${m.text()}`) })
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
  page.on('requestfailed', (r) => { if (!/ERR_ABORTED/.test(r.failure()?.errorText || '')) problems.push(`request failed: ${r.method()} ${r.url()} ${r.failure()?.errorText}`) })
  page.on('response', (r) => { if (r.url().includes('/api/') && r.status() >= 500 && !expected.has(r.status())) problems.push(`http ${r.status()} ${r.request().method()} ${r.url()}`) })
  await signIn(page, email)
  return { ctx, page, problems }
}

const question = (page: Page) => page.getByRole('dialog', { name: 'Throw away what you wrote?' })
/**
 * The question fades out for a moment after it is answered, and is the top layer until it is gone (its words go at once, so it is no longer found by its name): a key
 * pressed in that moment goes to it, not to the sheet. So the answers wait until the sheet is the only dialog left.
 */
const keepWriting = async (page: Page) => {
  await question(page).getByRole('button', { name: 'Keep writing' }).click()
  await expect(page.locator('[role="dialog"]')).toHaveCount(1)
}
const throwAway = async (page: Page) => {
  await question(page).getByRole('button', { name: 'Throw it away' }).click()
  await expect(page.locator('[role="dialog"]')).toHaveCount(0)
}
/** Every animation that ends (the aurora behind the glass goes on for ever) has ended. */
const still = async (page: Page) => {
  await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => undefined))))
  await page.waitForTimeout(120)
}

// The tests do not build on each other, so a failure in one does not stop the rest.
test.describe.configure({ timeout: 240_000 })

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000)
  who.hr = await person(browser, 'hr@demo.local')
  who.admin = await person(browser, 'admin@demo.local')
})
test.afterAll(async () => {
  const bad = Object.entries(who).flatMap(([name, w]) => w.problems.map((p) => `${name}: ${p}`))
  await Promise.all(Object.values(who).map((w) => w.ctx.close()))
  expect(bad, bad.join('\n')).toEqual([])
})

// ---------------------------------------------------------------------------------------------------------------------------------------------
// 1. Sheets that hold something that is not saved
// ---------------------------------------------------------------------------------------------------------------------------------------------

test('an event sheet with a photograph chosen but not yet added asks before it is thrown away (Escape, Close, the footer Close, a click beside it)', async () => {
  const { page } = who.hr
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/hrms/events')
  await page.getByRole('radio', { name: /^Over/ }).click()
  // The list keeps showing the events that were up until the new list has come, so the row is one of the events that are over.
  const row = page.getByRole('list', { name: 'Events' }).getByRole('button', { name: /: open, over$/ }).first()
  await expect(row).toBeVisible()
  await row.focus()
  await page.keyboard.press('Enter')
  const sheet = page.getByRole('dialog').first()
  await expect(sheet.getByRole('tab', { name: /^Photographs/ })).toBeVisible()

  // Nothing chosen yet: Escape closes it at once.
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()
  await expect(question(page)).toHaveCount(0)
  await expect(row).toBeFocused()

  await page.keyboard.press('Enter')
  await expect(sheet).toBeVisible()
  await sheet.getByRole('tab', { name: /^Photographs/ }).click()
  await sheet.locator('input[type=file]').setInputFiles({ name: 'review-photo.png', mimeType: 'image/png', buffer: PNG })
  const remove = sheet.getByRole('button', { name: /^Remove / })
  await expect(remove).toBeVisible()
  await expect(sheet.getByRole('button', { name: /^Add 1 photograph to the event/ })).toBeEnabled()

  // Escape, the Close in the header and the Close in the footer each ask; "Keep writing" leaves the sheet and the picture as they were.
  await page.keyboard.press('Escape')
  await expect(question(page)).toBeVisible()
  await keepWriting(page)
  await expect(sheet).toBeVisible()
  await expect(remove).toBeVisible()
  await sheet.getByRole('button', { name: 'Close', exact: true }).first().click()
  await expect(question(page)).toBeVisible()
  await keepWriting(page)
  await sheet.getByRole('button', { name: 'Close', exact: true }).last().click()
  await expect(question(page)).toBeVisible()
  await keepWriting(page)
  await page.mouse.click(20, 450)
  await expect(question(page)).toBeVisible()
  await keepWriting(page)
  await expect(sheet).toBeVisible()
  await expect(remove).toBeVisible()

  // Throwing it away closes the sheet and focus goes back to the row that opened it.
  await page.keyboard.press('Escape')
  await throwAway(page)
  await expect(sheet).toBeHidden()
  await expect(row).toBeFocused()

  // Taking the picture off again is "nothing chosen": no question.
  await page.keyboard.press('Enter')
  await expect(sheet).toBeVisible()
  await sheet.getByRole('tab', { name: /^Photographs/ }).click()
  await sheet.locator('input[type=file]').setInputFiles({ name: 'review-photo-2.png', mimeType: 'image/png', buffer: PNG })
  await expect(remove).toBeVisible()
  await remove.click()
  await expect(remove).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()
  await expect(question(page)).toHaveCount(0)
})

test('a resignation sheet with a note typed or papers chosen asks before they are thrown away', async () => {
  const { page } = who.hr
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/hrms/exits')
  const row = page.getByRole('row', { name: /Karthik/ }).first()
  await expect(row).toBeVisible()
  await row.focus()
  await page.keyboard.press('Enter')
  const sheet = page.getByRole('dialog').first()
  const note = sheet.getByLabel('Add a note')
  await expect(note).toBeVisible()

  // Nothing typed: Escape closes at once.
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()
  await expect(question(page)).toHaveCount(0)

  // A note typed: Escape asks, and "Keep writing" keeps the words.
  await row.focus()
  await page.keyboard.press('Enter')
  await expect(note).toBeVisible()
  await note.fill('A note that has not been added yet')
  await page.keyboard.press('Escape')
  await expect(question(page)).toBeVisible()
  await keepWriting(page)
  await expect(sheet).toBeVisible()
  await expect(note).toHaveValue('A note that has not been added yet')
  await sheet.getByRole('button', { name: 'Close', exact: true }).first().click()
  await expect(question(page)).toBeVisible()
  await keepWriting(page)

  // Papers chosen and not yet attached: asked as well (the words are cleared first, so it is the papers that ask).
  await note.fill('')
  await sheet.getByRole('button', { name: 'Attach papers' }).click()
  await sheet.locator('input[type=file]').setInputFiles({ name: 'review-paper.png', mimeType: 'image/png', buffer: PNG })
  await expect(sheet.getByRole('button', { name: /^Remove review-paper/ })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(question(page)).toBeVisible()
  await keepWriting(page)
  await expect(sheet).toBeVisible()

  // Throw it away: closed, and focus back on the row.
  await page.keyboard.press('Escape')
  await throwAway(page)
  await expect(sheet).toBeHidden()
  await expect(row).toBeFocused()
})

test('a question asked by a click beside the sheet leaves focus inside the sheet, and two quick presses of Escape ask once', async () => {
  const { page } = who.hr
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/hrms/settlements')
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const sheet = page.getByRole('dialog', { name: 'Settlement settings' })
  const days = sheet.getByLabel('Divide the monthly salary by (days)')
  await expect(days).toBeVisible()
  await days.fill('27')
  // A click beside the sheet takes focus off the field; when the answer is "Keep writing" the field has it again, so the keyboard goes on where it was.
  await page.mouse.click(20, 450)
  await expect(question(page)).toBeVisible()
  await keepWriting(page)
  await expect(days).toBeFocused()
  await expect(days).toHaveValue('27')
  // The same by keyboard: Escape asks and the answer gives focus back to the field.
  await page.keyboard.press('Escape')
  await expect(question(page)).toBeVisible()
  await expect(question(page).locator(':focus')).toHaveCount(1)
  // Radix takes a few frames to make the question the layer that Escape goes to; a press before that reaches the sheet, which is already asking and ignores it.
  await page.waitForTimeout(400)
  await page.keyboard.press('Escape')
  await expect(page.locator('[role="dialog"]')).toHaveCount(1)
  await expect(days).toBeFocused()
  // Two quick presses of Escape ask once (the second cannot open a second question over the first).
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await page.waitForTimeout(500)
  expect(await question(page).count(), 'questions open after two quick presses').toBeLessThanOrEqual(1)
  if (await question(page).count()) await keepWriting(page)
  await expect(sheet).toBeVisible()
  await expect(days).toHaveValue('27')
  await page.keyboard.press('Escape')
  await throwAway(page)
  await expect(sheet).toBeHidden()
})

// ---------------------------------------------------------------------------------------------------------------------------------------------
// 2. Focus goes back to the opener on a slow computer
// ---------------------------------------------------------------------------------------------------------------------------------------------

test('on a slow computer (six times slower) focus still goes back to the button that opened a sheet, and to the row that opened a ticket', async () => {
  const { page } = who.hr
  await page.setViewportSize({ width: 1440, height: 900 })
  const cdp = await page.context().newCDPSession(page)
  try {
    await page.goto('/hrms/settlements')
    const button = page.getByRole('button', { name: 'Settings', exact: true })
    await expect(button).toBeVisible()
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 })
    for (let round = 0; round < 3; round++) {
      await button.focus()
      await page.keyboard.press('Enter')
      const sheet = page.getByRole('dialog', { name: 'Settlement settings' })
      const days = sheet.getByLabel('Divide the monthly salary by (days)')
      await expect(days).toBeVisible({ timeout: 20_000 })
      await days.fill(String(26 + round))
      await page.keyboard.press('Escape')
      await expect(question(page)).toBeVisible({ timeout: 20_000 })
      await question(page).getByRole('button', { name: 'Throw it away' }).click()
      await expect(sheet).toBeHidden({ timeout: 20_000 })
      await expect(button, `round ${round + 1}: focus is back on the button`).toBeFocused({ timeout: 10_000 })
    }

    // A ticket, opened from its row with the keyboard, with a reply typed and thrown away.
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 })
    await page.goto('/hrms/grievances')
    const list = page.getByRole('list', { name: 'Tickets' })
    const row = list.getByRole('button').first()
    await expect(row).toBeVisible()
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 })
    for (let round = 0; round < 3; round++) {
      await row.focus()
      await page.keyboard.press('Enter')
      const sheet = page.getByRole('dialog').first()
      const reply = sheet.getByLabel('Your reply to the employee')
      await expect(reply).toBeVisible({ timeout: 30_000 })
      await reply.fill(`Words to throw away ${round}`)
      await page.keyboard.press('Escape')
      await expect(question(page)).toBeVisible({ timeout: 20_000 })
      await question(page).getByRole('button', { name: 'Throw it away' }).click()
      await expect(sheet).toBeHidden({ timeout: 20_000 })
      await expect(row, `round ${round + 1}: focus is back on the row`).toBeFocused({ timeout: 10_000 })
    }
  } finally {
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 }).catch(() => undefined)
  }
})

// ---------------------------------------------------------------------------------------------------------------------------------------------
// 3. Toasts and the Close button of a sheet, at the widths between a phone and a desktop
// ---------------------------------------------------------------------------------------------------------------------------------------------

test('a toast is never drawn over the Close button of a ticket sheet at 1280, 1024, 768 and 600 px, and goes back up when the sheet has closed', async () => {
  const { page } = who.hr
  expected = new Set([500])
  try {
    await page.route('**/api/v1/hrms/grievances/*', async (route) => {
      const m = route.request().method()
      if (m === 'GET' || m === 'HEAD') return route.continue()
      await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ success: false, error: { code: 'INTERNAL', message: 'The change could not be saved just now' } }) })
    })
    for (const w of [1280, 1024, 768, 600]) {
      await page.setViewportSize({ width: w, height: 900 })
      await page.goto('/hrms/grievances')
      const row = page.getByRole('list', { name: 'Tickets' }).getByRole('button').first()
      await row.click()
      const sheet = page.getByRole('dialog').first()
      const handle = sheet.getByRole('region', { name: 'Handle this ticket' })
      await expect(handle).toBeVisible({ timeout: 30_000 })
      await still(page)
      const priority = handle.getByLabel('Priority')
      const options = await priority.locator('option').evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value))
      const current = await priority.inputValue()
      await priority.selectOption(options.find((o) => o && o !== current)!)
      const toast = page.locator('[data-sonner-toast]').first()
      await expect(toast).toBeVisible()
      await page.waitForTimeout(700)
      const close = sheet.getByRole('button', { name: 'Close', exact: true }).first()
      const t = (await toast.boundingBox())!
      const c = (await close.boundingBox())!
      const apart = t.y >= c.y + c.height || t.y + t.height <= c.y || t.x >= c.x + c.width || t.x + t.width <= c.x
      expect(apart, `at ${w}px the toast ${JSON.stringify(t)} is over the Close button ${JSON.stringify(c)}`).toBe(true)
      expect(await close.evaluate((el) => { const r = el.getBoundingClientRect(); const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return Boolean(at && el.contains(at)) }), `at ${w}px something is over Close`).toBe(true)
      // With the sheet gone the toasts go back to where they start.
      await page.keyboard.press('Escape')
      await expect(sheet).toBeHidden()
      await page.waitForTimeout(500)
    }
  } finally {
    expected = new Set()
    await page.unroute('**/api/v1/hrms/grievances/*')
  }
})

// ---------------------------------------------------------------------------------------------------------------------------------------------
// 3b. An address that names something that is not there
// ---------------------------------------------------------------------------------------------------------------------------------------------

test('a link to an asset, an assignment, a return or a repair that is not there says so plainly, and its sheet does not still say that it is loading', async () => {
  const { page } = who.hr
  await page.setViewportSize({ width: 1440, height: 900 })
  // The browser logs the 404 that the page was told to expect.
  expected = new Set([404])
  try {
    for (const [route, what] of [['inventory', 'asset'], ['assignments', 'assignment'], ['returns', 'assignment'], ['repairs', 'repair']] as const) {
      await page.goto(`/hrms/assets/${route}?open=000000000000000000000000`)
      const sheet = page.getByRole('dialog').first()
      await expect(sheet.getByText(`We could not find that ${what}`)).toBeVisible({ timeout: 30_000 })
      await expect(sheet, `${route}: the sheet says it is loading above a line that says it is not there`).not.toContainText(/loading/i)
      await sheet.getByRole('button', { name: 'Close', exact: true }).first().click()
      await expect(sheet).toBeHidden()
      expect(new URL(page.url()).search, `${route}: the address no longer names it`).toBe('')
    }
  } finally {
    expected = new Set()
  }
})

// ---------------------------------------------------------------------------------------------------------------------------------------------
// 4. The colours of the shared tokens
// ---------------------------------------------------------------------------------------------------------------------------------------------

test('a link or a status word that says print:text-inherit prints in the colour around it, not in the screen colour of its token', async () => {
  const { page } = who.admin
  await page.goto('/dashboard')
  await expect(page.locator('main#main-content')).toBeVisible({ timeout: 30_000 })
  await page.emulateMedia({ media: 'print' })
  try {
    const got = await page.evaluate(() => {
      const box = document.createElement('div')
      box.id = 'print-probe'
      box.style.color = 'rgb(1, 2, 3)'
      box.innerHTML = '<a href="#" id="p-accent" class="text-accent print:text-inherit">link</a> <b id="p-bad" class="text-bad print:text-inherit">bad</b> <b id="p-plain" class="text-accent">plain</b>'
      document.body.appendChild(box)
      const c = (id: string) => getComputedStyle(document.getElementById(id)!).color
      const out = { accent: c('p-accent'), bad: c('p-bad'), plain: c('p-plain') }
      box.remove()
      return out
    })
    expect(got.accent, 'a link with print:text-inherit').toBe('rgb(1, 2, 3)')
    expect(got.bad, 'a status word with print:text-inherit').toBe('rgb(1, 2, 3)')
    // Without the print class, the colour on paper is still the token's (not the inherited one).
    expect(got.plain).not.toBe('rgb(1, 2, 3)')
  } finally {
    await page.emulateMedia({ media: 'screen' })
  }
})

const THEMES = ['light', 'dark'] as const
const setTheme = (page: Page, theme: (typeof THEMES)[number]) => page.evaluate((t) => document.documentElement.classList.toggle('dark', t === 'dark'), theme)

/** WCAG relative luminance and contrast ratio of sRGB colours (0 to 255 each). */
const luminance = (rgb: number[]) => {
  const [r, g, b] = rgb.map((v) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrastOf = (a: number[], b: number[]) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

/**
 * The contrast of an element's words against what is really painted behind them, as a person sees it: the colour of the words, and the commonest colour of the pixels
 * in the element's box (the letters are the few). The light of the page (the aurora behind the glass) is in that, which a reading of the styles alone is not sure of.
 */
async function drawn(page: Page, el: Locator) {
  await el.scrollIntoViewIfNeeded()
  const box = (await el.boundingBox())!
  const fg = (await el.evaluate((e) => getComputedStyle(e).color)).match(/\d+(\.\d+)?/g)!.slice(0, 3).map(Number)
  const shot = await page.screenshot({ clip: { x: Math.max(0, box.x - 2), y: Math.max(0, box.y - 2), width: box.width + 4, height: box.height + 4 } })
  const bg = await page.evaluate(async (b64) => {
    const img = new Image()
    img.src = 'data:image/png;base64,' + b64
    await img.decode()
    const canvas = document.createElement('canvas')
    canvas.width = img.width
    canvas.height = img.height
    const g = canvas.getContext('2d')!
    g.drawImage(img, 0, 0)
    const d = g.getImageData(0, 0, canvas.width, canvas.height).data
    const seen = new Map<string, number>()
    for (let i = 0; i < d.length; i += 4) {
      const k = d[i] + ',' + d[i + 1] + ',' + d[i + 2]
      seen.set(k, (seen.get(k) || 0) + 1)
    }
    return [...seen.entries()].sort((a, b) => b[1] - a[1])[0][0].split(',').map(Number)
  }, shot.toString('base64'))
  return { fg, bg, ratio: Math.round(contrastOf(fg, bg) * 100) / 100 }
}

test('the Check in button of the attendance banner (a white pill) reads in dark as well as in light', async () => {
  const { page } = who.admin
  await page.goto('/attendance')
  const button = page.getByRole('button', { name: /^(Check in|Check out)/ }).first()
  await expect(button).toBeVisible({ timeout: 30_000 })
  const found: string[] = []
  for (const theme of THEMES) {
    await setTheme(page, theme)
    await page.waitForTimeout(250)
    const r = await drawn(page, button)
    if (r.ratio < 4.5) found.push(`${theme}: ${r.ratio}:1 (needs 4.5), words rgb(${r.fg}) on rgb(${r.bg})`)
  }
  await setTheme(page, 'light')
  expect(found, found.join('\n')).toEqual([])
})

test('the name of a group of reports, which stands on the page itself under the strongest light of the page, reads at 4.5:1', async () => {
  const { page } = who.admin
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/network-reports')
  const label = page.locator('main div.uppercase.tracking-wider').first()
  await expect(label).toBeVisible({ timeout: 30_000 })
  // The lights behind the glass drift for ever; every reading is taken where they start, which is where the corner of the page is deepest.
  await page.evaluate(() => document.getAnimations().forEach((a) => { a.pause(); a.currentTime = 0 }))
  await page.waitForTimeout(300)
  const r = await drawn(page, label)
  expect(r.ratio, `the group name is rgb(${r.fg}) on rgb(${r.bg})`).toBeGreaterThanOrEqual(4.5)
})

test('the "That is every step" line that ends a guide of the Helper reads at 4.5:1 in light and dark', async () => {
  const { page } = who.admin
  await page.goto('/helper')
  const ask = page.getByLabel('Ask the Helper a question')
  await expect(ask).toBeVisible({ timeout: 30_000 })
  await ask.fill('How do I create a login for a new distributor?')
  await page.getByRole('button', { name: 'Send the question' }).click()
  const guide = page.locator('article[aria-label]').first()
  await expect(guide).toBeVisible({ timeout: 30_000 })
  const steps = guide.locator('ol > li button[aria-pressed]')
  const n = await steps.count()
  expect(n, 'the steps of the guide').toBeGreaterThan(1)
  for (let i = 0; i < n; i++) await steps.nth(i).click()
  await expect(guide.getByRole('status').filter({ hasText: 'That is every step' })).toBeVisible()
  const found: string[] = []
  for (const theme of THEMES) {
    await setTheme(page, theme)
    await page.waitForTimeout(150)
    const m = await page.evaluate(measureContrast, { root: 'article[aria-label]' })
    const row = (m.rows as ContrastRow[]).find((r) => r.text.startsWith('That is every step'))
    expect(row, `the line was measured in ${theme}`).toBeTruthy()
    if (row!.ratio < row!.need) found.push(`${theme}: ${row!.ratio}:1 (needs ${row!.need}) ${row!.fg} on ${row!.bg}`)
  }
  await setTheme(page, 'light')
  expect(found, found.join('\n')).toEqual([])
})

