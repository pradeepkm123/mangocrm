import type { Page, Request } from '@playwright/test'
import { test, expect, signIn } from './fixtures'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const path = (href: string) => new URL(href).pathname
const isCaseList = (r: { url(): string; request(): Request }) => path(r.url()) === '/api/v1/warranty/cases' && r.request().method() === 'GET'

/** Opens "New case", picks the first customer the search offers, and fills the product. Returns the dialog. */
async function startCase(page: Page, item: string) {
  await page.getByRole('button', { name: 'New case' }).click()
  const dialog = page.getByRole('dialog', { name: 'New warranty / service case' })
  const pick = page.waitForResponse((r) => path(r.url()) === '/api/v1/customers/pick' && r.ok())
  await dialog.getByLabel('Search customer').click()
  const first = (await (await pick).json()).data[0] as { name: string }
  await dialog.getByRole('button', { name: new RegExp(`^${esc(first.name)}`) }).first().click()
  await dialog.getByLabel('Item', { exact: true }).fill(item)
  return dialog
}

/** Creates the case and lands on its page; returns the created case. */
async function createCase(page: Page, dialog: ReturnType<Page['getByRole']>) {
  const created = page.waitForResponse((r) => path(r.url()) === '/api/v1/warranty/cases' && r.request().method() === 'POST')
  await dialog.getByRole('button', { name: 'Create case' }).click()
  const res = await created
  expect(res.status()).toBe(201)
  const c = (await res.json()).data as { id: string; caseNo: number }
  await page.waitForURL(`**/warranty/${c.id}`)
  return c
}

test('filters warranty cases in the filter panel and shows work and material status on the cards', async ({ page, problems }) => {
  void problems
  await signIn(page, 'admin@demo.local')
  const first = page.waitForResponse(isCaseList)
  await page.goto('/warranty')
  await first
  // Off site: the vendor and where the material is; seeded UPS went to its vendor by lorry.
  await expect(page.getByRole('link', { name: /Online UPS 2 kVA/ })).toContainText('PowerLine UPS Services · With vendor')

  await page.getByRole('button', { name: 'Filter' }).click()
  const panel = page.getByRole('region', { name: 'Filter cases' })
  await panel.getByLabel('Type').selectOption('Repair')
  await panel.getByLabel('Handled').selectOption('onsite')
  const filtered = page.waitForResponse((r) => isCaseList(r) && new URL(r.url()).searchParams.get('kind') === 'Repair' && new URL(r.url()).searchParams.get('handling') === 'onsite')
  await panel.getByRole('button', { name: 'Apply filter' }).click()
  const rows = (await (await filtered).json()).data as { item: string; kind: string; handling: string }[]
  expect(rows.length).toBeGreaterThan(0)
  expect(rows.every((r) => r.kind === 'Repair' && r.handling === 'onsite')).toBe(true)
  await expect(panel).toBeHidden()
  const cards = page.locator('a[href^="/warranty/"]')
  await expect(cards).toHaveCount(rows.length)
  for (const card of await cards.all()) await expect(card).toContainText(/On site · .+ · (Not started|Started|Done)/)
  await expect(page.getByRole('button', { name: 'Filter · 2' })).toBeVisible()

  // Transport: cases with no movement recorded, then clear everything.
  await page.getByRole('button', { name: 'Filter · 2' }).click()
  await panel.getByLabel('Transport').selectOption('none')
  const none = page.waitForResponse((r) => isCaseList(r) && new URL(r.url()).searchParams.get('leg') === 'none')
  await panel.getByRole('button', { name: 'Apply filter' }).click()
  await none
  await page.getByRole('button', { name: 'Filter · 3' }).click()
  await panel.getByRole('button', { name: 'Clear' }).click()
  // Back to every open case (served from the first, unfiltered list).
  await expect(page.getByRole('button', { name: 'Filter', exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: /Online UPS 2 kVA/ })).toBeVisible()
})

