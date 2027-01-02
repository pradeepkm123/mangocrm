import fs from 'node:fs'
import path from 'node:path'
import type { Browser, BrowserContext, Page } from '@playwright/test'
import { test, expect as baseExpect, signIn } from './fixtures'

/**
 * The Human Resources landing page (/hrms) is composed properly at every width, in light and dark, whatever it shows.
 *
 * What "properly composed" is measured as, on the boxes the browser really lays out:
 *   - the page never scrolls sideways;
 *   - the cards of a section fill the section's width: every row of cards is full (no blank area beside a row, no hole
 *     between two cards) and the cards of a row are equally tall, their bottoms in line;
 *   - inside a card the number tiles leave no hole: every row of tiles runs from the left edge of the tile area to the
 *     right edge (a last odd tile stretches), each tile at least 100 px wide;
 *   - on a very wide screen the content stops at a maximum width and sits in the middle;
 *   - nothing is clipped or runs out of its card (and, on the real page, no word is cut in two);
 *   - the Latest activity rows wrap inside and never stretch wide.
 * Each check is a list of what is wrong, and every list must be empty.
 *
 * Two kinds of run: the real page as HR and as the Super Admin (its cards and tile labels are fixed in the code, so
 * its variety is limited), and the layout components on a small page of their own (e2e/harness) that is given any
 * cards the test wants: 1 to 14 cards, 1 to 8 tiles, a single card alone, an empty Latest activity, very long words.
 * The harness is compiled here, with Vite, from the same source files the app uses.
 *
 * HOME_SHOTS=<folder> also saves a full-page screenshot of every real-page run there.
 */

// Most waits here are for a page that other requests fill in (the cards come after the numbers do), on a computer that may be busy with other work:
// the server answers in milliseconds and the page can still show its grey blocks for longer than 5 s. Wait as long as openHome does.
const expect = baseExpect.configure({ timeout: 30_000 })

const WIDTHS: Array<[number, number]> = [[390, 844], [768, 1024], [1024, 768], [1280, 800], [1440, 900], [1920, 1080], [2560, 1300]]
const MAX_WIDTH = 1680
const THEMES = ['light', 'dark'] as const
type Theme = (typeof THEMES)[number]

type Measure = {
  scroll: string[]
  rowFill: string[]
  rowEqual: string[]
  tileHoles: string[]
  tileWidth: string[]
  clipped: string[]
  orphans: string[]
  width: string[]
  tap: string[]
  activity: string[]
  layout: string[]
  counts: { sections: number; cards: number; tiles: number; activityRows: number }
  /** The numbers behind the checks, for the report (HOME_STATS=<file>). */
  stats: { minRowFill: number; cardRows: number; tileRows: number; minTileWidth: number; contentWidth: number; marginLeft: number; marginRight: number; widestActivityRow: number; activity: string; sidewaysPx: number; tallestCard: number; shortestCard: number }
}

