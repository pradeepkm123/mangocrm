import type { Page } from '@playwright/test'
import { test, expect, signIn } from './fixtures'

/**
 * The branch hierarchy: the Super Admin runs Avadi, Guindy and Saidapet, each with its own Admin
 * staff and 6, 10 and 15 sales staff; every person signs in with their own username. A branch admin
 * works only in their branch and cannot add or change admins.
 */
type Tree = { branches: { name: string; admins: { name: string }[]; byRole: { role: string; count: number }[] }[] }

async function token(page: Page) {
  return page.waitForRequest((r) => r.url().includes('/api/v1/') && !!r.headers().authorization)
}

test('the Super Admin sees every branch with its admin and staff, and the usernames without any password', async ({ page, problems }) => {
  void problems
  test.setTimeout(90_000)
  const authed = token(page)
  await signIn(page, 'admin@demo.local')
  const h = { headers: { authorization: (await authed).headers().authorization } }
  const tree = (await (await page.request.get('/api/v1/users/hierarchy', h)).json()).data as Tree
  const sales = (name: string) => tree.branches.find((b) => b.name === name)?.byRole.find((r) => r.role === 'Sales staff')?.count
  expect([sales('Avadi'), sales('Guindy'), sales('Saidapet')]).toEqual([6, 10, 15])

  await page.goto('/team')
  await expect(page.getByRole('heading', { name: 'Team', exact: true })).toBeVisible()
  await expect(page.getByText('You run every branch', { exact: false })).toBeVisible()

  await test.step('Branches: one card per branch, each with its admin and staff counts', async () => {
    await page.getByRole('radio', { name: 'Branches' }).click()
    await expect(page.getByText('Runs every branch', { exact: false })).toBeVisible()
    for (const [name, n] of [['Avadi', 6], ['Guindy', 10], ['Saidapet', 15]] as const) {
      const card = page.locator('section').filter({ has: page.getByRole('heading', { name }) }).first()
      await expect(card.getByText(`${n} Sales staff`, { exact: true })).toBeVisible()
      const admin = tree.branches.find((b) => b.name === name)!.admins[0].name
      await expect(card.getByText(admin, { exact: true })).toBeVisible()
      await expect(card.getByRole('button', { name: 'Add admin' })).toBeVisible()
    }
    // Show the staff of one branch.
    const avadi = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Avadi' }) }).first()
    await avadi.getByRole('button', { name: /Show \d+ staff/ }).click()
    await expect(avadi.getByText('Sales staff', { exact: true }).first()).toBeVisible()
  })

  await test.step('Add admin starts a branch admin for that branch', async () => {
    const card = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Guindy' }) }).first()
    await card.getByRole('button', { name: 'Add admin' }).click()
    const dialog = page.getByRole('dialog', { name: 'Add a branch admin' })
    await expect(dialog).toBeVisible()
    await expect(dialog.getByLabel('Role')).toHaveValue(await dialog.getByRole('option', { name: 'Admin staff' }).getAttribute('value') as string)
    await expect(dialog.getByLabel('Branch they run')).toHaveValue(await dialog.getByRole('option', { name: 'Guindy' }).getAttribute('value') as string)
    await dialog.getByRole('button', { name: 'Cancel' }).click()
  })

  await test.step('Usernames & passwords: usernames listed, passwords never shown', async () => {
    await page.getByRole('radio', { name: 'Usernames & passwords' }).click()
    await expect(page.getByText('no one can read them, not even the Super Admin', { exact: false })).toBeVisible()
    await expect(page.getByText('admin.avadi@demo.local', { exact: true })).toBeVisible()
    await expect(page.getByText('saidapet.sales15@demo.local', { exact: true })).toBeVisible()
    const list = await (await page.request.get('/api/v1/users/logins', h)).text()
    expect(list).not.toMatch(/password/i)
  })
})

test('a branch admin works only in their branch and cannot create accounts or change admins', async ({ page, problems }) => {
  void problems
  test.setTimeout(90_000)
  const authed = token(page)
  await signIn(page, 'admin.avadi@demo.local')
  const h = { headers: { authorization: (await authed).headers().authorization } }

  await test.step('no branch switcher, and everything stays in Avadi', async () => {
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Branch' })).toHaveCount(0)
    const users = (await (await page.request.get('/api/v1/users', h)).json()).data as { branchId?: { name: string } }[]
    expect(users.length).toBe(10) // admin, sales admin, 6 sales staff, technician, support staff
    expect(users.every((u) => u.branchId?.name === 'Avadi')).toBe(true)
    const avadi = ((await (await page.request.get('/api/v1/branches', h)).json()).data as { id: string; name: string }[])
    expect(avadi.map((b) => b.name)).toEqual(['Avadi'])
    const leads = (await (await page.request.get('/api/v1/leads?limit=200', h)).json()).data as { branchId?: string | { id: string } }[]
    expect(leads.length).toBeGreaterThan(0)
    expect(leads.every((l) => !l.branchId || (typeof l.branchId === 'string' ? l.branchId : l.branchId.id) === avadi[0].id)).toBe(true)
  })

  await test.step('Team shows the branch; admins are locked; only the Super Admin creates accounts', async () => {
    await page.goto('/team')
    await expect(page.getByText('The people of your branch', { exact: false })).toBeVisible()
    await expect(page.getByText('10 members')).toBeVisible()
    await expect(page.getByTitle('Only the Super Admin manages admins').first()).toBeVisible()
    await expect(page.getByRole('button', { name: 'Add member' })).toHaveCount(0)
    const me = (await (await page.request.get('/api/v1/auth/me', h)).json()).data as { permissions: string[] }
    expect(me.permissions).not.toContain('team.create')
    const add = await page.request.post('/api/v1/users', { ...h, data: { name: 'Not Allowed', email: `na${Date.now()}@example.com`, roleId: '0'.repeat(24) } })
    expect(add.status()).toBe(403)
  })

  await test.step('My branch shows only Avadi', async () => {
    await page.getByRole('radio', { name: 'My branch' }).click()
    await expect(page.getByRole('heading', { name: 'Avadi' })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Guindy' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Add admin' })).toHaveCount(0)
  })
})