test('sends a new case to the vendor by transport with a photo, and pays the vendor from a bank account', async ({ page, problems }) => {
  void problems
  await signIn(page, 'admin@demo.local')
  await page.goto('/warranty')
  const item = `E2E UPS ${Date.now().toString(36)}`
  const dialog = await startCase(page, item)
  await dialog.getByRole('radio', { name: 'W&S vendor (off site)' }).click()
  await dialog.getByLabel('Search W&S vendor').click()
  await dialog.getByRole('button', { name: /^PowerLine UPS Services/ }).click()
  const c = await createCase(page, dialog)

  // + Sent to vendor: by transport with LR, vehicle, details and a photo; it also moves the case.
  await page.getByRole('button', { name: 'Sent to vendor' }).click()
  const leg = page.getByRole('dialog', { name: 'Sent to vendor' })
  await expect(leg).toContainText(`W&S #${c.caseNo} · ${item}`)
  await expect(leg.getByRole('radio', { name: 'By transport' })).toHaveAttribute('aria-checked', 'true')
  await leg.getByLabel('Transport / courier name').fill('VRL Logistics')
  await leg.getByLabel('Tracking / LR number').fill('LR E2E-1')
  await leg.getByLabel('Vehicle number (optional)').fill('tn 01 ab 1234')
  await leg.getByLabel('Details (optional)').fill('1 box, 12 kg')
  const uploaded = page.waitForResponse((r) => path(r.url()) === '/api/v1/files' && r.request().method() === 'POST')
  await leg.locator('input[type="file"]').setInputFiles({ name: 'lr.png', mimeType: 'image/png', buffer: PNG })
  expect((await uploaded).status()).toBe(201)
  await expect(leg.getByRole('checkbox', { name: 'Also mark the case “With vendor”' })).toBeChecked()
  const sent = page.waitForResponse((r) => path(r.url()) === `/api/v1/warranty/cases/${c.id}/transport` && r.request().method() === 'POST')
  await leg.getByRole('button', { name: 'Save' }).click()
  const sentRes = await sent
  expect(sentRes.status()).toBe(201)
  expect(sentRes.request().postDataJSON()).toMatchObject({ leg: 'to_partner', mode: 'courier', courier: 'VRL Logistics', docket: 'LR E2E-1', vehicle: 'TN 01 AB 1234', note: '1 box, 12 kg', photoId: expect.any(String), moveStatus: true })
  expect((await sentRes.json()).data.status).toBe('With partner')
  const entry = page.getByRole('listitem').filter({ hasText: 'Sent to vendor · by transport' })
  await expect(entry).toContainText('Transport: VRL Logistics · Tracking / LR no.: LR E2E-1 · Vehicle: TN 01 AB 1234')
  await expect(entry.getByRole('img', { name: 'Photo: Sent to vendor' })).toBeVisible()
  await expect(page.getByRole('radio', { name: 'With vendor' })).toHaveAttribute('aria-checked', 'true')

  // Pay vendor: bank, from the default bank account, with the UTR as the note.
  await page.getByRole('button', { name: 'Pay vendor' }).click()
  const pay = page.getByRole('dialog', { name: 'Pay vendor' })
  await expect(pay).toContainText(`W&S #${c.caseNo} · ${item} · PowerLine UPS Services`)
  await pay.getByLabel('Amount ₹').fill('250')
  await expect(pay.getByRole('radio', { name: 'Bank' })).toHaveAttribute('aria-checked', 'true')
  const account = await pay.getByLabel('Account').locator('option:checked').textContent()
  await pay.getByLabel('Note').fill('UTR E2E 5521')
  const paid = page.waitForResponse((r) => path(r.url()).startsWith('/api/v1/warranty/partners/') && r.request().method() === 'POST')
  await pay.getByRole('button', { name: 'Save' }).click()
  const paidRes = await paid
  expect(paidRes.status()).toBe(201)
  expect(paidRes.request().postDataJSON()).toMatchObject({ amount: 250, mode: 'Bank transfer', caseId: c.id, accountId: expect.any(String), note: 'UTR E2E 5521' })
  await expect(pay).toBeHidden()
  await expect(page.getByText('Paid to vendor').locator('..')).toContainText('₹250')
  await expect(page.getByText(new RegExp(`To vendor · Bank · ${esc((account || '').replace(' (default)', ''))}`))).toBeVisible()
})

