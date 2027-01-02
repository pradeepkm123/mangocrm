import fs from 'node:fs'
import path from 'node:path'
import type { Page, Route } from '@playwright/test'
import { test, expect, signIn } from './fixtures'

/**
 * Closing round, track A item A4 (and the words of /hrms/access, item A7): a count the server made from a capped read says so in words on
 * the screens that show it, and says nothing when the count is complete. The server's answers are changed on the way to the page
 * (page.route) to say "truncated" with a cap, because a real company of 10,000 people is not on a demo stack; the words on the page are
 * compared with the cap that was sent, nothing is hardcoded. Also: every JSON answer under /hrms reaches the browser with
 * `Cache-Control: private, no-store` (item A2). Set SHOTS to a folder to take screenshots (1440 and 390 wide, light and dark).
 */

const SHOTS = process.env.SHOTS || ''
const THEMES = ['light', 'dark'] as const
const SIZES: Array<[number, number]> = [[1440, 900], [390, 844]]

let page: Page
const seen: Array<{ url: string; cache: string | null }> = []

/** Lets the real answer through and changes its JSON on the way. */
const patched = (page: Page, glob: string, edit: (data: any) => void) => // eslint-disable-line @typescript-eslint/no-explicit-any
  page.route(glob, async (route: Route) => {
    const res = await route.fetch()
    const json = await res.json()
    edit(json.data)
    await route.fulfill({ response: res, json })
  })

const setTheme = (p: Page, theme: (typeof THEMES)[number]) => p.evaluate((t) => document.documentElement.classList.toggle('dark', t === 'dark'), theme)
async function shoot(p: Page, name: string) {
  if (!SHOTS) return
  fs.mkdirSync(SHOTS, { recursive: true })
  await p.screenshot({ path: path.join(SHOTS, name), fullPage: true })
}
const noSideways = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)

const REPORT = /\/api\/v1\/hrms\/reports\/announcements\?/
/** Opens the announcements report and presses Run (a report is read only when the person presses it). */
async function runAnnouncements(p: Page) {
  await p.goto('/hrms/reports?report=announcements')
  const answered = p.waitForResponse((r) => REPORT.test(r.url()) && r.request().method() === 'GET')
  await p.getByRole('button', { name: 'Run the report' }).click()
  await answered
}

test.describe.configure({ mode: 'serial', timeout: 120_000 })

