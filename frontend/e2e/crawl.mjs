// Dev helper: signs in, visits every page, reports console errors / failed API calls and saves screenshots.
// Usage: DEMO_PASSWORD=... node e2e/crawl.mjs [outDir] [email]
import { chromium } from '@playwright/test'
import { mkdirSync } from 'node:fs'

const base = process.env.BASE_URL || 'http://localhost:5173'
const out = process.argv[2] || 'e2e-shots'
const email = process.argv[3] || 'admin@demo.local'
const password = process.env.DEMO_PASSWORD
if (!password) throw new Error('Set DEMO_PASSWORD')
mkdirSync(out, { recursive: true })

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
const problems = []
page.on('console', (m) => m.type() === 'error' && problems.push(`console: ${m.text()} @ ${page.url()}`))
page.on('pageerror', (e) => problems.push(`pageerror: ${e.message} @ ${page.url()}`))
page.on('response', (r) => r.url().includes('/api/') && r.status() >= 400 && problems.push(`http ${r.status()} ${r.request().method()} ${r.url()}`))

await page.goto(`${base}/login`)
await page.getByLabel('Email').fill(email)
await page.getByLabel('Password').fill(password)
await page.getByRole('button', { name: /sign in/i }).click()
await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 15000 })

const routes = ['/dashboard', '/todo', '/leads', '/customers', '/services', '/billing', '/billing/new', '/payments', '/team', '/reports', '/settings', '/audit', '/profile', '/does-not-exist']
for (const r of routes) {
  await page.goto(base + r)
  await page.waitForLoadState('networkidle')
  await page.waitForTimeout(300)
  await page.screenshot({ path: `${out}/${r.replace(/\//g, '_') || 'root'}.png`, fullPage: true })
}
for (const list of ['/leads', '/customers', '/services', '/billing']) {
  await page.goto(base + list)
  await page.waitForLoadState('networkidle')
  const row = page.locator('tbody tr').first()
  if (!(await row.count())) { problems.push(`no rows on ${list}`); continue }
  await row.click()
  await page.waitForURL((u) => u.pathname.startsWith(list + '/'), { timeout: 5000 }).catch(() => problems.push(`row click did not open a record on ${list}`))
  await page.waitForLoadState('networkidle')
  await page.waitForTimeout(300)
  await page.screenshot({ path: `${out}/${list.slice(1)}_detail.png`, fullPage: true })
}
// Leads board view
await page.goto(`${base}/leads?view=board`)
await page.waitForLoadState('networkidle')
await page.screenshot({ path: `${out}/leads_board.png` })
// Dark mode dashboard + mobile
await page.evaluate(() => document.documentElement.classList.add('dark'))
await page.goto(`${base}/dashboard`)
await page.waitForLoadState('networkidle')
await page.evaluate(() => document.documentElement.classList.add('dark'))
await page.waitForTimeout(300)
await page.screenshot({ path: `${out}/dashboard_dark.png`, fullPage: true })
await page.setViewportSize({ width: 390, height: 844 })
await page.evaluate(() => document.documentElement.classList.remove('dark'))
await page.goto(`${base}/todo`)
await page.waitForLoadState('networkidle')
await page.screenshot({ path: `${out}/todo_mobile.png`, fullPage: true })

console.log(problems.length ? problems.join('\n') : 'NO PROBLEMS')
await browser.close()
