import { test, expect, signIn } from './fixtures'
import type { Page, Response } from '@playwright/test'

/**
 * WhatsApp: who handles a chat (main person + helpers, who can see it), sending a template from the
 * list with this month's CRM limit, a new template started from a ready-made one with a photo at the
 * top, and a campaign's results (chart, filter tabs, chat links).
 *
 * The demo numbers are samples that can never send, and the demo has no campaigns (a campaign needs
 * a connected number). So the template-send and campaign-results tests give the browser a connected
 * number, approved templates and one finished campaign through mocked responses; the server side of
 * those flows is covered by the backend tests. Everything else is the real API.
 */

type Named = { id: string; name?: string }
type Thread = { id: string; title: string; assignee: Named | null; helpers?: Named[] }
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
const PHOTO_URL = `data:image/png;base64,${PNG.toString('base64')}`
const path = (url: string) => new URL(url).pathname
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const isThreads = (r: Response) => path(r.url()) === '/api/v1/whatsapp/threads' && r.ok()

/** A chat that already has a main person and at least one helper (from the demo data, read from the API). */
async function teamChat(page: Page) {
  const res = page.waitForResponse(isThreads)
  await page.goto('/whatsapp?tab=all')
  const rows: Thread[] = (await (await res).json()).data
  const t = rows.find((x) => x.assignee && x.helpers?.length)
  expect(t, 'a demo chat handled by more than one person').toBeTruthy()
  return t!
}

test('Who handles a chat: main person and helpers, who can see it, saved and undone through the API', async ({ page, problems }) => {
  void problems
  await signIn(page, 'admin@demo.local')
  const t = await teamChat(page)
  const names = [t.assignee!, ...t.helpers!].map((h) => h.name || 'Someone')
  const ids = [t.assignee!.id, ...t.helpers!.map((h) => h.id)]
  await page.goto(`/whatsapp?t=${t.id}`)
  const button = page.getByRole('button', { name: /^Who handles this chat:/ })
  await expect(button).toHaveAttribute('aria-label', `Who handles this chat: ${names.join(', ')}`)
  await expect(button).toContainText(`+${t.helpers!.length}`)

  await button.click()
  const dialog = page.getByRole('dialog', { name: 'Who handles this chat?' })
  const handling = dialog.getByRole('region', { name: 'People handling this chat' }).getByRole('listitem')
  await expect(handling).toHaveCount(ids.length)
  await expect(handling.first()).toContainText(names[0])
  await expect(handling.first()).toContainText('Main')
  for (const n of names.slice(1)) await expect(dialog.getByRole('button', { name: `Make ${n} the main person` })).toBeVisible()
  const viewers = dialog.getByTestId('chat-viewers')
  await expect(dialog).toContainText('Who can see this chat now')
  await expect(viewers.getByRole('listitem').filter({ hasText: names[0] })).toContainText('Main')

  // Add someone else: the list says who will see it after saving; Save sends everyone, main person first.
  const free = dialog
    .getByRole('region', { name: 'Pick people' })
    .getByRole('listitem')
    .filter({ has: page.locator('input[type=checkbox]:not(:checked):not(:disabled)') })
    .filter({ hasNotText: '(you)' })
    .first()
  const added = (await free.locator('span.font-semibold').first().innerText()).trim()
  await free.locator('input[type=checkbox]').check()
  await expect(dialog).toContainText('Who can see this chat after saving')
  await expect(viewers.getByRole('listitem').filter({ hasText: added })).toContainText('Helping')
  const patched = () => page.waitForResponse((r) => path(r.url()) === `/api/v1/whatsapp/threads/${t.id}` && r.request().method() === 'PATCH')
  const saved = patched()
  await dialog.getByRole('button', { name: 'Save' }).click()
  const res = await saved
  expect(res.ok()).toBe(true)
  expect(res.request().postDataJSON()).toEqual({ handlerIds: [...ids, expect.any(String)] })
  const after: Thread = (await res.json()).data
  expect(after.helpers!.map((h) => h.name)).toContain(added)
  await expect(button).toContainText(`+${ids.length}`)
  await expect(page.getByText(new RegExp(`added ${escapeRe(added)} to the chat`)).first()).toBeVisible()

  // Undo: remove the person again.
  await button.click()
  await dialog.getByRole('button', { name: `Remove ${added}` }).click()
  const undone = patched()
  await dialog.getByRole('button', { name: 'Save' }).click()
  expect((await undone).request().postDataJSON()).toEqual({ handlerIds: ids })
  await expect(button).toContainText(`+${t.helpers!.length}`)

  // The contact details list everyone handling the chat, the main person first.
  await page.getByRole('button', { name: 'More chat actions' }).click()
  await page.getByRole('menuitem', { name: 'Contact details' }).click()
  await expect(page.getByRole('dialog')).toContainText(`${names[0]} (main), ${names.slice(1).join(', ')}`)
})

