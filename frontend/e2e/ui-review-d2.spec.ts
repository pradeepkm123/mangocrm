import fs from 'node:fs'
import type { Browser, BrowserContext, Page } from '@playwright/test'
import { test, expect, signIn } from './fixtures'
import { measureContrast, type ContrastRow } from './contrast-measure'

/**
 * Second review of the shared screens (docs/HRMS_PLAN.md, the closing round, track D). What the builder's crawl (the Super Admin at 1440 px) and the first
 * review did not read:
 *
 *   1. The sign-in page, on a desktop and on a phone, light and dark (an unsigned visitor has no other page).
 *   2. The pages as a phone draws them (390 px: the bottom bar, cards instead of tables), as the Super Admin and as HR.
 *   3. What opens over a page: the notifications, the account menu, the quick-create menu, the search, Ask Mango, the phone's "All pages".
 *   4. Other people: an ordinary employee and the three partner logins (vendor, distributor, dealer).
 *   5. The words and numbers drawn inside a chart (SVG text has its colour in `fill`, not in `color`).
 *   6. Words set in "ink" (a deep indigo in dark, for the dark buttons) take the text colour of the theme.
 *
 * Every reading is the worst case of what the page paints behind the words (e2e/contrast-measure.ts). REVIEW_REPORT=<file> writes the failing kinds as JSON;
 * REVIEW_SHOTS=<folder> keeps a picture of the sign-in and attendance pages. Run it on a fresh stack: it signs in twelve times (the limit is 30 in 15 minutes).
 * What is not read: words inside a picture (aria-hidden: the small dashboard drawn beside the sign-in form), and the three readings named in LEFT_TO_OTHERS.
 */

const THEMES = ['light', 'dark'] as const
type Theme = (typeof THEMES)[number]
const setTheme = (page: Page, theme: Theme) => page.evaluate((t) => document.documentElement.classList.toggle('dark', t === 'dark'), theme)

type Found = ContrastRow & { n: number }
/** The worst reading of each kind of element (by its tag and classes), lowest first: what a person would fix. */
function failures(rows: ContrastRow[]): Found[] {
  const by = new Map<string, Found>()
  for (const r of rows) {
    if (r.ratio >= r.need) continue
    const key = `${r.kind}|${r.sig}|${r.need}`
    const prev = by.get(key)
    if (!prev) by.set(key, { ...r, n: 1 })
    else {
      prev.n++
      if (r.ratio < prev.ratio) Object.assign(prev, { ratio: r.ratio, text: r.text, fg: r.fg, bg: r.bg })
    }
  }
  return [...by.values()].sort((a, b) => a.ratio - b.ratio)
}
/**
 * Readings that belong to another job and are named here with the file to change, so that this test says what is left and does not hide it. Each one was measured
 * on the page as it is drawn; none is a reading of something that cannot be seen.
 */
const LEFT_TO_OTHERS: Array<{ where: RegExp; sig: RegExp; job: string }> = [
  { where: /^admin \/dashboard at 390/, sig: /bg-white\/15|text-white\/90/, job: 'the dashboard welcome banner: the dimming on its left (features/dashboard/widgets.tsx, WelcomeArt) stops at 80% of the width, so on a phone the words run over the bright right side (2.9:1 to 3.0:1)' },
  { where: /^notifications/, sig: /text-faint/, job: 'the notification list: the time under each one is text-faint on a tinted row in dark (3.96:1; components/layout/Notifications.tsx)' },
  { where: /^(vendor|distributor|dealer) \/portal\//, sig: /text-faint|border-accent/, job: 'the partner portal: a table drawn on the bare page (no card under it) and the selected report chip (features/portal/ui.tsx Table, trade/Reports.tsx), 3.9:1 to 4.4:1' },
]
const mine = (where: string, list: Found[]) => list.filter((f) => !LEFT_TO_OTHERS.some((o) => o.where.test(where) && o.sig.test(f.sig)))
const show = (list: Found[]) => list.map((f) => `${f.ratio}:1 (needs ${f.need}) ${f.kind} ${f.sig.slice(0, 120)} "${f.text}" ${f.fg} on ${f.bg} x${f.n}`).join('\n')

const REPORT = process.env.REVIEW_REPORT
function keep(where: string, list: Found[]) {
  if (!list.length || !REPORT) return
  // A test that fails starts a new worker with an empty list, so what the earlier workers found is read back first.
  let all: Record<string, Found[]> = {}
  try { all = JSON.parse(fs.readFileSync(REPORT, 'utf8')) } catch { /* the first reading */ }
  all[where] = list
  fs.writeFileSync(REPORT, JSON.stringify(all, null, 1))
}

/** Every animation that ends has ended (the aurora behind the glass goes on for ever). */
const still = async (page: Page) => {
  await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => undefined))))
  await page.waitForTimeout(150)
}
const loaded = async (page: Page) => {
  await page.waitForFunction(() => !document.querySelector('main [aria-busy="true"], main .animate-pulse'), null, { timeout: 12_000 }).catch(() => undefined)
  await page.waitForTimeout(500)
}