/** Runs in the page. Everything it needs is inside it. */
function measureHome(opts: { strictWords: boolean; maxWidth: number }): Measure {
  const out: Measure = { scroll: [], rowFill: [], rowEqual: [], tileHoles: [], tileWidth: [], clipped: [], orphans: [], width: [], tap: [], activity: [], layout: [], counts: { sections: 0, cards: 0, tiles: 0, activityRows: 0 }, stats: { minRowFill: 1, cardRows: 0, tileRows: 0, minTileWidth: 9999, contentWidth: 0, marginLeft: 0, marginRight: 0, widestActivityRow: 0, activity: "none", sidewaysPx: 0, tallestCard: 0, shortestCard: 9999 } }
  const near = (a: number, b: number, t = 1.5) => Math.abs(a - b) <= t
  const f = (n: number) => String(Math.round(n * 10) / 10)
  type Item = { el: Element; r: DOMRect }
  const rowsOf = (els: Element[]) => {
    const rows: Item[][] = []
    for (const el of els) {
      const r = el.getBoundingClientRect()
      const row = rows.find((x) => Math.abs(x[0].r.top - r.top) <= 2)
      if (row) row.push({ el, r })
      else rows.push([{ el, r }])
    }
    return rows.map((row) => row.sort((a, b) => a.r.left - b.r.left))
  }
  const name = (el: Element) => (el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 40)

  // Sideways scroll
  const doc = document.documentElement
  out.stats.sidewaysPx = Math.max(0, doc.scrollWidth - window.innerWidth, (document.querySelector('.app-canvas')?.scrollWidth ?? 0) - (document.querySelector('.app-canvas')?.clientWidth ?? 0))
  if (doc.scrollWidth > window.innerWidth) out.scroll.push(`page: scrollWidth ${doc.scrollWidth} > window ${window.innerWidth}`)
  const canvas = document.querySelector('.app-canvas')
  if (canvas && canvas.scrollWidth > canvas.clientWidth + 1) {
    const cr = canvas.getBoundingClientRect()
    const past = [...canvas.querySelectorAll('*')].filter((e) => e.getBoundingClientRect().right > cr.right + 1 && getComputedStyle(e).position !== 'fixed').slice(0, 6)
    out.scroll.push(`canvas: scrollWidth ${canvas.scrollWidth} > ${canvas.clientWidth}; past the edge: ${past.map((e) => e.tagName + '.' + String(e.className).slice(0, 50) + ' to ' + f(e.getBoundingClientRect().right)).join(' | ')}`)
  }
  const main = document.querySelector('main#main-content') as HTMLElement
  if (main.scrollWidth > main.clientWidth + 1) out.scroll.push(`main: scrollWidth ${main.scrollWidth} > ${main.clientWidth}`)

  // The content column: capped, and in the middle
  const root = main.querySelector('.page-in') as HTMLElement
  const mc = getComputedStyle(main)
  const mr = main.getBoundingClientRect()
  const boxL = mr.left + parseFloat(mc.paddingLeft)
  const boxR = mr.right - parseFloat(mc.paddingRight)
  const rr = root.getBoundingClientRect()
  const want = Math.min(opts.maxWidth, boxR - boxL)
  out.stats.contentWidth = Math.round(rr.width)
  out.stats.marginLeft = Math.round(rr.left - boxL)
  out.stats.marginRight = Math.round(boxR - rr.right)
  if (!near(rr.width, want, 2)) out.width.push(`content is ${f(rr.width)} px wide, should be ${f(want)} (the smaller of ${opts.maxWidth} and the room ${f(boxR - boxL)})`)
  if (!near(rr.left - boxL, boxR - rr.right, 2)) out.width.push(`content is not centred: ${f(rr.left - boxL)} px left, ${f(boxR - rr.right)} px right`)
  if (rr.width > opts.maxWidth + 0.5) out.width.push(`content is ${f(rr.width)} px wide, more than ${opts.maxWidth}`)

  // Sections, cards, tiles
  const sections = [...document.querySelectorAll('section[aria-labelledby^="hrms-"]')]
  out.counts.sections = sections.length
  for (const s of sections) {
    const heading = s.querySelector('h2')
    const sname = heading?.textContent || '?'
    if (!heading || heading.id !== s.getAttribute('aria-labelledby')) out.layout.push(`${sname}: the section is not labelled by its heading`)
    const grid = s.lastElementChild as HTMLElement
    const cards = [...grid.children] as HTMLElement[]
    out.counts.cards += cards.length
    const gb = grid.getBoundingClientRect()
    const gap = parseFloat(getComputedStyle(grid).columnGap) || 0
    if (!near(gb.width, s.getBoundingClientRect().width, 1.5)) out.rowFill.push(`${sname}: the cards' area is ${f(gb.width)} px in a section ${f(s.getBoundingClientRect().width)} px wide`)
    for (const row of rowsOf(cards)) {
      const left = row[0].r.left
      const right = row[row.length - 1].r.right
      out.stats.cardRows++
      out.stats.minRowFill = Math.min(out.stats.minRowFill, Math.round(((right - left) / gb.width) * 1000) / 1000)
      const label = `${sname} / row of ${row.map((i) => name(i.el)).join(' + ')}`
      if ((right - left) / gb.width < 0.9) out.rowFill.push(`${label}: fills only ${Math.round(((right - left) / gb.width) * 100)}% of the width`)
      if (!near(left, gb.left) || !near(right, gb.right)) out.rowFill.push(`${label}: runs ${f(left)} to ${f(right)}, the section ${f(gb.left)} to ${f(gb.right)}`)
      for (let i = 1; i < row.length; i++) if (!near(row[i].r.left - row[i - 1].r.right, gap)) out.rowFill.push(`${label}: a gap of ${f(row[i].r.left - row[i - 1].r.right)} px between two cards, expected ${f(gap)}`)
      const hs = row.map((i) => i.r.height)
      if (Math.max(...hs) - Math.min(...hs) > 1) out.rowEqual.push(`${label}: heights ${hs.map(f).join(', ')}`)
      const bs = row.map((i) => i.r.bottom)
      if (Math.max(...bs) - Math.min(...bs) > 1) out.rowEqual.push(`${label}: bottoms ${bs.map(f).join(', ')}`)
    }
    for (const card of cards) {
      const cb = card.getBoundingClientRect()
      const cname = name(card)
      out.stats.tallestCard = Math.max(out.stats.tallestCard, Math.round(cb.height))
      out.stats.shortestCard = Math.min(out.stats.shortestCard, Math.round(cb.height))
      if (cb.height < 36 || cb.width < 36) out.tap.push(`${cname}: the card link is ${f(cb.width)} x ${f(cb.height)} px`)
      // A card with no numbers (a page with nothing to count) has no tile area.
      const dl = card.querySelector('dl') as HTMLElement | null
      const db = (dl ?? card).getBoundingClientRect()
      const tiles = dl ? ([...dl.children] as HTMLElement[]) : []
      out.counts.tiles += tiles.length
      const tgap = dl ? parseFloat(getComputedStyle(dl).columnGap) || 0 : 0
      for (const row of rowsOf(tiles)) {
        out.stats.tileRows++
        for (const i of row) out.stats.minTileWidth = Math.min(out.stats.minTileWidth, Math.round(i.r.width))
        const left = row[0].r.left
        const right = row[row.length - 1].r.right
        const label = `${cname} / tiles ${row.map((i) => name(i.el).replace(/\s+/g, ' ').slice(0, 14)).join(' + ')}`
        if (!near(left, db.left) || !near(right, db.right)) out.tileHoles.push(`${label}: runs ${f(left)} to ${f(right)}, the tile area ${f(db.left)} to ${f(db.right)}`)
        for (let i = 1; i < row.length; i++) if (!near(row[i].r.left - row[i - 1].r.right, tgap)) out.tileHoles.push(`${label}: a gap of ${f(row[i].r.left - row[i - 1].r.right)} px, expected ${f(tgap)}`)
        const hs = row.map((i) => i.r.height)
        if (Math.max(...hs) - Math.min(...hs) > 1) out.tileHoles.push(`${label}: tile heights ${hs.map(f).join(', ')}`)
        for (const i of row) if (i.r.width < 100) out.tileWidth.push(`${label}: a tile is ${f(i.r.width)} px wide`)
      }
      // Nothing clipped, nothing out of the card, no word cut in two
      const texts = [...card.querySelectorAll('b, b + span, dt, dd > span')] as HTMLElement[]
      for (const el of texts) {
        const r = el.getBoundingClientRect()
        if (r.right > cb.right + 0.5 || r.left < cb.left - 0.5) out.clipped.push(`${cname}: "${name(el)}" sticks out of the card (${f(r.left)} to ${f(r.right)} in ${f(cb.left)} to ${f(cb.right)})`)
        if (getComputedStyle(el).display === 'inline') continue
        if (el.scrollWidth > el.clientWidth + 1) out.clipped.push(`${cname}: "${name(el)}" is clipped (${el.scrollWidth} > ${el.clientWidth})`)
        // A label or title that wraps must not leave one short word alone on its last line ("Waiting for the Super / Admin").
        if (opts.strictWords && el.matches('b, dt')) {
          const range = document.createRange()
          range.selectNodeContents(el)
          const lines = new Map<number, number>()
          for (const q of range.getClientRects()) lines.set(Math.round(q.top), (lines.get(Math.round(q.top)) ?? 0) + q.width)
          const widths = [...lines.entries()].sort((a, b) => a[0] - b[0]).map((e) => e[1])
          if (widths.length > 1 && widths[widths.length - 1] < Math.max(...widths) * 0.3) out.orphans.push(`${cname}: "${name(el)}" leaves a short last line (${widths.map((n) => Math.round(n)).join(' / ')} px)`)
        }
        if (opts.strictWords && !el.matches('dd > span')) {
          const was = [el.style.overflowWrap, el.style.wordBreak]
          el.style.overflowWrap = 'normal'
          el.style.wordBreak = 'normal'
          if (el.scrollWidth > el.clientWidth + 1) out.clipped.push(`${cname}: a word of "${name(el)}" had to be cut in two (needs ${el.scrollWidth}, has ${el.clientWidth})`)
          el.style.overflowWrap = was[0]
          el.style.wordBreak = was[1]
        }
      }
    }
  }

  // Latest activity: rows wrap inside and keep a readable measure
  const ul = document.querySelector('ul[aria-label="Latest HR actions"]') as HTMLElement | null
  const panel = [...document.querySelectorAll('section')].find((s) => s.querySelector(':scope > div > h3')?.textContent === 'Latest activity')
  if (!panel) out.activity.push('the Latest activity panel is missing')
  if (ul) {
    const ub = ul.getBoundingClientRect()
    for (const li of [...ul.children] as HTMLElement[]) {
      out.counts.activityRows++
      const r = li.getBoundingClientRect()
      out.stats.widestActivityRow = Math.max(out.stats.widestActivityRow, Math.round(r.width))
      if (r.right > ub.right + 1 || r.left < ub.left - 1) out.activity.push(`a row sticks out of the list (${f(r.left)} to ${f(r.right)} in ${f(ub.left)} to ${f(ub.right)})`)
      if (r.width > 720) out.activity.push(`a row is ${f(r.width)} px wide: the date and the words would be far apart`)
      for (const el of [li, ...li.querySelectorAll('p, span')] as HTMLElement[]) {
        if (getComputedStyle(el).display === 'inline') continue
        if (el.scrollWidth > el.clientWidth + 1) out.activity.push(`"${(el.textContent || '').slice(0, 30)}" is clipped in a row (${el.scrollWidth} > ${el.clientWidth})`)
      }
    }
  }
  const see = [...document.querySelectorAll('a')].find((a) => a.textContent === 'See the whole history')
  if (see && see.getBoundingClientRect().height < 36) out.tap.push(`"See the whole history" is ${f(see.getBoundingClientRect().height)} px tall`)

  // Where the Latest activity sits: beside the sections when there is room (the content is 88rem = 1408 px or more), below them when not
  if (panel && sections.length) {
    const pb = panel.getBoundingClientRect()
    const first = sections[0].getBoundingClientRect()
    const last = sections[sections.length - 1].getBoundingClientRect()
    out.stats.activity = pb.left >= last.right - 1 ? 'beside the sections' : pb.top >= last.bottom - 1 ? 'below the sections' : 'overlapping'
    if (rr.width >= 1408) {
      if (!(pb.left >= last.right - 1)) out.layout.push(`wide: the Latest activity is not beside the sections (its left ${f(pb.left)}, the sections end at ${f(last.right)})`)
      if (pb.top > first.top + 60) out.layout.push(`wide: the Latest activity starts at ${f(pb.top)}, far below the first section at ${f(first.top)}`)
    } else if (!(pb.top >= last.bottom - 1)) {
      out.layout.push(`narrow: the Latest activity is not below the sections (its top ${f(pb.top)}, the sections end at ${f(last.bottom)})`)
    }
  }
  return out
}