test('Send a template: approved templates with this month’s limit, then blanks, photo and live preview', async ({ page, problems }) => {
  void problems
  await signIn(page, 'admin@demo.local')
  const t = await teamChat(page)
  // A connected number and a chat on it (the demo numbers are samples), and two approved templates.
  await page.route((u) => path(u.href) === '/api/v1/whatsapp/status', async (route) => {
    const r = await route.fetch()
    const j = await r.json()
    j.data.configured = true
    await route.fulfill({ response: r, json: j })
  })
  await page.route((u) => path(u.href) === `/api/v1/whatsapp/threads/${t.id}`, async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    const r = await route.fetch()
    const j = await r.json()
    j.data.thread.sample = false
    await route.fulfill({ response: r, json: j })
  })
  const items = [
    { id: 'tp1', wabaId: 'w', name: 'festival_offer', language: 'en', category: 'MARKETING', status: 'APPROVED', header: { format: 'IMAGE', fileId: 'f1' }, headerFile: { id: 'f1', name: 'offer.png', mime: 'image/png', size: PNG.length, url: PHOTO_URL }, body: 'Hello {{1}}, {{2}} off on CCTV kits this week.', examples: ['Ravi', '15%'], paramCount: 2, headerParamCount: 0, buttons: [] },
    { id: 'tp2', wabaId: 'w', name: 'engineer_visit', language: 'en', category: 'UTILITY', status: 'APPROVED', body: 'Hello {{1}}, our engineer visits on {{2}}.', examples: ['Suresh', '12 Dec'], paramCount: 2, headerParamCount: 0, buttons: [] },
  ]
  await page.route(
    (u) => path(u.href) === '/api/v1/whatsapp/templates' && u.searchParams.get('status') === 'approved',
    (route) => route.fulfill({ json: { data: { items, counts: { APPROVED: 2 }, syncErrors: [] } } }),
  )
  let sentBody: unknown = null
  await page.route((u) => path(u.href) === `/api/v1/whatsapp/threads/${t.id}/messages`, async (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    sentBody = route.request().postDataJSON()
    await route.fulfill({ status: 201, json: { data: { id: 'm1', type: 'template', status: 'sent' } } })
  })
  const limits = page.waitForResponse((r) => path(r.url()) === '/api/v1/whatsapp/limits' && r.ok())
  await page.goto(`/whatsapp?t=${t.id}`)
  await page.getByRole('button', { name: 'Template', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Send a template' })
  const left = (await (await limits).json()).data.template.left as number
  await expect(dialog.getByTestId('template-left')).toContainText(`${left.toLocaleString('en-IN')} template message`)
  await expect(dialog.getByTestId('template-left')).toContainText('left in this month’s CRM limit')
  await expect(dialog.getByRole('button', { name: 'Check Meta for new approvals' })).toBeEnabled()
  await expect(dialog.getByRole('link', { name: 'New template' })).toHaveAttribute('href', '/whatsapp/templates')
  const list = dialog.getByRole('list', { name: 'Approved templates' }).getByRole('listitem')
  await expect(list).toHaveCount(2)
  await expect(list.first()).toContainText('marketing')
  await expect(list.first()).toContainText('photo')
  await expect(list.nth(1)).toContainText('utility')

  await list.first().getByRole('button').click()
  const fill = page.getByRole('dialog', { name: 'festival_offer' })
  await expect(fill.getByRole('img', { name: 'Photo at the top of the message' })).toHaveAttribute('src', PHOTO_URL)
  await fill.getByLabel('Blank {{1}}', { exact: true }).fill('Meena')
  await fill.getByLabel('Blank {{2}}', { exact: true }).fill('20%')
  await expect(fill).toContainText('Hello Meena, 20% off on CCTV kits this week.')
  // Back to the list and in again keeps working.
  await fill.getByRole('button', { name: 'All templates' }).click()
  await expect(dialog.getByRole('list', { name: 'Approved templates' })).toBeVisible()
  await list.first().getByRole('button').click()
  await fill.getByLabel('Blank {{1}}', { exact: true }).fill('Meena')
  await fill.getByLabel('Blank {{2}}', { exact: true }).fill('20%')
  await fill.getByRole('button', { name: 'Send template' }).click()
  await expect(page.getByText('Template sent')).toBeVisible()
  // The template's own photo is used, so no other photo is sent.
  expect(sentBody).toEqual({ template: { templateId: 'tp1', params: ['Meena', '20%'], headerParams: [] } })
})

test('New template: start from a ready-made one, a photo at the top, saved as a draft with the photo', async ({ page, problems }) => {
  void problems
  await signIn(page, 'admin@demo.local')
  // The page asks for the ready-made templates too once it knows this user manages templates.
  const res = page.waitForResponse((r) => {
    const u = new URL(r.url())
    return u.pathname === '/api/v1/whatsapp/templates' && u.searchParams.get('library') === '1' && r.request().method() === 'GET' && r.ok()
  })
  await page.goto('/whatsapp/templates')
  const all: { name: string; category: string; readyMade?: boolean; body: string }[] = (await (await res).json()).data.items
  const ready = all.filter((x) => x.readyMade && x.category === 'MARKETING')
  expect(ready.length).toBeGreaterThan(0)

  await page.getByRole('button', { name: 'New marketing template' }).click()
  const dialog = page.getByRole('dialog', { name: 'New template' })
  const chips = dialog.getByLabel('Ready-made templates').getByRole('button')
  await expect(chips).toHaveCount(ready.length)
  await chips.first().click()
  const name = await dialog.getByLabel('Name', { exact: true }).inputValue()
  expect(name.startsWith(ready[0].name)).toBe(true)
  expect(all.some((x) => x.name === name)).toBe(false) // a free name, not the ready-made one's
  await expect(dialog.getByLabel('Message', { exact: true })).toHaveValue(ready[0].body)

  await dialog.getByRole('radio', { name: 'Photo' }).click()
  await expect(dialog.getByRole('button', { name: 'Save draft' })).toBeDisabled() // no photo yet
  await dialog.locator('input[type=file]').setInputFiles({ name: 'offer.png', mimeType: 'image/png', buffer: PNG })
  await expect(dialog.getByRole('img', { name: 'Photo at the top of the message' })).toBeVisible()
  const created = page.waitForResponse((r) => path(r.url()) === '/api/v1/whatsapp/templates' && r.request().method() === 'POST')
  await dialog.getByRole('button', { name: 'Save draft' }).click()
  const c = await created
  expect(c.status()).toBe(201)
  const body = c.request().postDataJSON() as { name: string; headerFormat: string; headerFileId?: string; submit: boolean }
  expect(body).toMatchObject({ name, headerFormat: 'IMAGE', submit: false })
  expect(body.headerFileId).toBeTruthy()
  expect((await c.json()).data.header).toMatchObject({ format: 'IMAGE', fileId: body.headerFileId })
  await expect(page.getByText('Draft saved')).toBeVisible()

  // The draft card shows the photo; delete it again.
  const del = page.getByRole('button', { name: `Delete ${name}`, exact: true })
  const card = del.locator('xpath=ancestor::div[contains(@class,"rounded-2xl")][1]')
  await expect(card).toContainText(name)
  await expect(card.getByRole('img', { name: 'Photo at the top of the message' })).toBeVisible()
  await del.click()
  await page.getByRole('dialog', { name: `Delete ${name}?` }).getByRole('button', { name: 'Delete' }).click()
  await expect(page.getByText('Template deleted')).toBeVisible()
  await expect(del).toHaveCount(0)
})

test('Campaign results: chart parts from the counts, filter tabs ask the API, and each person links to their chat', async ({ page, problems }) => {
  void problems
  await signIn(page, 'admin@demo.local')
  const stats = { total: 120, queued: 0, sent: 112, delivered: 104, read: 71, replied: 23, noReply: 89, readNoReply: 52, deliveredNoRead: 33, sentNoReceipt: 4, failed: 3, skipped: 5, addedToLeads: 6, alreadyLeads: 41 }
  const day = new Date(Date.now() - 2 * 864e5).toISOString()
  const camp = {
    id: 'c1', name: 'Festival offer', numberId: 'n1', number: { id: 'n1', label: 'Sales' }, kind: 'template', templateId: 'tp1',
    template: { name: 'festival_offer', language: 'en', category: 'MARKETING', body: 'Hello {{1}}, {{2}} off this week.', paramCount: 2, headerParamCount: 0 },
    mapping: [], audience: { source: 'leads' }, status: 'sent', ratePerMinute: 20, total: 120, createdByName: 'Admin', createdAt: day, startedAt: day, finishedAt: day, stats,
  }
  const people = [
    { id: 'r1', phone: '919840011223', name: 'Asha Nair', status: 'sent', msgStatus: 'read', readAt: day, repliedAt: day, threadId: 'th1' },
    { id: 'r2', phone: '919840011225', status: 'skipped', error: 'Opted out (replied STOP)', threadId: null },
  ]
  const asked: string[] = []
  await page.route(
    (u) => path(u.href) === '/api/v1/whatsapp/campaigns',
    (route) => route.fulfill({ json: { data: { items: [camp], counts: { all: 1, scheduled: 0, sending: 0, sent: 1, stopped: 0, month: 1 }, totals: stats, optOuts: 0 } } }),
  )
  await page.route(
    (u) => path(u.href) === '/api/v1/whatsapp/campaigns/c1',
    (route) => {
      const result = new URL(route.request().url()).searchParams.get('result') || 'all'
      asked.push(result)
      const rows = people.filter((p) => result === 'all' || (result === 'failedskipped' && p.status === 'skipped') || (result === 'replied' && p.repliedAt))
      return route.fulfill({ json: { data: { campaign: { ...camp, headerFile: null }, stats, recipients: { data: rows, meta: { page: 1, pages: 1, total: rows.length, limit: 50 } } } } })
    },
  )
  await page.goto('/whatsapp/bulk')
  await page.getByRole('button', { name: 'View people' }).click()
  const chart = page.getByTestId('campaign-chart')
  await expect(chart.getByRole('img')).toHaveAttribute('aria-label', /^Results of 120 people: Replied 23, /)
  const legend = chart.getByRole('list', { name: 'Results' }).getByRole('listitem')
  const expectPart = async (label: string, n: number) => {
    const item = legend.filter({ hasText: label })
    await expect(item).toContainText(String(n))
    await expect(item).toContainText(`${Math.round((n / stats.total) * 100)}%`)
  }
  await expectPart('Replied', stats.replied)
  await expectPart('Read, no reply', stats.readNoReply)
  await expectPart('Delivered, not read', stats.deliveredNoRead)
  await expectPart('Sent, no receipt yet', stats.sentNoReceipt)
  await expectPart('Failed or skipped', stats.failed + stats.skipped)
  await expectPart('Waiting to send', 0)
  // The parts never overlap: together they are everyone.
  const sum = stats.replied + stats.readNoReply + stats.deliveredNoRead + stats.sentNoReceipt + stats.failed + stats.skipped + stats.queued
  expect(sum).toBe(stats.total)
  await expect(page.getByText('Message · festival_offer (blanks filled per person)')).toBeVisible()

  const tabs = page.getByRole('tablist', { name: 'Show people' })
  const failedTab = tabs.getByRole('tab', { name: /Failed \/ skipped/ })
  await expect(failedTab).toContainText(String(stats.failed + stats.skipped))
  await expect(page.getByRole('link', { name: 'Chat with Asha Nair' })).toHaveAttribute('href', '/whatsapp?t=th1')
  await failedTab.click()
  await expect(failedTab).toHaveAttribute('aria-selected', 'true')
  await expect.poll(() => asked.at(-1)).toBe('failedskipped')
  await expect(page.getByRole('cell', { name: /Opted out/ })).toBeVisible()
  await expect(page.getByRole('link', { name: /^Chat with/ })).toHaveCount(0)
})
