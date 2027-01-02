import fs from 'node:fs'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { test, expect, signIn } from './fixtures'
import { measureContrast, type ContrastRow } from './contrast-measure'

/**
 * Colour contrast of what the interface paints, read from the browser's own computed styles (e2e/contrast-measure.ts):
 * 4.5:1 for small text and for the text of an empty field, 3:1 for large text (24 px, or 18.66 px and bold), for an icon that stands alone
 * in a button or link and for the outline of a text field, a select and a text area. The background is the worst of the gradient stops under the text (the lavender light of the page, the sheen of glass).
 *
 *   1. The shared pieces (e2e/harness/ui-kit.tsx: every badge tone, button, link, field hint, table header, ...) drawn by the real components
 *      on the bare page, in a card, in a side sheet, in a dialog and as toasts, in light and dark.
 *   2. The real pages as the Super Admin, light and dark: the dashboard, customers, billing, settings and every Human Resources page.
 *
 * CONTRAST_REPORT=<file> writes every measurement (pass or fail) as JSON. CONTRAST_SHOTS=<folder> saves screenshots of the dashboard, customers,
 * the HR landing page and settings, light and dark, at 1440 and 390 px, for a person to look at.
 */

const THEMES = ['light', 'dark'] as const
type Theme = (typeof THEMES)[number]
const setTheme = (page: Page, theme: Theme) => page.evaluate((t) => document.documentElement.classList.toggle('dark', t === 'dark'), theme)

const kit: { js: string; css: string } = { js: '', css: '' }