const CHECKS: Array<keyof Omit<Measure, 'counts' | 'stats'>> = ['scroll', 'rowFill', 'rowEqual', 'tileHoles', 'tileWidth', 'clipped', 'orphans', 'width', 'tap', 'activity', 'layout']

function expectComposed(m: Measure, where: string) {
  for (const k of CHECKS) expect(m[k], `${where}: ${k}\n${m[k].join('\n')}`).toEqual([])
}

const setTheme = (page: Page, theme: Theme) => page.evaluate((t) => document.documentElement.classList.toggle('dark', t === 'dark'), theme)
const settle = async (page: Page, ms = 400) => {
  await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))))
  await page.waitForTimeout(ms)
}

/** Saves a full-page picture. The app scrolls inside its own frame on a computer, so the window is made as tall as the page for a moment. */
async function shoot(page: Page, file: string) {
  const dir = process.env.HOME_SHOTS
  if (!dir) return
  fs.mkdirSync(dir, { recursive: true })
  const vp = page.viewportSize()!
  const need = await page.evaluate(() => { const c = document.querySelector('.app-canvas'); return c && c.scrollHeight > c.clientHeight ? c.scrollHeight : 0 })
  if (need) { await page.setViewportSize({ width: vp.width, height: need }); await settle(page, 300) }
  await page.screenshot({ path: path.join(dir, file), fullPage: true })
  if (need) { await page.setViewportSize(vp); await settle(page, 300) }
}

// ---------------------------------------------------------------- the real page

type Who = { ctx: BrowserContext; page: Page; problems: string[] }
const people: Record<string, Who> = {}

async function openPerson(browser: Browser, email: string): Promise<Who> {
  const ctx = await browser.newContext()
  const page = await ctx.newPage()
  const problems: string[] = []
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`console: ${m.text()}`) })
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
  page.on('response', (r) => { if (r.url().includes('/api/') && r.status() >= 500) problems.push(`http ${r.status()} ${r.url()}`) })
  // On the first of the month the Super Admin is asked to download the month-end backup; "Remind me later" is remembered for the tab, so say it up front.
  await page.addInitScript(() => { try { sessionStorage.setItem('backup:later', '1') } catch { /* private mode */ } })
  await signIn(page, email)
  return { ctx, page, problems }
}

const NAMED_CARDS = ['Company News & Announcements', 'Company Events', 'Employee Documents', 'Exit Management', 'Full & Final Settlement', 'Asset Management', 'Audit History']
/** Every card of the page: one for each page in the HR menu, under the same headings (cards with no number to give have no tiles). */
const ALL_CARDS = [
  'Company News & Announcements', 'Company Events', 'Feedback & Complaints', 'Complaints & Grievances',
  'Employee Directory', 'Employee Documents', 'Document Templates', 'Payslip Files',
  'Exit Management', 'Notice Period Tracking', 'Exit Clearance', 'Exit Interviews', 'Full & Final Settlement', 'Relieving & Experience Letters',
  'Asset Management', 'Asset Inventory', 'Asset Assignment', 'Asset Returns', 'Repair & Maintenance', 'Asset Audit',
  'HR Reports', 'Policies', 'Roles & Permissions', 'Audit History',
]

async function openHome(page: Page, w: number, h: number) {
  await page.setViewportSize({ width: w, height: h })
  await page.goto('/hrms')
  await expect(page.getByRole('heading', { name: 'Human Resources', level: 1 })).toBeVisible({ timeout: 30_000 })
  // The cards that come from other requests (exits, settlements, assets) arrive one by one: wait for all of them
  // (the computer may be busy with other work, so be patient, and say what the page showed if they never come).
  try {
    for (const n of NAMED_CARDS) await expect(page.getByRole('link', { name: `${n}: open` })).toBeVisible({ timeout: 30_000 })
  } catch (e) {
    const shown = await page.locator('main').innerText().catch(() => '(unreadable)')
    throw new Error(`the cards did not appear at ${w}px; the page showed: ${shown.replace(/\s+/g, ' ').slice(0, 400)}\n${String(e).slice(0, 300)}`)
  }
  await settle(page, 700)
}

