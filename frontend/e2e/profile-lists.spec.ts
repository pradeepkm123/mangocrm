import type { Page } from '@playwright/test'
import { test, expect, signIn, PASSWORD } from './fixtures'

/**
 * Profile: the company in the details, the lists everyone picks from (Edit opens "Settings lists"
 * for admins), and Issue / Job types — anyone who creates services adds a missing one, only an
 * admin removes one, and a technician only sees them.
 */
type Lists = { leadSources: string[]; interests: string[]; callReasons: string[] }
type Config = { issueTypes: string[]; jobTypes: string[] }

const stamp = () => Date.now().toString(36).slice(-5)

/** Signs in, opens Profile and returns GET helpers that carry the page's own token. */
async function profileAs(page: Page, email: string) {
  const authed = page.waitForRequest((r) => r.url().includes('/api/v1/') && !!r.headers().authorization)
  await signIn(page, email)
  const h = { headers: { authorization: (await authed).headers().authorization } }
  await page.goto('/profile')
  await expect(page.getByRole('heading', { name: 'Profile', exact: true })).toBeVisible()
  const get = async <T,>(url: string) => (await (await page.request.get(url, h)).json()).data as T
  return { h, get }
}

/** An admin token for clean-up through the API, whatever the test did in the page. */
async function adminHeaders(page: Page) {
  const res = await page.request.post('/api/v1/auth/login', { data: { email: 'admin@demo.local', password: PASSWORD } })
  return { headers: { authorization: `Bearer ${(await res.json()).data.accessToken}` } }
}

test('an admin edits the settings lists, and adds and removes issue and job types that the new-service form offers', async ({ page, problems }) => {
  void problems
  test.setTimeout(120_000)
  const { h, get } = await profileAs(page, 'admin@demo.local')
  const org = await get<{ name: string }>('/api/v1/settings/organization')
  const before = await get<Lists>('/api/v1/settings/lists')
  const id = stamp()
  const source = `Trade expo ${id}`
  const issue = `Lift intercom fault ${id}`
  const job = `Solar fence fitting ${id}`
  try {
    await test.step('the details name the company', async () => {
      await expect(page.getByText(`· ${org.name}`)).toBeVisible()
      await expect(page.getByText('Company', { exact: true })).toBeVisible()
    })

    await test.step('Edit opens Settings lists; a new lead source is saved and shown', async () => {
      await expect(page.getByRole('heading', { name: 'Lead sources, interests & call reasons' })).toBeVisible()
      await expect(page.getByText('Only admins and staff given “Settings lists” can change them.', { exact: false })).toBeVisible()
      await page.getByRole('button', { name: 'Edit', exact: true }).click()
      const dialog = page.getByRole('dialog', { name: 'Settings lists' })
      await expect(dialog).toBeVisible()
      await dialog.getByRole('textbox', { name: 'Add to Lead sources' }).fill(source)
      await dialog.getByRole('button', { name: 'Add' }).first().click()
      await expect(dialog.getByRole('button', { name: `Remove ${source}` })).toBeVisible()
      const saved = page.waitForResponse((r) => r.url().endsWith('/api/v1/settings/lists') && r.request().method() === 'PUT' && r.ok())
      await dialog.getByRole('button', { name: 'Save' }).click()
      await saved
      await expect(dialog).toBeHidden()
      await expect(page.getByText(source, { exact: true })).toBeVisible()
      expect((await get<Lists>('/api/v1/settings/lists')).leadSources).toContain(source)
    })

    await test.step('an issue type is added tidied, refused twice, and offered on a new service', async () => {
      const box = page.getByRole('textbox', { name: 'Add issue type' })
      await box.fill('installation')
      await expect(page.getByRole('alert').filter({ hasText: 'Already in the list' })).toBeVisible()
      await box.fill(`  ${issue.replace(' fault', '   fault')} `)
      const added = page.waitForResponse((r) => r.url().endsWith('/api/v1/service-config/types/issue') && r.request().method() === 'POST')
      await box.press('Enter')
      expect((await added).status()).toBe(201)
      const list = page.getByRole('list', { name: 'Issue types' })
      await expect(list.getByText(issue, { exact: true })).toBeVisible()
      await expect(box).toHaveValue('')
      expect((await get<Config>('/api/v1/service-config')).issueTypes).toContain(issue)

      await page.goto('/services')
      await page.getByRole('button', { name: 'New service' }).click()
      const form = page.getByRole('dialog', { name: 'New service' })
      await expect(form.getByRole('group', { name: /Issue type/ }).getByRole('button', { name: issue, exact: true })).toBeVisible()
      await form.getByRole('button', { name: 'Cancel' }).click()
      await page.goto('/profile')
    })

    await test.step('a job type is added and offered on a new job; both are removed after confirming', async () => {
      await page.getByRole('textbox', { name: 'Add job type' }).fill(job)
      await page.getByRole('textbox', { name: 'Add job type' }).press('Enter')
      await expect(page.getByRole('list', { name: 'Job types' }).getByText(job, { exact: true })).toBeVisible()

      await page.goto('/services')
      await page.getByRole('button', { name: 'New job' }).click()
      const form = page.getByRole('dialog', { name: 'New job' })
      await expect(form.getByRole('group', { name: /Job type/ }).getByRole('button', { name: job, exact: true })).toBeVisible()
      await form.getByRole('button', { name: 'Cancel' }).click()
      await page.goto('/profile')

      for (const [name, kind] of [[issue, 'issue'], [job, 'job']] as const) {
        await page.getByRole('button', { name: `Remove ${name}` }).click()
        const confirm = page.getByRole('dialog', { name: `Remove “${name}”?` })
        await expect(confirm).toContainText('keep it')
        const gone = page.waitForResponse((r) => r.url().includes(`/api/v1/service-config/types/${kind}?name=`) && r.request().method() === 'DELETE' && r.ok())
        await confirm.getByRole('button', { name: 'Remove' }).click()
        await gone
        await expect(page.getByText(name, { exact: true })).toHaveCount(0)
      }
      const cfg = await get<Config>('/api/v1/service-config')
      expect(cfg.issueTypes).not.toContain(issue)
      expect(cfg.jobTypes).not.toContain(job)
    })
  } finally {
    await page.request.put('/api/v1/settings/lists', { ...h, data: { leadSources: before.leadSources, interests: before.interests, callReasons: before.callReasons } })
    for (const [kind, name] of [['issue', issue], ['job', job]]) await page.request.delete(`/api/v1/service-config/types/${kind}?name=${encodeURIComponent(name)}`, h)
  }
})