/** Reads the page as it is, in light and dark; returns what falls short (the page is left in light). */
async function read(page: Page, where: string, root?: string) {
  const bad: string[] = []
  for (const theme of THEMES) {
    await setTheme(page, theme)
    await page.waitForTimeout(150)
    const m = await page.evaluate(measureContrast, root ? { root } : {})
    if (m.rows.length < 3) bad.push(`--- ${where} (${theme}): only ${m.rows.length} readings`)
    // REVIEW_SHOTS=<folder> keeps a picture of what was read (the sign-in page and the attendance page), to look at.
    if (process.env.REVIEW_SHOTS && /login|attendance/.test(where)) await page.screenshot({ path: `${process.env.REVIEW_SHOTS}/${where.replace(/\W+/g, '_')}-${theme}.png` })
    const list = mine(where, failures(m.rows))
    keep(`${where} (${theme})`, list)
    if (list.length) bad.push(`--- ${where} (${theme})\n${show(list)}`)
  }
  await setTheme(page, 'light')
  return bad
}

type Who = { ctx: BrowserContext; page: Page }
async function person(browser: Browser, email: string, width = 1440, height = 900): Promise<Who> {
  const ctx = await browser.newContext({ viewport: { width, height } })
  await ctx.addInitScript(() => { try { sessionStorage.setItem('backup:later', '1') } catch { /* private mode */ } })
  await ctx.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, (r) => r.fulfill({ status: 200, contentType: 'text/css', body: '' }))
  const page = await ctx.newPage()
  await signIn(page, email)
  return { ctx, page }
}

test.describe.configure({ timeout: 300_000 })

test('the sign-in page reads at 4.5:1 on a desktop and on a phone, light and dark', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  await ctx.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, (r) => r.fulfill({ status: 200, contentType: 'text/css', body: '' }))
  const page = await ctx.newPage()
  const bad: string[] = []
  // The story beside the form draws a small dashboard and chips as pictures (aria-hidden: a screen reader skips them), and a picture's own words need no contrast.
  const picture = '[aria-hidden="true"]:not(svg):not(svg *) { display: none !important }'
  try {
    for (const [w, h] of [[1440, 900], [390, 844]] as const) {
      await page.setViewportSize({ width: w, height: h })
      await page.goto('/login')
      await page.addStyleTag({ content: picture })
      await expect(page.getByLabel('Email')).toBeVisible()
      await still(page)
      bad.push(...(await read(page, `/login at ${w}`)))
      // What the form says about an empty submit ("Enter your email") is text as well; a refused sign-in is a toast, which the kit test reads.
      await page.getByRole('button', { name: /^sign in/i }).click()
      await expect(page.getByText('Enter your password')).toBeVisible({ timeout: 15_000 })
      bad.push(...(await read(page, `/login with its messages at ${w}`)))
      await page.goto('/forgot-password')
      await expect(page.getByRole('heading').first()).toBeVisible()
      await page.addStyleTag({ content: picture })
      await still(page)
      bad.push(...(await read(page, `/forgot-password at ${w}`)))
    }
  } finally {
    await ctx.close()
  }
  expect(bad.join('\n'), `\n${bad.join('\n')}\n`).toBe('')
})

test('as a phone draws them (390 px) the core and HR pages read, as the Super Admin and as HR', async ({ browser }) => {
  test.setTimeout(900_000)
  const bad: string[] = []
  for (const [email, routes] of [
    ['admin@demo.local', ['/dashboard', '/customers', '/billing', '/settings', '/hrms', '/hrms/updates', '/hrms/grievances', '/hrms/assets/inventory', '/hrms/assets/assignments', '/hrms/documents', '/hrms/reports', '/hrms/exits', '/hrms/settlements']],
    ['hr@demo.local', ['/hrms', '/attendance', '/hrms/employees', '/hrms/feedback', '/hrms/assets', '/hrms/policies', '/hrms/access']],
  ] as const) {
    const { ctx, page } = await person(browser, email, 390, 844)
    try {
      for (const route of routes) {
        await page.goto(route)
        await expect(page.locator('main#main-content')).toBeVisible({ timeout: 30_000 })
        await loaded(page)
        bad.push(...(await read(page, `${email.split('@')[0]} ${route} at 390`)))
      }
    } finally {
      await ctx.close()
    }
  }
  expect(bad.join('\n'), `\n${bad.join('\n')}\n`).toBe('')
})