test.describe('the Human Resources landing page, real page', () => {
  // openHome is patient (up to 30 s for the page and for its cards), but a test has 30 s in all, so on a busy computer the first page opened failed
  // at the test's limit with the grey blocks still showing while the server had answered in milliseconds. Give a test the time its own wait promises.
  test.describe.configure({ timeout: 120_000 })
  test.beforeAll(async ({ browser }) => {
    test.setTimeout(120_000) // a hook has its own 30 s, and two sign-ins on a busy computer take longer
    people.admin = await openPerson(browser, 'admin@demo.local')
    people.hr = await openPerson(browser, 'hr@demo.local')
  })
  test.afterAll(async () => {
    await Promise.all(Object.values(people).map((p) => p.ctx.close()))
  })

  for (const who of ['admin', 'hr']) {
    for (const [w, h] of WIDTHS) {
      test(`${who}@ at ${w}px: every card row and tile row is full, equally tall, nothing clipped, no sideways scroll, in light and dark`, async () => {
        const { page, problems } = people[who]
        problems.length = 0
        await openHome(page, w, h)
        for (const theme of THEMES) {
          await setTheme(page, theme)
          await settle(page, 200)
          const m = await page.evaluate(measureHome, { strictWords: true, maxWidth: MAX_WIDTH })
          expect(m.counts.cards, 'the cards that are there').toBeGreaterThanOrEqual(NAMED_CARDS.length)
          expect(m.counts.activityRows, 'the latest activity rows').toBeGreaterThan(0)
          if (process.env.HOME_STATS) fs.appendFileSync(process.env.HOME_STATS, JSON.stringify({ who, w, theme, counts: m.counts, stats: m.stats, failing: CHECKS.filter((k) => m[k].length).map((k) => k + ' (' + m[k].length + ')') }) + '\n')
          expectComposed(m, `${who}@ ${w}px ${theme}`)
          await shoot(page, `${who}-${w}-${theme}.png`)
        }
        expect(problems, problems.join('\n')).toEqual([])
      })
    }
  }

  test('at 2560px the content stops at the maximum width and sits in the middle, and the rows of every section stay inside it', async () => {
    const { page } = people.hr
    await openHome(page, 2560, 1300)
    const m = await page.evaluate(() => {
      const main = document.querySelector('main#main-content') as HTMLElement
      const root = main.querySelector('.page-in') as HTMLElement
      const r = root.getBoundingClientRect()
      const mr = main.getBoundingClientRect()
      const cards = [...document.querySelectorAll('a[aria-label$=": open"]')].map((a) => a.getBoundingClientRect())
      return { rootW: r.width, left: r.left - mr.left, right: mr.right - r.right, mainW: mr.width, farthest: Math.max(...cards.map((c) => c.right)) - Math.min(...cards.map((c) => c.left)) }
    })
    expect(m.mainW, 'the window really is wide').toBeGreaterThan(2300)
    expect(m.rootW).toBeLessThanOrEqual(MAX_WIDTH + 0.5)
    expect(m.rootW).toBeGreaterThan(MAX_WIDTH - 2)
    expect(Math.abs(m.left - m.right), `space left ${m.left}, right ${m.right}`).toBeLessThanOrEqual(2)
    expect(m.farthest, 'the cards stay inside the column').toBeLessThanOrEqual(MAX_WIDTH)
  })

  test('on a phone (390px) every card is one big tap target, the tiles are readable and the activity rows wrap inside', async () => {
    const { page } = people.hr
    await openHome(page, 390, 844)
    await setTheme(page, 'dark')
    await settle(page, 200)
    const m = await page.evaluate(measureHome, { strictWords: true, maxWidth: MAX_WIDTH })
    expectComposed(m, 'phone')
    const sizes = await page.evaluate(() => ({
      cards: [...document.querySelectorAll('a[aria-label$=": open"]')].map((a) => { const r = a.getBoundingClientRect(); return { w: r.width, h: r.height } }),
      labels: [...document.querySelectorAll('dl dt')].map((e) => parseFloat(getComputedStyle(e).fontSize)),
      values: [...document.querySelectorAll('dl dd')].map((e) => parseFloat(getComputedStyle(e).fontSize)),
      titles: [...document.querySelectorAll('a[aria-label$=": open"] b')].map((e) => parseFloat(getComputedStyle(e).fontSize)),
      tilesPerRow: [...document.querySelectorAll('a[aria-label$=": open"] dl')].map((dl) => { const tops = [...dl.children].map((c) => Math.round(c.getBoundingClientRect().top)); return tops.filter((t) => t === tops[0]).length }),
    }))
    for (const c of sizes.cards) { expect(c.h).toBeGreaterThanOrEqual(36); expect(c.w).toBeGreaterThan(300) }
    expect(Math.min(...sizes.labels), 'the smallest tile label').toBeGreaterThanOrEqual(11)
    expect(Math.min(...sizes.values), 'the smallest tile number').toBeGreaterThanOrEqual(18)
    expect(Math.min(...sizes.titles), 'the smallest card title').toBeGreaterThanOrEqual(15)
    for (const n of sizes.tilesPerRow) expect(n, 'tiles in a row on a phone').toBeLessThanOrEqual(2)
  })

  test('a card link shows a visible focus ring when reached with the keyboard, in light and dark', async () => {
    const { page } = people.hr
    await openHome(page, 1440, 900)
    const card = page.getByRole('link', { name: 'Company Events: open' })
    for (const theme of THEMES) {
      await setTheme(page, theme)
      await card.focus()
      await page.keyboard.press('Shift+Tab')
      await page.keyboard.press('Tab')
      await expect(card).toBeFocused()
      const ring = await card.evaluate((el) => { const s = getComputedStyle(el); return { style: s.outlineStyle, width: parseFloat(s.outlineWidth), color: s.outlineColor } })
      expect(ring.style, theme).not.toBe('none')
      expect(ring.width, theme).toBeGreaterThanOrEqual(2)
      expect(ring.color, theme).not.toMatch(/rgba\(0, 0, 0, 0\)|transparent/)
      await page.keyboard.press('Tab')
    }
  })

  test('every page in the HR menu has a card that goes to it, in the same section, and no card is a dead end', async () => {
    const { page } = people.hr
    await openHome(page, 1440, 900)
    const cards = await page.evaluate(() => [...document.querySelectorAll('a[aria-label$=": open"]')].map((a) => ({
      label: a.getAttribute('aria-label')!.replace(/: open$/, ''),
      path: new URL(a.getAttribute('href')!, location.origin).pathname,
      section: a.closest('section')?.getAttribute('aria-labelledby') || '',
    })))
    expect(cards.map((c) => c.label), 'the cards, in page order').toEqual(ALL_CARDS)
    expect(new Set(cards.map((c) => c.path)).size, 'no two cards go to the same page').toBe(cards.length)
    // The menu of the same person: the pages filed under Human Resources, each under its heading.
    const menuLinks = await page.evaluate(() => {
      const out: Array<{ path: string; heading: string }> = []
      for (const a of document.querySelectorAll('nav[aria-label="Main"] a[href^="/hrms"]')) {
        const path = new URL(a.getAttribute('href')!, location.origin).pathname
        if (path === '/hrms') continue
        let heading = ''
        for (let el: Element | null = a; el && !heading; el = el.parentElement) {
          let prev = el.previousElementSibling
          while (prev && !heading) {
            if (/^(Employee Engagement|Employee Management|Exit Management|Asset Management|Administration)$/.test((prev.textContent || '').trim())) heading = (prev.textContent || '').trim()
            prev = prev.previousElementSibling
          }
        }
        out.push({ path, heading })
      }
      return out
    })
    expect(menuLinks.length, 'pages read from the menu').toBeGreaterThanOrEqual(ALL_CARDS.length - 1)
    for (const l of menuLinks) {
      const card = cards.find((c) => c.path === l.path)
      expect(card, `the menu page ${l.path} has a card`).toBeTruthy()
      if (l.heading) expect(card!.section, `the card of ${l.path} is under the menu's heading ${l.heading}`).toBe(`hrms-${l.heading.replace(/\W+/g, '-')}`)
    }
    // The numbers are the server's: the pages that have a count show it, the others show no tile at all.
    const dl = async (name: string) => page.getByRole('link', { name: `${name}: open`, exact: true }).locator('dd').count()
    expect(await dl('Employee Directory')).toBe(1)
    for (const n of ['HR Reports', 'Roles & Permissions', 'Document Templates', 'Payslip Files', 'Exit Clearance', 'Exit Interviews', 'Relieving & Experience Letters', 'Feedback & Complaints']) expect(await dl(n), `${n} has nothing to count`).toBe(0)
    await expect(page.getByRole('link', { name: 'Asset Returns: open', exact: true })).toContainText('Returns waiting for approval')
    await expect(page.getByRole('link', { name: 'Notice Period Tracking: open', exact: true })).toContainText('Serving notice')
    await expect(page.getByRole('link', { name: 'HR Reports: open', exact: true })).toHaveAttribute('href', '/hrms/reports')
    await expect(page.getByRole('link', { name: 'Roles & Permissions: open', exact: true })).toHaveAttribute('href', '/hrms/access')
  })

  test('every card still goes where it went, and a number that needs a look carries a warning sign and a name, not only a colour', async () => {
    const { page } = people.hr
    await openHome(page, 1440, 900)
    const links = await page.evaluate(() => [...document.querySelectorAll('a[aria-label$=": open"]')].map((a) => ({ label: a.getAttribute('aria-label'), href: a.getAttribute('href') })))
    const byName = Object.fromEntries(links.map((l) => [l.label, l.href]))
    expect(byName['Company Events: open']).toBe('/hrms/events')
    expect(byName['Exit Management: open']).toBe('/hrms/exits')
    expect(byName['Full & Final Settlement: open']).toBe('/hrms/settlements')
    expect(byName['Audit History: open']).toBe('/hrms/audit')
    const warns = await page.evaluate(() => [...document.querySelectorAll('dl dd')].filter((dd) => dd.querySelector('svg[role="img"]')).map((dd) => ({ name: dd.querySelector('svg')!.getAttribute('aria-label'), tone: getComputedStyle(dd).color, label: dd.previousElementSibling?.textContent })))
    expect(warns.length, 'tiles that need a look, in the demo data').toBeGreaterThan(0)
    for (const wn of warns) expect(wn.name).toBe('Needs a look')
    // The words the other specs read from the cards are all still there.
    await expect(page.getByRole('link', { name: 'Company News & Announcements: open' })).toContainText('Waiting for acknowledgement')
    await expect(page.getByRole('link', { name: 'Company News & Announcements: open' })).toContainText('Drafts')
    await expect(page.getByRole('link', { name: 'Company Events: open' })).toContainText('Coming up')
    await expect(page.getByRole('link', { name: 'Complaints & Grievances: open' })).toContainText('Not assigned')
    await expect(page.getByRole('link', { name: 'Complaints & Grievances: open' })).toContainText('Reopening asked for')
    await expect(page.getByRole('link', { name: 'Asset Management: open' })).toContainText('With employees')
    await expect(page.getByRole('link', { name: 'Asset Management: open' })).toContainText('Warranty ending soon')
    await expect(page.getByRole('link', { name: 'Audit History: open' })).toContainText('Latest action')
    // The tile's words and number are still where the other tests look for them: the label first, its number next to it.
    const tile = page.getByRole('link', { name: 'Exit Management: open' })
    await expect(tile.getByText('Open resignations', { exact: true }).locator('xpath=following-sibling::dd')).toHaveText(/^\d+$/)
  })

  test('with a thin overview (no numbers to show, no Latest activity) and long words from the server, the real page still holds', async () => {
    test.setTimeout(150_000)
    const { page, problems } = people.hr
    problems.length = 0
    const long = 'Z'.repeat(80)
    let mode: 'thin' | 'long' = 'thin'
    await page.route('**/api/v1/hrms/overview', async (route) => {
      const res = await route.fetch()
      const json = await res.json()
      if (mode === 'thin') {
        delete json.data.documents
        delete json.data.policies
        json.data.recent = []
      } else {
        json.data.announcements.published = long
        json.data.events.upcoming = '9'.repeat(60)
        json.data.recent = [{ id: 'x1', action: 'hrms.post.publish', summary: 'Q'.repeat(200), userName: 'N'.repeat(80), createdAt: new Date().toISOString() }, ...json.data.recent]
      }
      await route.fulfill({ response: res, json })
    })
    await page.route('**/api/v1/hrms/exits*', (route) => route.abort())
    await page.route('**/api/v1/hrms/settlements*', (route) => route.abort())
    await page.route('**/api/v1/hrms/assets/dashboard', (route) => route.abort())
    try {
      for (const [w, h] of WIDTHS) {
        await page.setViewportSize({ width: w, height: h })
        await page.goto('/hrms')
        await expect(page.getByRole('heading', { name: 'Human Resources', level: 1 })).toBeVisible({ timeout: 30_000 })
        await expect(page.getByRole('link', { name: 'Audit History: open' })).toBeVisible()
        await settle(page, 600)
        // The pages whose numbers were not returned are still cards (a way in), with no tiles: nothing is made up to fill them.
        for (const n of ['Exit Management', 'Notice Period Tracking', 'Full & Final Settlement', 'Asset Management', 'Asset Inventory', 'Employee Documents', 'Policies']) {
          const c = page.getByRole('link', { name: `${n}: open`, exact: true })
          await expect(c, `${n} has no numbers left`).toBeVisible()
          await expect(c.locator('dd'), `${n} has no tiles`).toHaveCount(0)
        }
        await expect(page.getByRole('link', { name: 'Employee Directory: open' }).locator('dd')).toHaveCount(1)
        for (const theme of THEMES) {
          await setTheme(page, theme)
          await settle(page, 150)
          const m = await page.evaluate(measureHome, { strictWords: true, maxWidth: MAX_WIDTH })
          expectComposed(m, `thin overview ${w}px ${theme}`)
          expect(m.counts.activityRows).toBe(0)
          await expect(page.getByText('Nothing has been done yet')).toBeVisible()
          const admin = page.locator('section[aria-labelledby="hrms-Administration"]')
          await expect(admin.getByRole('link')).toHaveCount(4)
        }
      }
      // Long words from the server
      mode = 'long'
      await page.unroute('**/api/v1/hrms/exits*')
      await page.unroute('**/api/v1/hrms/settlements*')
      await page.unroute('**/api/v1/hrms/assets/dashboard')
      for (const [w, h] of [[390, 844], [1024, 768], [1920, 1080]] as const) {
        await page.setViewportSize({ width: w, height: h })
        await page.goto('/hrms')
        await expect(page.getByRole('heading', { name: 'Human Resources', level: 1 })).toBeVisible({ timeout: 30_000 })
        for (const n of NAMED_CARDS) await expect(page.getByRole('link', { name: `${n}: open` })).toBeVisible()
        await settle(page, 600)
        for (const theme of THEMES) {
          await setTheme(page, theme)
          await settle(page, 150)
          const m = await page.evaluate(measureHome, { strictWords: false, maxWidth: MAX_WIDTH })
          expectComposed(m, `long words ${w}px ${theme}`)
        }
      }
    } finally {
      await page.unroute('**/api/v1/hrms/overview')
    }
    expect(problems.filter((p) => !/Failed to load resource|ERR_FAILED|net::/.test(p)), problems.join('\n')).toEqual([])
  })

  test('a raised browser text size does not move the layout decisions (they are in pixels): activity beside the sections when wide, rows never long', async () => {
    test.setTimeout(150_000)
    const { page } = people.hr
    for (const size of [20, 24]) {
      for (const [w, h] of [[1024, 768], [1440, 900], [1920, 1080]] as const) {
        await openHome(page, w, h)
        await page.addStyleTag({ content: `html{font-size:${size}px !important}` })
        await settle(page, 500)
        for (const theme of THEMES) {
          await setTheme(page, theme)
          await settle(page, 150)
          expectComposed(await page.evaluate(measureHome, { strictWords: true, maxWidth: MAX_WIDTH }), `text size ${size}px, ${w}px, ${theme}`)
        }
      }
    }
  })

  test('while the page loads it shows grey blocks in the shape of the page, and the cards arrive together, not one by one', async () => {
    test.setTimeout(120_000)
    const { page } = people.hr
    const slow = (pattern: string, ms: number) => page.route(pattern, async (route) => { await new Promise((r) => setTimeout(r, ms)); await route.continue() })
    // The overview comes first; the exits, the settlements and the assets come later, one after the other.
    await slow('**/api/v1/hrms/overview', 200)
    await slow('**/api/v1/hrms/exits*', 1700)
    await slow('**/api/v1/hrms/settlements*', 2300)
    await slow('**/api/v1/hrms/assets/dashboard', 2900)
    const cards = page.locator('a[aria-label$=": open"]')
    try {
      for (const [w, h] of [[1440, 900], [390, 844]] as const) {
        await page.setViewportSize({ width: w, height: h })
        await page.goto('/hrms')
        await expect(page.getByRole('heading', { name: 'Human Resources', level: 1 })).toBeVisible({ timeout: 30_000 })
        await page.evaluate(() => {
          const win = window as unknown as { __shifts: number[] }
          win.__shifts = []
          new PerformanceObserver((l) => { for (const e of l.getEntries() as unknown as Array<{ value: number; hadRecentInput: boolean }>) if (!e.hadRecentInput) win.__shifts.push(e.value) }).observe({ type: 'layout-shift', buffered: true })
        })
        // The overview is in (after 200 ms), the others are not: still grey blocks, no card yet.
        await page.waitForTimeout(1200)
        await expect(page.locator('[aria-busy="true"]')).toBeVisible()
        expect(await cards.count(), `cards shown before the last request answered, at ${w}px`).toBe(0)
        const sk = await page.evaluate(() => ({ height: document.querySelector('.page-in')!.getBoundingClientRect().height, sections: document.querySelectorAll('.page-in [aria-busy="true"] .h-px').length }))
        expect(sk.sections, 'the grey blocks show the five sections').toBe(5)
        await expect(cards).toHaveCount(ALL_CARDS.length, { timeout: 15_000 })
        await settle(page, 600)
        const done = await page.evaluate(() => ({ height: document.querySelector('.page-in')!.getBoundingClientRect().height, shifts: (window as unknown as { __shifts: number[] }).__shifts }))
        expect(sk.height / done.height, `the grey blocks are ${Math.round(sk.height)} px tall, the page ${Math.round(done.height)} px (${w}px)`).toBeGreaterThan(0.6)
        expect(sk.height / done.height, `the grey blocks are ${Math.round(sk.height)} px tall, the page ${Math.round(done.height)} px (${w}px)`).toBeLessThan(1.4)
        const total = done.shifts.reduce((a, b) => a + b, 0)
        expect(total, `layout shift while loading at ${w}px: ${done.shifts.map((x) => x.toFixed(3)).join(', ')}`).toBeLessThan(0.1)
      }
    } finally {
      for (const p of ['**/api/v1/hrms/overview', '**/api/v1/hrms/exits*', '**/api/v1/hrms/settlements*', '**/api/v1/hrms/assets/dashboard']) await page.unroute(p)
    }
  })
})