test('a support executive adds a missing job type but cannot remove one or edit the lists', async ({ page, problems }) => {
  void problems
  test.setTimeout(90_000)
  const { h, get } = await profileAs(page, 'support@demo.local')
  const job = `Pole camera mounting ${stamp()}`
  try {
    await expect(page.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0)
    await expect(page.getByRole('list', { name: 'Issue types' }).getByRole('listitem').first()).toBeVisible()
    await expect(page.getByRole('button', { name: /^Remove / })).toHaveCount(0)

    await page.getByRole('textbox', { name: 'Add job type' }).fill(job)
    await page.getByRole('textbox', { name: 'Add job type' }).press('Enter')
    await expect(page.getByRole('list', { name: 'Job types' }).getByText(job, { exact: true })).toBeVisible()
    expect((await get<Config>('/api/v1/service-config')).jobTypes).toContain(job)
    // The API refuses a removal from someone without Organization settings.
    expect((await page.request.delete(`/api/v1/service-config/types/job?name=${encodeURIComponent(job)}`, h)).status()).toBe(403)
  } finally {
    const admin = await adminHeaders(page)
    await page.request.delete(`/api/v1/service-config/types/job?name=${encodeURIComponent(job)}`, admin)
  }
})

test('a technician sees the lists and types but cannot add, remove or edit them', async ({ page, problems }) => {
  void problems
  const { h } = await profileAs(page, 'tech@demo.local')
  await expect(page.getByRole('heading', { name: 'Lead sources, interests & call reasons' })).toBeVisible()
  await expect(page.getByRole('list', { name: 'Issue types' }).getByRole('listitem').first()).toBeVisible()
  await expect(page.getByRole('list', { name: 'Job types' }).getByRole('listitem').first()).toBeVisible()
  await expect(page.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0)
  await expect(page.getByRole('textbox', { name: 'Add issue type' })).toHaveCount(0)
  await expect(page.getByRole('textbox', { name: 'Add job type' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: /^Remove / })).toHaveCount(0)
  expect((await page.request.post('/api/v1/service-config/types/issue', { ...h, data: { name: 'Tech idea' } })).status()).toBe(403)
})
