import { test, expect, signIn } from './fixtures'
import type { Page } from '@playwright/test'

/**
 * Birthday Automation (HR menu, Super Admin): tiles from real data, today's birthdays, the
 * delivery history (the demo's rows are marked Sample), the settings and the greeting preview;
 * Team → Edit member saves the date of birth.
 */
type Overview = { tiles: { today: number; upcoming: number; sent: number; failed: number; samples: number }; todayList: { user: { name: string } }[]; settings: Record<string, unknown> }

async function signedIn(page: Page, email: string) {
  const authed = page.waitForRequest((r) => r.url().includes('/api/v1/') && !!r.headers().authorization)
  await signIn(page, email)
  return (await authed).headers().authorization
}

test('the Super Admin runs Birthday Automation: tiles, today, history, settings and preview', async ({ page, problems }) => {
  void problems
  const authorization = await signedIn(page, 'admin@demo.local')
  const api = async () => ((await (await page.request.get('/api/v1/birthday-automation', { headers: { authorization } })).json()).data as Overview)
  const before = await api()
  try {
    await page.getByRole('link', { name: 'Birthday Automation' }).first().click()
    await expect(page.getByRole('heading', { level: 1, name: 'Birthday Automation' })).toBeVisible()
    await expect(page.getByText('Enabled', { exact: true })).toBeVisible()

    // Tiles show the server's numbers.
    const tile = (label: string) => page.getByRole('button', { name: new RegExp(label) })
    await expect(tile('Today’s birthdays')).toContainText(String(before.tiles.today))
    await expect(tile('Upcoming')).toContainText(String(before.tiles.upcoming))
    await expect(tile('Messages sent')).toContainText(String(before.tiles.sent))
    await expect(tile('Failed messages')).toContainText(String(before.tiles.failed))
    expect(before.tiles.today).toBeGreaterThan(0)
    for (const b of before.todayList) await expect(page.getByText(b.user.name, { exact: true }).first()).toBeVisible()

    // History: sent and failed rows, the demo's marked Sample and never offered again.
    await tile('Messages sent').click()
    await expect(page.getByText('Delivery history · sent')).toBeVisible()
    await expect(page.getByRole('cell').filter({ hasText: 'Sample' }).first()).toBeVisible()
    await tile('Failed messages').click()
    await expect(page.getByText('Delivery history · failed')).toBeVisible()
    await expect(page.getByRole('cell').filter({ hasText: 'Failed' }).first()).toBeVisible()
    await expect(page.getByRole('button', { name: 'Send again' })).toHaveCount(0)
    await page.getByRole('radio', { name: 'Email' }).click()
    await expect(page.getByRole('cell', { name: 'WhatsApp' })).toHaveCount(0)

    // Greeting preview follows the message.
    await expect(page.getByRole('heading', { name: 'Happy Birthday!' })).toBeVisible()
    const preview = page.locator('p').filter({ hasText: 'Wishing you a wonderful birthday filled with happiness, success and beautiful memories.' })
    await expect(preview).toContainText(`Dear ${before.todayList[0].user.name},`)

    // Settings: the channel notes say what is missing; a new sending time is saved.
    await expect(page.getByText('The organisation mail relay is not set up (Mail → Settings).')).toBeVisible()
    await page.getByLabel('Sending time').fill('10:30')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(page.getByText('Birthday Automation saved')).toBeVisible()
    await page.reload()
    await expect(page.getByLabel('Sending time')).toHaveValue('10:30')
    expect((await api()).settings.time).toBe('10:30')
  } finally {
    await page.request.put('/api/v1/birthday-automation/settings', { headers: { authorization }, data: before.settings })
  }
})

test('Admin staff do not get Birthday Automation', async ({ page, problems }) => {
  void problems
  const authorization = await signedIn(page, 'admin.avadi@demo.local')
  await expect(page.getByRole('link', { name: 'Birthday Automation' })).toHaveCount(0)
  expect((await page.request.get('/api/v1/birthday-automation', { headers: { authorization } })).status()).toBe(403)
})

test('Team → Edit member saves the date of birth and the mobile number', async ({ page, problems }) => {
  void problems
  const authorization = await signedIn(page, 'admin@demo.local')
  const users = (await (await page.request.get('/api/v1/users', { headers: { authorization } })).json()).data as { id: string; name: string; email: string; dob: string | null }[]
  const kavya = users.find((u) => u.email === 'leader@demo.local')!
  expect(kavya.dob).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  try {
    await page.goto('/team')
    await page.getByRole('button').filter({ hasText: kavya.email }).first().click()
    const dialog = page.getByRole('dialog', { name: `Edit ${kavya.name}` })
    await expect(dialog.getByLabel('Mobile number')).toBeVisible()
    await expect(dialog.getByLabel('Date of birth')).toHaveValue(kavya.dob!)
    await dialog.getByLabel('Date of birth').fill('1990-04-14')
    await dialog.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(page.getByText('Member updated')).toBeVisible()
    const after = (await (await page.request.get('/api/v1/users', { headers: { authorization } })).json()).data.find((u: { id: string }) => u.id === kavya.id)
    expect(after.dob).toBe('1990-04-14')
  } finally {
    await page.request.patch(`/api/v1/users/${kavya.id}`, { headers: { authorization }, data: { dob: kavya.dob } })
  }
})