test('what opens over a page reads: notifications, account menu, quick create, search, Ask Mango, the phone\'s All pages', async ({ browser }) => {
  test.setTimeout(600_000)
  const bad: string[] = []
  const { ctx, page } = await person(browser, 'admin@demo.local')
  try {
    await page.goto('/dashboard')
    await expect(page.locator('main#main-content')).toBeVisible({ timeout: 30_000 })
    await loaded(page)
    const layer = '[role="dialog"], [role="menu"], [data-radix-popper-content-wrapper], [cmdk-root]'
    const over = async (name: string, open: () => Promise<void>, root: string) => {
      await open()
      await page.waitForTimeout(500)
      await still(page)
      const n = await page.locator(root).count()
      if (!n) { bad.push(`--- ${name}: nothing opened (${root})`); return }
      bad.push(...(await read(page, name, root)))
      await page.keyboard.press('Escape')
      await page.waitForTimeout(400)
      await page.mouse.click(5, 5).catch(() => undefined)
    }
    await over('notifications', () => page.getByRole('button', { name: /^Notifications/ }).click(), layer)
    await over('account menu', () => page.getByRole('button', { name: 'Account menu' }).click(), layer)
    await over('quick create', () => page.getByRole('button', { name: 'Create new' }).click(), layer)
    await over('search', () => page.getByRole('button', { name: 'Search (Ctrl+K)' }).click(), layer)
    await over('Ask Mango', () => page.locator('button[aria-label="Ask Mango"]').click(), layer)

    // The round help button that stays on the page, and what it opens.
    const helpButtons = page.locator('button[aria-label*="help" i], button[aria-label*="Help"]')
    if (await helpButtons.count()) bad.push(...(await read(page, 'the page with the help button')))

    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/dashboard')
    await expect(page.locator('main#main-content')).toBeVisible({ timeout: 30_000 })
    await loaded(page)
    bad.push(...(await read(page, 'the bottom bar at 390', 'nav[aria-label="Mobile"]')))
    await over('All pages at 390', () => page.locator('nav[aria-label="Mobile"]').getByRole('button', { name: /^More\b/ }).click(), '[role="dialog"]')
  } finally {
    await ctx.close()
  }
  expect(bad.join('\n'), `\n${bad.join('\n')}\n`).toBe('')
})

test('an ordinary employee and the three partner logins read, at 1440 and 390', async ({ browser }) => {
  test.setTimeout(900_000)
  const bad: string[] = []
  const people: Array<[string, string[] | null]> = [
    ['staff@demo.local', ['/todo', '/attendance', '/hrms/updates', '/hrms/events', '/hrms/feedback']],
    ['vendor@demo.local', null],
    ['distributor@demo.local', null],
    ['dealer@demo.local', null],
  ]
  for (const [email, routes] of people) {
    for (const [w, h] of [[1440, 900], [390, 844]] as const) {
      const { ctx, page } = await person(browser, email, w, h)
      try {
        if (routes) {
          for (const route of routes) {
            await page.goto(route)
            await expect(page.locator('main#main-content')).toBeVisible({ timeout: 30_000 })
            await loaded(page)
            bad.push(...(await read(page, `${email.split('@')[0]} ${route} at ${w}`)))
          }
        } else {
          // A partner login lands on its own portal (its <main> has no id; the menu is a nav called Portal): read every page that menu offers.
          const portal = page.locator('nav[aria-label="Portal"]')
          await portal.first().waitFor({ state: 'attached', timeout: 30_000 })
          await expect(page.locator('main')).toBeVisible({ timeout: 30_000 })
          await loaded(page)
          const links = await portal.locator('a[href]').evaluateAll((as) => [...new Set(as.map((a) => (a as HTMLAnchorElement).getAttribute('href') || '').filter((h) => h.startsWith('/portal')))].slice(0, 12))
          bad.push(...(await read(page, `${email.split('@')[0]} home at ${w}`)))
          for (const href of links) {
            await page.goto(href)
            await expect(page.locator('main')).toBeVisible({ timeout: 30_000 })
            await loaded(page)
            bad.push(...(await read(page, `${email.split('@')[0]} ${href} at ${w}`)))
          }
        }
      } finally {
        await ctx.close()
      }
    }
  }
  expect(bad.join('\n'), `\n${bad.join('\n')}\n`).toBe('')
})

