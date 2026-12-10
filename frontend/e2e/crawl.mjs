// Visual + health crawl of every page each role can reach. Pages come from the role's own
// sidebar (so new modules are covered automatically), opened at desktop and phone widths.
//
//   DEMO_PASSWORD=... node e2e/crawl.mjs [out-dir] [email,email,...]
//
// Reports console errors, page crashes, failed API calls (4xx/5xx), horizontal overflow, and the
// error screen of a crashed page. Screenshots go to out-dir. Exit code 1 when anything is found.
import { chromium } from '@playwright/test'
import { mkdirSync } from 'node:fs'

const base = process.env.BASE_URL || 'http://localhost:5173'
const out = process.argv[2] || 'e2e-shots'
const emails = (process.argv[3] || 'admin@demo.local,manager@demo.local,sales@demo.local,tech@demo.local').split(',')
const password = process.env.DEMO_PASSWORD
if (!password) throw new Error('Set DEMO_PASSWORD')
mkdirSync(out, { recursive: true })

const VIEWPORTS = [['desk', { width: 1440, height: 900 }], ['phone', { width: 375, height: 812 }]]
// A page refusing a role (403/402) or a missing record (404) is expected behaviour, not a fault.
const EXPECTED = new Set([401, 402, 403, 404])
const problems = []
const browser = await chromium.launch()

for (const email of emails) {
  const who = email.split('@')[0]
  const ctx = await browser.newContext({ viewport: VIEWPORTS[0][1] })
  const page = await ctx.newPage()
  let where = ''
  page.on('console', (m) => m.type() === 'error' && !/status of (401|402|403|404)/.test(m.text()) && problems.push(`[${who}] console: ${m.text()} @ ${where}`))
  page.on('pageerror', (e) => problems.push(`[${who}] pageerror: ${e.message} @ ${where}`))
  page.on('response', (r) => r.url().includes('/api/') && r.status() >= 400 && !EXPECTED.has(r.status()) && problems.push(`[${who}] http ${r.status()} ${r.request().method()} ${new URL(r.url()).pathname} @ ${where}`))

  await page.goto(`${base}/login`)
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').and(page.locator('input')).fill(password)
  await page.getByRole('button', { name: /sign in/i }).click()
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 15000 })
  await page.waitForLoadState('networkidle')

  const links = await page.locator('nav[aria-label="Main"] a').evaluateAll((as) => [...new Set(as.map((a) => new URL(a.href).pathname))])
  const routes = [...links, '/does-not-exist']
  console.log(`${who}: ${links.length} pages — ${links.join(' ')}`)

  for (const [vp, size] of VIEWPORTS) {
    await page.setViewportSize(size)
    for (const r of routes) {
      where = `${r} (${vp})`
      await page.goto(base + r)
      await page.waitForLoadState('networkidle')
      await page.waitForTimeout(250)
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
      if (overflow > 1) problems.push(`[${who}] horizontal overflow ${overflow}px @ ${where}`)
      if (await page.getByText('This page could not be shown').count()) problems.push(`[${who}] page crashed @ ${where}`)
      await page.screenshot({ path: `${out}/${who}_${vp}${r.replace(/\//g, '_')}.png`, fullPage: vp === 'desk' })
    }
  }
  await ctx.close()
}
await browser.close()

if (problems.length) {
  console.log(`\n${problems.length} PROBLEM(S):\n${[...new Set(problems)].join('\n')}`)
  process.exit(1)
}
console.log('\nNO PROBLEMS')