test('moves an on-site case with the engineer’s work status', async ({ page, problems }) => {
  void problems
  await signIn(page, 'admin@demo.local')
  await page.goto('/warranty')
  const dialog = await startCase(page, `E2E SMPS ${Date.now().toString(36)}`)
  await dialog.getByRole('radio', { name: 'Service', exact: true }).click()
  await dialog.getByRole('radio', { name: 'Our engineer (on site)' }).click()
  const engineer = dialog.getByLabel('Service engineer taking care')
  // Every engineer comes with today's availability.
  const options = (await engineer.locator('option').allTextContents()).slice(1)
  expect(options.length).toBeGreaterThan(0)
  for (const o of options) expect(o).toMatch(/ — (Free now|Busy · \d+ open jobs?|On leave( \(\w+ half\))? ?(today)?|Week-off today|Not checked in yet|Checked out today|On permission till \d\d:\d\d|Permission \d\d:\d\d–\d\d:\d\d)$/)
  await engineer.selectOption({ index: 1 })
  const c = await createCase(page, dialog)

  const work = page.getByRole('radiogroup', { name: 'Work' })
  await expect(work.getByRole('radio', { name: 'Not started' })).toHaveAttribute('aria-checked', 'true')
  const started = page.waitForResponse((r) => path(r.url()) === `/api/v1/warranty/cases/${c.id}` && r.request().method() === 'PATCH')
  await work.getByRole('radio', { name: 'Started', exact: true }).click()
  const s = await started
  expect(s.request().postDataJSON()).toEqual({ workStatus: 'started' })
  expect((await s.json()).data).toMatchObject({ status: 'In repair', workStatus: 'started' })
  await expect(work.getByRole('radio', { name: 'Started', exact: true })).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByText('In progress', { exact: true }).first()).toBeVisible()
  const done = page.waitForResponse((r) => path(r.url()) === `/api/v1/warranty/cases/${c.id}` && r.request().method() === 'PATCH')
  await work.getByRole('radio', { name: 'Done' }).click()
  expect((await (await done).json()).data).toMatchObject({ status: 'Awaiting customer', workStatus: 'done' })
  await expect(page.getByText(/^Service · Handled on site · Engineer: .+ · Work started · Free for customer$/)).toBeVisible()
})

test('project chat shows the team with Mute, and the report names roles', async ({ page, problems }) => {
  void problems
  await signIn(page, 'admin@demo.local')
  await page.setViewportSize({ width: 1400, height: 900 })
  const list = page.waitForResponse((r) => path(r.url()) === '/api/v1/projects' && r.ok())
  await page.goto('/projects')
  const rows = (await (await list).json()).data as { id: string; team: unknown[] }[]
  const p = rows.find((r) => r.team.length > 1) || rows[0]
  await page.goto(`/projects/${p.id}`)
  await expect(page.getByRole('heading', { name: /^Project team · \d+ (person|people)$/ })).toBeVisible()
  await page.getByRole('button', { name: 'Participants' }).click()
  const sheet = page.getByRole('dialog')
  const muted = page.waitForResponse((r) => /\/api\/v1\/chats\/[^/]+\/mute$/.test(path(r.url())))
  await sheet.getByRole('button', { name: 'Mute' }).click()
  expect((await (await muted).json()).data.muted).toBe(true)
  const back = page.waitForResponse((r) => /\/api\/v1\/chats\/[^/]+\/mute$/.test(path(r.url())))
  await sheet.getByRole('button', { name: 'Turn notifications on' }).click()
  expect((await (await back).json()).data.muted).toBe(false)
  await page.keyboard.press('Escape')

  await page.goto(`/projects/${p.id}/report`)
  await expect(page.getByText('Team', { exact: true }).locator('..')).toContainText(/\w \([^)]+\)/)
})