/** Compiles e2e/harness/ui-kit.tsx (the shared pieces on a page of their own) into one script and one stylesheet. */
async function buildKit() {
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
    resolve: { alias: [{ find: /^@\//, replacement: path.join(root, 'src') + '/' }] },
    build: { write: false, minify: false, lib: { entry: path.join(root, 'e2e/harness/ui-kit.tsx'), formats: ['iife'], name: 'UiKit', fileName: 'kit' } },
  })
  const built = (Array.isArray(result) ? result[0] : result) as { output: Array<{ fileName: string; code?: string; source?: string | Uint8Array }> }
  const js = built.output.find((f) => f.fileName.endsWith('.js'))
  const css = built.output.find((f) => f.fileName.endsWith('.css'))
  if (!js || !css) throw new Error('the kit did not compile')
  kit.js = js.code ?? ''
  kit.css = String(css.source ?? '')
}

async function mountKit(page: Page, where: string) {
  await page.setViewportSize({ width: 1440, height: 900 })
  // A page of a real address (answered here, no server is asked): a table keeps its column choice in localStorage, which a blank page does not allow.
  await page.route('**/kit.html', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body></body></html>' }))
  await page.goto('http://kit.test/kit.html')
  await page.addStyleTag({ content: kit.css })
  await page.evaluate(() => {
    document.body.innerHTML = '<main id="main-content" style="padding:8px 24px 48px;max-width:1100px"><div id="app"></div></main>'
  })
  await page.addScriptTag({ content: kit.js })
  await page.evaluate((w) => (window as unknown as { mountKit: (el: HTMLElement, w: string) => void }).mountKit(document.getElementById('app')!, w), where)
  await page.waitForTimeout(where === 'sheet' || where === 'dialog' ? 900 : 400)
  if (where === 'toasts') {
    // Hovering the stack opens it, so every toast is painted in full (the ones behind are otherwise squeezed under the first).
    await page.locator('[data-sonner-toast]').first().hover({ force: true })
    await page.waitForTimeout(700)
  }
}

type Measured = { rows: ContrastRow[]; skipped: { disabled: number; hidden: number; clear: number } }
const report: Record<string, Measured> = {}
const REPORT = process.env.CONTRAST_REPORT
/** Keeps a reading in the report file (a failed test starts a new worker, so the file, not the memory, holds what was read). */
function record(key: string, m: Measured) {
  report[key] = m
  if (!REPORT) return
  let all: Record<string, Measured> = {}
  try { all = JSON.parse(fs.readFileSync(REPORT, 'utf8')) } catch { /* first reading */ }
  all[key] = m
  fs.writeFileSync(REPORT, JSON.stringify(all))
}

/** The worst reading of each kind of element (by its tag and classes), lowest first: what a person would fix. */
function failures(rows: ContrastRow[], only: Array<ContrastRow['kind']> = ['text', 'placeholder', 'icon', 'border']) {
  const by = new Map<string, ContrastRow & { n: number }>()
  for (const r of rows) {
    if (!only.includes(r.kind) || r.ratio >= r.need) continue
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
 * What still falls short on the dashboard lives in src/features/dashboard (the welcome banner's tag, its white-on-violet lines and one amber heading), a folder
 * the dashboard customisation job is rewriting, so it is left to that job. Delete this list when they are fixed: the test then covers the whole dashboard.
 */
const LEFT_TO_THE_DASHBOARD_JOB: RegExp[] = []
const mine = (route: string, list: ReturnType<typeof failures>) => (route === '/dashboard' ? list.filter((f) => !LEFT_TO_THE_DASHBOARD_JOB.some((re) => re.test(f.text))) : list)
const show = (list: ReturnType<typeof failures>) => list.map((f) => `${f.ratio}:1 (needs ${f.need}) ${f.kind} ${f.sig.slice(0, 110)} "${f.text}" ${f.fg} on ${f.bg} x${f.n}`).join('\n')

test.describe('the shared pieces of the interface', () => {
  test.beforeAll(async () => {
    test.setTimeout(120_000)
    await buildKit()
  })
  for (const where of ['page', 'card', 'sheet', 'dialog', 'toasts']) {
    for (const theme of THEMES) {
      test(`${where}, ${theme}: every badge, button, link, hint, table header and label reads at 4.5:1 (3:1 when large)`, async ({ page }) => {
        await mountKit(page, where)
        await setTheme(page, theme)
        await page.waitForTimeout(150)
        const root = where === 'sheet' || where === 'dialog' ? '[role=dialog]' : where === 'toasts' ? '[data-sonner-toaster]' : '#app'
        const m = await page.evaluate(measureContrast, { root })
        record(`kit:${where}:${theme}`, m)
        expect(m.rows.length, 'measured').toBeGreaterThan(where === 'toasts' ? 4 : 30)
        const bad = failures(m.rows)
        expect(bad, `\n${show(bad)}\n`).toEqual([])
      })
    }
  }
})

const CORE = ['/dashboard', '/customers', '/billing', '/settings']
const HR = [
  '/hrms', '/hrms/updates', '/hrms/events', '/hrms/feedback', '/hrms/grievances', '/hrms/employees', '/hrms/documents', '/hrms/templates', '/hrms/payslips',
  '/hrms/exits', '/hrms/exits/notice', '/hrms/exits/clearance', '/hrms/exits/interviews', '/hrms/settlements',
  '/hrms/assets', '/hrms/assets/inventory', '/hrms/assets/assignments', '/hrms/assets/returns', '/hrms/assets/repairs', '/hrms/assets/audits',
  '/hrms/reports', '/hrms/policies', '/hrms/access', '/hrms/audit',
]

test.describe('the real pages, as the Super Admin', () => {
  test.describe.configure({ mode: 'serial' })
  let page: Page
  test.beforeAll(async ({ browser }) => {
    test.setTimeout(150_000)
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    // On the first of the month the Super Admin is asked to download the month-end backup; "Remind me later" is remembered for the tab.
    await ctx.addInitScript(() => { try { sessionStorage.setItem('backup:later', '1') } catch { /* private mode */ } })
    page = await ctx.newPage()
    await signIn(page, 'admin@demo.local')
  })
  test.afterAll(async () => { await page.context().close() })

  const open = async (route: string) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(route)
    await expect(page.locator('main#main-content')).toBeVisible({ timeout: 30_000 })
    // The page has loaded when no grey loading block is left (or after a few seconds on a slow computer).
    await page.waitForFunction(() => !document.querySelector('main [aria-busy="true"], main .animate-pulse'), null, { timeout: 12_000 }).catch(() => undefined)
    await page.waitForTimeout(500)
  }

  // Every page is read before anything is judged (the last test), so one run lists all that falls short.
  const crawled: string[] = []
  for (const [name, routes] of [['core pages', CORE], ['Human Resources pages', HR]] as const) {
    test(`read the ${name}, light and dark`, async () => {
      test.setTimeout(600_000)
      const bad = crawled
      for (const route of routes) {
        await open(route)
        for (const theme of THEMES) {
          await setTheme(page, theme)
          await page.waitForTimeout(120)
          const m = await page.evaluate(measureContrast, {})
          record(`page:${route}:${theme}`, m)
          const list = mine(route, failures(m.rows))
          if (list.length) bad.push(`--- ${route} (${theme})\n${show(list)}`)
        }
        await setTheme(page, 'light')
      }
      expect(Object.keys(report).some((k) => k.startsWith('page:')), 'pages read').toBe(true)
    })
  }

  test('the dashboard, customers, HR landing page and settings, light and dark, at 1440 and 390 px (screenshots to look at)', async () => {
    test.skip(!process.env.CONTRAST_SHOTS, 'CONTRAST_SHOTS is not set')
    test.setTimeout(300_000)
    const dir = process.env.CONTRAST_SHOTS!
    fs.mkdirSync(dir, { recursive: true })
    for (const [w, h] of [[1440, 900], [390, 844]] as const) {
      for (const route of ['/dashboard', '/customers', '/hrms', '/settings']) {
        await page.setViewportSize({ width: w, height: h })
        await page.goto(route)
        await expect(page.locator('main#main-content')).toBeVisible({ timeout: 30_000 })
        await page.waitForFunction(() => !document.querySelector('main [aria-busy="true"], main .animate-pulse'), null, { timeout: 12_000 }).catch(() => undefined)
        await page.waitForTimeout(900)
        for (const theme of THEMES) {
          await setTheme(page, theme)
          await page.waitForTimeout(250)
          await page.screenshot({ path: path.join(dir, `${route.slice(1).replace(/\//g, '-')}-${w}-${theme}.png`), fullPage: false })
        }
        await setTheme(page, 'light')
      }
    }
  })
  test('nothing on the pages falls short: 4.5:1 for small text, 3:1 for large text and lone icons', () => {
    expect(crawled.join('\n'), `\n${crawled.join('\n')}\n`).toBe('')
  })
})