// ---------------------------------------------------------------- the layout components with any cards

type Tile = { label: string; value: string | number; tone?: 'warn' | 'ok' }
type Card = { section: string; title: string; text: string; tiles: Tile[] }
type Recent = { id: string; action: string; summary: string; userName: string | null; createdAt: string }

const SECTIONS = ['Employee Engagement', 'Employee Management', 'Exit Management', 'Asset Management', 'Administration']
const LABELS = ['Live', 'Pinned', 'Waiting for acknowledgement', 'Scheduled', 'Drafts', 'Past the last working day', 'Employees with a paper missing', 'Returns waiting for approval']
const TEXT = 'The papers every employee must have, the ones that are still missing, and the letters and certificates issued to people.'
const tiles = (n: number, long = false): Tile[] =>
  Array.from({ length: n }, (_, i) => ({
    label: long && i === 1 ? 'Q'.repeat(80) : LABELS[i % LABELS.length],
    value: long && i === 0 ? 'V'.repeat(40) : i * 7 + 1,
    tone: i % 3 === 2 ? 'warn' : i % 3 === 1 ? 'ok' : undefined,
  }))
const card = (section: number, n: number, i = 0, long = false): Card => ({
  section: SECTIONS[section],
  title: long ? 'T'.repeat(90) : `Area ${section + 1}.${i + 1}`,
  text: long ? 'D'.repeat(200) : TEXT.slice(0, 60 + ((i * 37) % 60)),
  tiles: tiles(n, long),
})
const recent = (n: number, long = false): Recent[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `r${i}`,
    action: ['hrms.settlement.create', 'hrms.exit.record', 'hrms.post.publish'][i % 3],
    summary: long ? 'S'.repeat(200) : 'Recorded the resignation of Prakash Mani, last working day proposed 2027-01-25 (EXT-2027-0003)',
    userName: long ? 'N'.repeat(80) : i % 4 ? 'Harini Gopal' : null,
    createdAt: '2027-01-01T06:45:00Z',
  }))