test.beforeAll(async ({ browser }) => {
  const ctx = await browser.newContext()
  await ctx.addInitScript(() => { try { sessionStorage.setItem('backup:later', '1') } catch { /* private mode */ } })
  page = await ctx.newPage()
  page.on('response', (r) => { if (/\/api\/v1\/hrms\//.test(r.url()) && r.request().method() === 'GET') seen.push({ url: new URL(r.url()).pathname, cache: r.headers()['cache-control'] ?? null }) })
  await signIn(page, 'hr@demo.local')
})
test.afterAll(async () => { await page.context().close() })

test('the landing says where a count was cut short, and says nothing when it was not', async () => {
  await page.goto('/hrms')
  await expect(page.getByText(/active employees? in the company/)).toBeVisible()
  await expect(page.getByText(/Counted from/)).toHaveCount(0)

  let sent = { documents: 0, posts: 0, events: 0 }
  await page.unroute('**/api/v1/hrms/overview')
  await patched(page, '**/api/v1/hrms/overview', (d) => {
    sent = { documents: d.documents.cap ?? 10000, posts: d.announcements.awaitingCap ?? 200, events: d.events.awaitingCap ?? 200 }
    Object.assign(d.documents, { truncated: true, cap: sent.documents })
    Object.assign(d.announcements, { awaitingTruncated: true, awaitingCap: sent.posts })
    Object.assign(d.events, { awaitingTruncated: true, awaitingCap: sent.events })
  })
  for (const [w, h] of SIZES) {
    await page.setViewportSize({ width: w, height: h })
    const answered = page.waitForResponse((r) => r.url().endsWith('/api/v1/hrms/overview') && r.request().method() === 'GET')
    await page.goto('/hrms')
    await answered
    await expect(page.getByText(`Counted from the first ${sent.documents.toLocaleString('en-IN')} records.`)).toBeVisible()
    await expect(page.getByText(new RegExp(`Counted from the newest ${sent.posts.toLocaleString('en-IN')} posts that ask for acknowledgement\\.`))).toBeVisible()
    await expect(page.getByText(new RegExp(`Counted from the nearest ${sent.events.toLocaleString('en-IN')} events\\.`))).toBeVisible()
    for (const theme of THEMES) {
      await setTheme(page, theme)
      expect(await noSideways(page), `${w}px ${theme}`).toBe(true)
      await shoot(page, `landing-${w}-${theme}.png`)
    }
  }
  await page.unroute('**/api/v1/hrms/overview')
})

test('a report cut short says so with the cap it was counted from; a complete one does not', async () => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await runAnnouncements(page)
  await expect(page.getByText(/rows? in this report/)).toBeVisible()
  await expect(page.getByText('This report was cut short')).toHaveCount(0)

  await page.unroute('**/api/v1/hrms/reports/announcements?*')
  let cap = 0
  await patched(page, '**/api/v1/hrms/reports/announcements?*', (d) => { cap = d.cap; Object.assign(d, { truncated: true }) })
  for (const [w, h] of SIZES) {
    await page.setViewportSize({ width: w, height: h })
    await runAnnouncements(page)
    await expect(page.getByText('This report was cut short')).toBeVisible()
    await expect(page.getByText(`Counted from the first ${cap.toLocaleString('en-IN')} records, so the rows and the totals do not cover them all.`)).toBeVisible()
    for (const theme of THEMES) {
      await setTheme(page, theme)
      expect(await noSideways(page), `${w}px ${theme}`).toBe(true)
      await shoot(page, `report-${w}-${theme}.png`)
    }
  }
  await page.unroute('**/api/v1/hrms/reports/announcements?*')
})

test('the missing-papers list says it was counted from the first people only when it was', async () => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/hrms/documents?tab=missing')
  await expect(page.getByLabel('The numbers')).toBeVisible()
  await expect(page.getByText(/Counted from the first/)).toHaveCount(0)

  await patched(page, '**/api/v1/hrms/documents/missing*', (d) => { Object.assign(d.summary, { truncated: true, cap: 10000 }) })
  for (const [w, h] of SIZES) {
    await page.setViewportSize({ width: w, height: h })
    await page.goto('/hrms/documents?tab=missing')
    await expect(page.getByText('Counted from the first 10,000 records: the company has more active employees than this report reads')).toBeVisible()
    for (const theme of THEMES) {
      await setTheme(page, theme)
      expect(await noSideways(page), `${w}px ${theme}`).toBe(true)
      await shoot(page, `missing-${w}-${theme}.png`)
    }
  }
  await page.unroute('**/api/v1/hrms/documents/missing*')
})

test('who holds the HR lock: the notes on the page are the server\'s words, and the page keeps no copy of a private answer', async () => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const got = page.waitForResponse((r) => r.url().endsWith('/api/v1/hrms/access') && r.request().method() === 'GET')
  await page.goto('/hrms/access')
  const answer = (await (await got).json()).data
  await expect(page.getByText(answer.recentChanges.note, { exact: false }).first()).toBeVisible()
  expect(answer.recentChanges.note).toMatch(/Audit History/)
  await shoot(page, 'access-1440-light.png')
})

test('every JSON answer of the HR module that the browser received was private and not to be stored', async () => {
  expect(seen.length).toBeGreaterThan(5)
  const loose = seen.filter((s) => s.cache !== 'private, no-store').map((s) => `${s.url} -> ${s.cache}`)
  expect(loose).toEqual([])
})
