import { test as base, expect, type Page, type Response } from '@playwright/test'

export const PASSWORD = process.env.E2E_PASSWORD || process.env.DEMO_PASSWORD || ''

const isYesterdaysChampions = (r: Response) => r.url().includes('/api/v1/champions?period=yesterday') && r.ok()

/** Closes yesterday's champions with "Great!" when the board the page loaded has anyone on it. */
async function closeChampions(page: Page, res: Response | null) {
  if (!res || (await res.json()).data.empty) return
  const dialog = page.getByRole('dialog', { name: /champions/i })
  await dialog.getByRole('button', { name: 'Great!' }).click()
  await expect(dialog).toBeHidden()
}

export async function signIn(page: Page, email: string) {
  if (!PASSWORD) throw new Error('Set E2E_PASSWORD to the backend DEMO_PASSWORD')
  await page.goto('/login')
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').and(page.locator('input')).fill(PASSWORD)
  const champions = page.waitForResponse(isYesterdaysChampions, { timeout: 15_000 }).catch(() => null)
  const me = page.waitForResponse((r) => r.url().endsWith('/api/v1/auth/me') && r.ok())
  await page.getByRole('button', { name: /sign in/i }).click()
  await page.waitForURL((u) => u.pathname !== '/' && !u.pathname.startsWith('/login'))
  // Someone whose home is the To-do page meets yesterday's champions on landing, if Champions is
  // theirs (the Super Admin and Admin staff by default).
  if (new URL(page.url()).pathname !== '/todo') return
  const { permissions } = (await (await me).json()).data as { permissions: string[] }
  if (permissions.includes('champions.view')) await closeChampions(page, await champions)
}

/**
 * Opens the To-do page. Yesterday's champions open by themselves once a day per person; forget
 * that they were seen so they always open here, then close them so the page can be used.
 */
export async function openTodo(page: Page, path = '/todo') {
  await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('champions:seen:')).forEach((k) => localStorage.removeItem(k)))
  const champions = page.waitForResponse(isYesterdaysChampions)
  await page.goto(path)
  await closeChampions(page, await champions)
}

/** Fails the test on any console error, uncaught exception, or 5xx API response. */
export const test = base.extend<{ problems: string[] }>({
  problems: async ({ page }, use) => {
    const problems: string[] = []
    page.on('console', (m) => { if (m.type() === 'error') problems.push(`console: ${m.text()}`) })
    page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
    page.on('response', (r) => { if (r.url().includes('/api/') && r.status() >= 500) problems.push(`http ${r.status()} ${r.url()}`) })
    await use(problems)
    expect(problems, problems.join('\n')).toEqual([])
  },
})
export { expect }