/** The cards of the real page that carry numbers, as the demo company shows them (the others have none: see REAL_BARE). */
const REAL: Card[] = [
  { section: SECTIONS[0], title: 'Company News & Announcements', text: 'Write news and notices for everyone, a branch or chosen people. See who has read them and who still has to acknowledge.', tiles: [{ label: 'Live', value: 4 }, { label: 'Pinned', value: 1 }, { label: 'Waiting for acknowledgement', value: 2, tone: 'warn' }, { label: 'Scheduled', value: 1 }, { label: 'Drafts', value: 1 }] },
  { section: SECTIONS[0], title: 'Company Events', text: 'Set up lunches, training days and get-togethers. Invite people, see who is coming, mark who came and add photographs.', tiles: tiles(5) },
  { section: SECTIONS[0], title: 'Complaints & Grievances', text: 'Feedback and complaints from employees: who is handling each, what waits for an answer, and what the employee has asked to reopen.', tiles: tiles(4) },
  { section: SECTIONS[1], title: 'Employee Documents', text: TEXT, tiles: tiles(3) },
  { section: SECTIONS[2], title: 'Exit Management', text: 'Resignations from the first record to the last day: review and approval, notice, handover, clearance, the exit interview and the letters.', tiles: tiles(5) },
  { section: SECTIONS[2], title: 'Full & Final Settlement', text: 'What each leaver is owed and owes: the lines and their sources, three confirmations, HR and Super Admin approval, the payment record and the statement.', tiles: tiles(5) },
  { section: SECTIONS[3], title: 'Asset Management', text: "The company's laptops, phones and tools: who holds each one, what is being repaired, what is due back and which warranties are ending.", tiles: tiles(6) },
  { section: SECTIONS[4], title: 'Policies', text: "The company's HR policies and every version of each.", tiles: tiles(2) },
  { section: SECTIONS[4], title: 'Audit History', text: 'Every action taken in the HR area: who did it, when, and what changed.', tiles: [{ label: 'Latest action', value: '1 Jan, 12:15 pm' }] },
]