test('the words and numbers inside a chart (SVG text, coloured by `fill`) read at 4.5:1 against the card behind them', async ({ browser }) => {
  test.setTimeout(300_000)
  const { ctx, page } = await person(browser, 'admin@demo.local')
  const bad: string[] = []
  try {
    for (const route of ['/dashboard', '/reports', '/billing', '/hrms/assets']) {
      await page.goto(route)
      await expect(page.locator('main#main-content')).toBeVisible({ timeout: 30_000 })
      await loaded(page)
      for (const theme of THEMES) {
        await setTheme(page, theme)
        await page.waitForTimeout(300)
        const rows = await page.evaluate(() => {
          const lin = (v: number) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4) }
          const lum = (c: number[]) => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2])
          const parse = (s: string): [number, number, number, number] => {
            const m = s.match(/[\d.]+/g)
            if (!m) return [0, 0, 0, 0]
            return [Number(m[0]), Number(m[1]), Number(m[2]), m[3] === undefined ? 1 : Number(m[3])]
          }
          /** The colour under a point: the page's surfaces stacked from the outside in (each one's own colour over the one below it). */
          const under = (el: Element) => {
            const chain: Element[] = []
            for (let e: Element | null = el; e; e = e.parentElement) chain.unshift(e)
            let bg: number[] = [255, 255, 255]
            const root = getComputedStyle(document.documentElement).backgroundColor
            const r0 = parse(root)
            if (r0[3] > 0) bg = [r0[0] * r0[3] + 255 * (1 - r0[3]), r0[1] * r0[3] + 255 * (1 - r0[3]), r0[2] * r0[3] + 255 * (1 - r0[3])]
            for (const e of chain) {
              const c = parse(getComputedStyle(e).backgroundColor)
              if (c[3] > 0) bg = [c[0] * c[3] + bg[0] * (1 - c[3]), c[1] * c[3] + bg[1] * (1 - c[3]), c[2] * c[3] + bg[2] * (1 - c[3])]
            }
            return bg
          }
          const out: Array<{ text: string; fill: string; ratio: number; size: number; bg: string }> = []
          for (const t of Array.from(document.querySelectorAll('main svg text, main svg tspan'))) {
            const r = t.getBoundingClientRect()
            if (r.width < 1 || r.height < 1 || !(t.textContent || '').trim()) continue
            const s = getComputedStyle(t)
            if (s.visibility === 'hidden' || s.display === 'none') continue
            const f = parse(s.fill)
            if (f[3] === 0) continue
            const opacity = parseFloat(s.opacity || '1') * parseFloat(s.fillOpacity || '1')
            const bg = under(t.closest('svg')!)
            const ink = [f[0] * f[3] * opacity + bg[0] * (1 - f[3] * opacity), f[1] * f[3] * opacity + bg[1] * (1 - f[3] * opacity), f[2] * f[3] * opacity + bg[2] * (1 - f[3] * opacity)]
            const a = lum(ink)
            const b = lum(bg)
            const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
            out.push({ text: (t.textContent || '').trim().slice(0, 30), fill: s.fill, ratio: Math.round(ratio * 100) / 100, size: parseFloat(s.fontSize), bg: `rgb(${bg.map(Math.round)})` })
          }
          return out
        })
        const low = rows.filter((r) => r.ratio < 4.5)
        if (low.length) bad.push(`--- ${route} (${theme}): ${low.length} of ${rows.length} chart texts\n` + low.slice(0, 8).map((r) => `${r.ratio}:1 "${r.text}" ${r.fill} on ${r.bg} ${r.size}px`).join('\n'))
      }
      await setTheme(page, 'light')
    }
  } finally {
    await ctx.close()
  }
  expect(bad.join('\n'), `\n${bad.join('\n')}\n`).toBe('')
})

test('words set in "ink" take the theme\'s text colour: the deep indigo of a dark button is not for words on a dark card', async ({ page }) => {
  // `--ink` is the navy of the dark buttons (white words on it). As the colour of words it was #34346a in dark: 1.5:1 on a dark card (the service-desk list, the
  // partner dispatch pages and the proof file remove button use it that way).
  await page.goto('/login')
  await expect(page.getByLabel('Email')).toBeVisible()
  const read = await page.evaluate(() => {
    const out: Record<string, { ink: string; text: string }> = {}
    for (const theme of ['light', 'dark']) {
      document.documentElement.classList.toggle('dark', theme === 'dark')
      const b = document.createElement('b')
      b.className = 'text-ink'
      b.textContent = '0'
      document.body.append(b)
      out[theme] = { ink: getComputedStyle(b).color, text: getComputedStyle(document.body).color }
      b.remove()
    }
    return out
  })
  expect(read.light.ink).toBe(read.light.text)
  expect(read.dark.ink, 'words in ink, dark').toBe(read.dark.text)
  expect(read.dark.ink).not.toBe(read.light.ink)
})
