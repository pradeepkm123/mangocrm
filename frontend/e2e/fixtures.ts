import { test as base, expect, type Page } from '@playwright/test'

export const PASSWORD = process.env.E2E_PASSWORD || process.env.DEMO_PASSWORD || ''

export async function signIn(page: Page, email: string) {
  if (!PASSWORD) throw new Error('Set E2E_PASSWORD to the backend DEMO_PASSWORD')
  await page.goto('/login')
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill(PASSWORD)
  await page.getByRole('button', { name: /sign in/i }).click()
  await expect(page).not.toHaveURL(/\/login/)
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