/** A page with nothing the server counts for it: a card of its words alone. */
const bare = (section: number, title: string, text: string): Card => ({ section: SECTIONS[section], title, text, tiles: [] })
const one = (section: number, title: string, text: string, ...t: Tile[]): Card => ({ section: SECTIONS[section], title, text, tiles: t })
/** Every card of the real page (one for each page in the HR menu), in the order of the page: some with numbers, most of the later ones without. */
const REAL_ALL: Card[] = [
  REAL[0], REAL[1],
  bare(0, 'Feedback & Complaints', 'Send feedback or a confidential complaint yourself, as any employee can, and follow the tickets you sent. Everyone else\'s are in Complaints & Grievances.'),
  REAL[2],
  one(1, 'Employee Directory', 'Find anyone in the company and open their page: the details HR owns, their documents, what they hold and their leaving process.', { label: 'Active employees', value: 23 }),
  REAL[3],
  bare(1, 'Document Templates', 'The wording of the letters HR makes: offer, appointment, agreement, salary revision, relieving and experience. Only an approved template makes a letter.'),
  bare(1, 'Payslip Files', "One PDF payslip per employee, made from a finalised payroll month and filed in each person's vault."),
  REAL[4],
  one(2, 'Notice Period Tracking', 'Who is serving notice, whose last working day is today, and whose has passed.', { label: 'Serving notice', value: 2 }, { label: 'Past the last working day', value: 0, tone: 'ok' }),
  bare(2, 'Exit Clearance', 'The things that must be cleared before an exit can be completed: the work, the customers, the assets, the accounts and the interview.'),
  bare(2, 'Exit Interviews', 'Schedule the interview and record what was said and the answer on hiring them again. The employee is told nothing.'),
  REAL[5],
  bare(2, 'Relieving & Experience Letters', 'Make the relieving letter and the experience certificate once the resignation is approved and the clearance is complete.'),
  REAL[6],
  one(3, 'Asset Inventory', 'Every asset the company owns, what state it is in and who holds it.', { label: 'Assets', value: 17 }, { label: 'Available', value: 7 }, { label: 'Missing', value: 1, tone: 'warn' }),
  one(3, 'Asset Assignment', "Give an asset to an employee, print its handover form, and record the employee's signed acknowledgment.", { label: 'With employees', value: 7 }, { label: 'Handovers not acknowledged', value: 0, tone: 'ok' }),
  one(3, 'Asset Returns', 'Take an asset back, inspect it against the condition it was handed over in, and have a second person approve the return.', { label: 'Returns waiting for approval', value: 1, tone: 'warn' }, { label: 'Overdue for return', value: 0, tone: 'ok' }),
  one(3, 'Repair & Maintenance', 'Repair requests for company assets: the service provider, warranty service, temporary replacements and what each repair cost.', { label: 'Open repairs', value: 2 }),
  one(3, 'Asset Audit', 'Check that the assets are where the register says they are, and compare what an employee holds with what they have.', { label: 'Open audits', value: 0 }),
  bare(4, 'HR Reports', 'Choose a report, set its filters and run it, or download it as a CSV. Every export is recorded in the audit history.'),
  REAL[7],
  bare(4, 'Roles & Permissions', 'Who holds the HR rights, and why nobody else does. This page only reads: it changes nothing.'),
  REAL[8],
]

type Scenario = { name: string; cards: Card[]; recent: Recent[]; long?: boolean; emptyActivity?: boolean }
const SCENARIOS: Scenario[] = [
  { name: 'the nine cards of the real page that carry numbers', cards: REAL, recent: recent(8) },
  { name: 'every card of the real page: one for each page in the menu, 24 cards, 16 of them with numbers', cards: REAL_ALL, recent: recent(8) },
  { name: 'each section holds ONE card (alone in its row)', cards: [card(0, 5), card(1, 3), card(2, 5), card(3, 6), card(4, 1)], recent: recent(6) },
  { name: 'a single card on the whole page', cards: [card(1, 3)], recent: recent(3) },
  { name: 'cards with 1, 2, 3, 5 and 8 tiles in one section', cards: [card(0, 1, 0), card(0, 2, 1), card(0, 3, 2), card(0, 5, 3), card(0, 8, 4)], recent: recent(8) },
  { name: 'cards with 1, 2, 3, 5 and 8 tiles, each alone in a section', cards: [card(0, 1), card(1, 2), card(2, 3), card(3, 5), card(4, 8)], recent: recent(8) },
  { name: '14 cards: 4 + 2 + 3 + 1 + 4 across the sections, 1 to 8 tiles each', cards: [...[1, 4, 8, 2].map((n, i) => card(0, n, i)), ...[3, 7].map((n, i) => card(1, n, i)), ...[5, 6, 2].map((n, i) => card(2, n, i)), card(3, 4), ...[1, 3, 5, 8].map((n, i) => card(4, n, i))], recent: recent(10) },
  { name: 'six and seven cards in one section each', cards: [...[1, 2, 3, 4, 5, 6].map((n, i) => card(0, n, i)), ...[8, 7, 6, 5, 4, 3, 2].map((n, i) => card(2, n, i))], recent: recent(8) },
  { name: 'an empty Latest activity', cards: REAL, recent: [], emptyActivity: true },
  { name: 'the Administration cards the other phases add (HR Reports, Roles & Permissions, Policies, Audit History)', cards: [...REAL.slice(0, 7), { ...card(4, 3, 0), title: 'HR Reports', text: 'The HR reports: headcount, attendance, leave and the exits of a period, to read or download.' }, { ...card(4, 2, 1), title: 'Roles & Permissions', text: 'Who may do what in the HR area: the pages each role can open.' }, REAL[7], REAL[8]], recent: recent(6) },
  { name: 'cards with no tiles at all, beside cards with some', cards: [card(4, 0, 0), card(4, 2, 1), card(4, 0, 2), card(0, 0, 3)], recent: recent(3) },
  { name: 'nine cards in one section, 1 to 8 tiles each', cards: Array.from({ length: 9 }, (_, i) => card(0, (i % 8) + 1, i)), recent: recent(8) },
  { name: '2, 3, 4 and 5 cards, one section each', cards: [...[0, 1].map((i) => card(0, 3, i)), ...[0, 1, 2].map((i) => card(1, 4, i)), ...[0, 1, 2, 3].map((i) => card(2, 2, i)), ...[0, 1, 2, 3, 4].map((i) => card(3, 5, i))], recent: recent(8) },
  { name: 'one and two rows in Latest activity', cards: [card(0, 3, 0), card(0, 3, 1), card(1, 2)], recent: recent(1) },
  { name: 'seven and eight tiles with seven-digit numbers', cards: [card(0, 7, 0), card(0, 7, 1), card(1, 8, 0)].map((c) => ({ ...c, tiles: c.tiles.map((t) => ({ ...t, value: 1234567 })) })), recent: recent(2) },
  { name: 'a very long title, a tile label of 80 letters with no space and long words everywhere', cards: [card(0, 5, 0, true), card(0, 3, 1), card(1, 4, 0, true), card(2, 8, 0, true), card(4, 2, 0, true), card(4, 1, 1)], recent: recent(5, true), long: true },
]

const harness: { js: string; css: string } = { js: '', css: '' }

