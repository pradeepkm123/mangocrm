import type { Page } from '@playwright/test'
import { test, expect, signIn } from './fixtures'

/**
 * The branch hierarchy: the Super Admin runs Avadi, Guindy and Saidapet in Chennai and Bhubaneswar
 * and Kolkata in the east, each with its own Admin staff and 6, 10, 15, 5 and 8 sales staff; every
 * person signs in with their own username. A branch admin works only in their branch, on the Super
 * Admin's screens, and cannot add or change admins.
 */
const BRANCH_SALES = [['Avadi', 6], ['Guindy', 10], ['Saidapet', 15], ['Bhubaneswar', 5], ['Kolkata', 8]] as const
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
  expect(BRANCH_SALES.map(([name]) => sales(name))).toEqual(BRANCH_SALES.map(([, n]) => n))

  await page.goto('/team')
  await expect(page.getByRole('heading', { name: 'Team', exact: true })).toBeVisible()
  await expect(page.getByText('You run every branch', { exact: false })).toBeVisible()

  await test.step('Branches: one card per branch, each with its admin and staff counts', async () => {
    await page.getByRole('radio', { name: 'Branches' }).click()
    await expect(page.getByText('Runs every branch', { exact: false })).toBeVisible()
    for (const [name, n] of BRANCH_SALES) {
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
    await expect(dialog.getByRole('combobox', { name: 'Role', exact: true })).toHaveValue('Admin staff')
    await expect(dialog.getByLabel('Branch they run')).toHaveValue(await dialog.getByRole('option', { name: 'Guindy' }).getAttribute('value') as string)
    await dialog.getByRole('button', { name: 'Cancel' }).click()
  })

  await test.step('Usernames & passwords: usernames listed, passwords never shown', async () => {
    await page.getByRole('radio', { name: 'Usernames & passwords' }).click()
    await expect(page.getByText('no one can read them, not even the Super Admin', { exact: false })).toBeVisible()
    await expect(page.getByText('admin.avadi@demo.local', { exact: true })).toBeVisible()
    await expect(page.getByText('saidapet.sales15@demo.local', { exact: true })).toBeVisible()
    await expect(page.getByText('admin.bhubaneswar@demo.local', { exact: true })).toBeVisible()
    await expect(page.getByText('admin.kolkata@demo.local', { exact: true })).toBeVisible()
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
    await expect(page.getByRole('button', { name: 'Branch', exact: true })).toHaveCount(0)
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

test('the Kolkata head works on the Super Admin screens, with only Kolkata in them', async ({ page, problems }) => {
  void problems
  test.setTimeout(90_000)
  const authed = token(page)
  await signIn(page, 'admin.kolkata@demo.local')
  const h = { headers: { authorization: (await authed).headers().authorization } }
  const get = async <T,>(path: string) => ((await (await page.request.get(`/api/v1${path}`, h)).json()).data as T)

  await test.step('the Super Admin menu, without the company-wide pages', async () => {
    for (const to of ['/dashboard', '/leads', '/customers', '/services', '/billing', '/payments', '/reports', '/team', '/attendance', '/projects']) {
      await expect(page.locator(`nav a[href="${to}"]`).first()).toBeAttached()
    }
    for (const to of ['/settings', '/audit', '/birthday-automation']) await expect(page.locator(`nav a[href="${to}"]`)).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Branch', exact: true })).toHaveCount(0) // no switcher: held to Kolkata
  })

  await test.step('people, leads and customers are Kolkata’s', async () => {
    expect((await get<{ name: string }[]>('/branches')).map((b) => b.name)).toEqual(['Kolkata'])
    const users = await get<{ branchId?: { name: string } }[]>('/users')
    expect(users.length).toBe(12) // admin, sales admin, 8 sales staff, technician, support staff
    expect(users.every((u) => u.branchId?.name === 'Kolkata')).toBe(true)
    const custs = await get<{ branchId?: string | { id: string } | null; city?: string; state?: string }[]>('/customers?limit=200')
    const own = custs.filter((c) => c.branchId)
    expect(own.length).toBeGreaterThan(0)
    expect(own.every((c) => c.city === 'Kolkata' && c.state === 'West Bengal')).toBe(true)
    const leads = await get<{ location?: string }[]>('/leads?limit=200')
    expect(leads.some((l) => l.location?.endsWith(', Kolkata'))).toBe(true)
  })

  await test.step('the Dashboard is the Super Admin’s, for the branch', async () => {
    await page.goto('/dashboard')
    for (const name of ['Business overview', 'Lead pipeline by stage', 'Team performance', 'Service desk']) {
      await expect(page.getByRole('heading', { name, exact: true }).first()).toBeVisible()
    }
  })
})