/** Compiles e2e/harness/home-harness.tsx (the landing page's layout components on a page of their own) into one script and one stylesheet. */
async function buildHarness() {
  const { build } = await import('vite')
  const { default: react } = await import('@vitejs/plugin-react')
  const { default: tailwind } = await import('@tailwindcss/vite')
  const root = path.resolve(import.meta.dirname, '..')
  const result = await build({
    configFile: false,
    root,
    logLevel: 'error',
    plugins: [react(), tailwind()],
    define: { __APP_VERSION__: '"test"', __BUILD_DATE__: '"test"', __API_URL__: '""', 'process.env.NODE_ENV': '"production"' },
    // src/components/layout/nav.ts pulls in every module of the app; the harness needs only its list of headings.
    resolve: { alias: [{ find: '@/components/layout/nav', replacement: path.join(root, 'e2e/harness/nav-stub.ts') }, { find: /^@\//, replacement: path.join(root, 'src') + '/' }] },
    build: { write: false, minify: false, lib: { entry: path.join(root, 'e2e/harness/home-harness.tsx'), formats: ['iife'], name: 'HomeHarness', fileName: 'home' } },
  })
  const built = (Array.isArray(result) ? result[0] : result) as { output: Array<{ fileName: string; code?: string; source?: string | Uint8Array }> }
  const files = built.output
  const js = files.find((f) => f.fileName.endsWith('.js'))
  const css = files.find((f) => f.fileName.endsWith('.css'))
  if (!js || !css) throw new Error('the harness did not compile')
  harness.js = js.code ?? ''
  harness.css = String(css.source ?? '')
}

async function mount(page: Page, s: Scenario, width: number) {
  await page.setContent('<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body></body></html>')
  await page.addStyleTag({ content: harness.css })
  await page.evaluate((w) => {
    document.body.innerHTML = `<div style="padding-left:${w >= 768 ? 96 : 0}px"><main id="main-content" style="padding:8px ${w >= 768 ? 24 : 16}px 48px"><div id="app"></div></main></div>`
  }, width)
  await page.addScriptTag({ content: harness.js })
  await page.evaluate(([c, r]) => (window as unknown as { mountHome: (el: HTMLElement, c: unknown, r: unknown) => void }).mountHome(document.getElementById('app')!, c, r), [s.cards, s.recent])
}

test.describe('the landing page layout with any cards (its components on a page of their own)', () => {
  test.beforeAll(async () => {
    test.setTimeout(120_000)
    await buildHarness()
  })

  for (const s of SCENARIOS) {
    test(`${s.name}: rows are full and even at every width, light and dark`, async ({ browser }) => {
      const ctx = await browser.newContext()
      const page = await ctx.newPage()
      const problems: string[] = []
      page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()) })
      page.on('pageerror', (e) => problems.push(e.message))
      try {
        for (const [w, h] of WIDTHS) {
          await page.setViewportSize({ width: w, height: h })
          await mount(page, s, w)
          await settle(page, 700)
          for (const theme of THEMES) {
            await setTheme(page, theme)
            await settle(page, 100)
            const m = await page.evaluate(measureHome, { strictWords: false, maxWidth: MAX_WIDTH })
            const where = `${s.name} @ ${w}px ${theme}`
            expect(m.counts.cards, `${where}: every card is drawn`).toBe(s.cards.length)
            expect(m.counts.tiles, `${where}: every tile is drawn`).toBe(s.cards.reduce((n, c) => n + c.tiles.length, 0))
            expect(m.counts.activityRows, `${where}: the activity rows`).toBe(s.recent.length)
            if (s.emptyActivity) await expect(page.getByText('Nothing has been done yet')).toBeVisible()
            expectComposed(m, where)
            if (process.env.HOME_SHOTS && theme === 'light' && (w === 390 || w === 1440 || w === 2560)) {
              const dir = process.env.HOME_SHOTS
              fs.mkdirSync(dir, { recursive: true })
              const full = await page.evaluate(() => document.documentElement.scrollHeight)
              await page.setViewportSize({ width: w, height: full })
              await settle(page, 300)
              await page.screenshot({ path: path.join(dir, `harness-${SCENARIOS.indexOf(s)}-${w}.png`), fullPage: true })
              await page.setViewportSize({ width: w, height: h })
              await settle(page, 300)
            }
          }
        }
      } finally {
        await ctx.close()
      }
      expect(problems, problems.join('\n')).toEqual([])
    })
  }
  const lum = (c: number[]) => { const f = (v: number) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4 }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]) }
  const contrast = (a: number[], b: number[]) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05) }

  test('the numbers and labels on the tiles are readable, light and dark: 3:1 for a big number, 4.5:1 for a label (read from the painted pixels)', async ({ browser }) => {
    const ctx = await browser.newContext()
    const page = await ctx.newPage()
    try {
      await page.setViewportSize({ width: 1440, height: 900 })
      await mount(page, SCENARIOS[0], 1440)
      await settle(page, 500)
      for (const theme of THEMES) {
        await setTheme(page, theme)
        await settle(page, 700)
        const kinds = await page.evaluate(() => {
          const seen = new Map<string, { i: number; label: string; number: string }>()
          ;[...document.querySelectorAll('a[aria-label$=": open"] dl > div')].forEach((d, i) => {
            d.setAttribute('data-tile', String(i))
            const dd = d.querySelector('dd')!
            const kind = d.querySelector('svg[role="img"]') ? 'warn' : dd.className.includes('--ok') ? 'ok' : 'plain'
            if (!seen.has(kind)) seen.set(kind, { i, label: getComputedStyle(d.querySelector('dt')!).color, number: getComputedStyle(dd).color })
          })
          return [...seen.entries()]
        })
        expect(kinds.map((k) => k[0]).sort(), 'a tile of each kind is on the page').toEqual(['ok', 'plain', 'warn'])
        for (const [kind, t] of kinds) {
          const png = await page.locator(`[data-tile="${t.i}"]`).screenshot()
          const bg = await page.evaluate(async (b64) => {
            const img = new Image()
            img.src = 'data:image/png;base64,' + b64
            await img.decode()
            const c = document.createElement('canvas')
            c.width = img.width
            c.height = img.height
            const x = c.getContext('2d')!
            x.drawImage(img, 0, 0)
            const d = x.getImageData(0, 0, c.width, c.height).data
            const n = new Map<string, number>()
            for (let i = 0; i < d.length; i += 4) { const k = d[i] + ',' + d[i + 1] + ',' + d[i + 2]; n.set(k, (n.get(k) ?? 0) + 1) }
            return [...n.entries()].sort((a, b) => b[1] - a[1])[0][0].split(',').map(Number)
          }, png.toString('base64'))
          // A colour mixed with color-mix() is reported as color(srgb 0.07 0.5 0.4), each part from 0 to 1.
          const rgb = (c: string) => { const n = (c.match(/-?[\d.]+(?:e-?\d+)?/g) ?? []).slice(0, 3).map(Number); return c.startsWith('color(') ? n.map((v) => v * 255) : n }
          expect(contrast(rgb(t.label), bg), `${theme}: the label of a ${kind} tile on rgb(${bg})`).toBeGreaterThanOrEqual(4.5)
          expect(contrast(rgb(t.number), bg), `${theme}: the number of a ${kind} tile on rgb(${bg})`).toBeGreaterThanOrEqual(3)
        }
      }
    } finally {
      await ctx.close()
    }
  })

  test('Latest activity: wide it runs in two columns whose rows line up and whose last rows carry no rule; narrow it is one list with no rule under the last row', async ({ browser }) => {
    const ctx = await browser.newContext()
    const page = await ctx.newPage()
    const SET = { name: 'five rows', cards: REAL, recent: recent(5) }
    const read = () => page.evaluate(() => [...document.querySelectorAll('ul[aria-label="Latest HR actions"] > li')].map((li) => { const r = li.getBoundingClientRect(); return { top: Math.round(r.top), left: Math.round(r.left), rule: parseFloat(getComputedStyle(li).borderBottomWidth) } }))
    try {
      await page.setViewportSize({ width: 1440, height: 900 })
      await mount(page, SET, 1440)
      await settle(page, 500)
      const wide = await read()
      expect(wide.map((r) => r.left === wide[0].left), 'first column').toEqual([true, true, true, false, false])
      expect(wide[3].top, 'row 1 of both columns').toBe(wide[0].top)
      expect(wide[4].top, 'row 2 of both columns').toBe(wide[1].top)
      expect(wide.map((r) => r.rule > 0), 'a rule under every row but the last of each column').toEqual([true, true, false, true, false])
      await page.setViewportSize({ width: 390, height: 844 })
      await mount(page, SET, 390)
      await settle(page, 500)
      const narrow = await read()
      expect(new Set(narrow.map((r) => r.left)).size, 'one column').toBe(1)
      expect(narrow.map((r) => r.rule > 0), 'a rule under every row but the last').toEqual([true, true, true, true, false])
    } finally {
      await ctx.close()
    }
  })
})
