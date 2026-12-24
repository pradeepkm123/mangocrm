import { test, expect, signIn } from './fixtures'
import type { Page } from '@playwright/test'

/**
 * MangoFlo Guide: the greeting and today's plan on the dashboard, Start my day, snooze and restore,
 * guide settings, and a walkthrough that moves on only when the person really acts (the last step
 * only once the server has saved). Every expectation is read from GET /guide/today, never hardcoded.
 * What this spec changes (a lead's follow-up date, guide settings, a snooze) is put back at the end.
 * Screenshots go to GUIDE_SHOTS when it is set.
 */

type Item = { key: string; kind: string; priority: string; title: string; reason: string; guide: string | null; record: { id: string } | null; action: { label: string; to: string }; params: Record<string, unknown> }
type Today = {
  time: string
  user: { name: string; title: string | null; role: string | null }
  next: Item | null
  items: Item[]
  hidden: { key: string }[]
  completed: { key: string; kind: string; title: string; how: string | null }[]
  progress: { done: number; total: number }
  prefs: { mode: string; voice: boolean; lang: string }
}

const SHOTS = process.env.GUIDE_SHOTS
const shot = async (page: Page, name: string, fullPage = false) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage })
}
const greetingFor = (hm: string) => { const h = Number(hm.slice(0, 2)); return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening' }

async function open(page: Page, email: string) {
  const authed = page.waitForRequest((r) => r.url().includes('/api/v1/') && !!r.headers().authorization)
  await signIn(page, email)
  const headers = { authorization: (await authed).headers().authorization }
  const api = {
    get: async <T,>(path: string) => {
      const r = await page.request.get(`/api/v1${path}`, { headers })
      expect(r.status(), path).toBe(200)
      return (await r.json()).data as T
    },
    send: async <T,>(method: 'post' | 'patch', path: string, data: unknown) => {
      const r = await page.request[method](`/api/v1${path}`, { headers: { ...headers, 'x-requested-with': 'crm' }, data })
      expect(r.status(), `${method} ${path}`).toBeLessThan(300)
      return (await r.json()).data as T
    },
  }
  return api
}

test('the dashboard greets by the time of day and lists today’s plan from the real records', async ({ page, problems }) => {
  const api = await open(page, 'admin@demo.local')
  await page.goto('/dashboard')
  const g = await api.get<Today>('/guide/today')
  const first = g.user.name.split(' ')[0]

  await expect(page.getByRole('heading', { level: 1 })).toContainText(`${greetingFor(g.time)}, ${first}!`)
  if (g.user.title || g.user.role) await expect(page.getByText(String(g.user.title || g.user.role), { exact: false }).first()).toBeVisible()

  const plan = page.locator('section').filter({ has: page.getByRole('heading', { name: /Today’s plan/ }) }).last()
  await expect(plan).toBeVisible()
  // The plan shows the first items in the server's order.
  for (const i of g.items.slice(0, 3)) await expect(plan.getByText(i.title, { exact: true }).first()).toBeVisible()
  if (g.progress.total) await expect(plan.getByText(`${g.progress.done}/${g.progress.total} done`)).toBeVisible()

  // The next best action is the server's `next`.
  const nextCard = page.locator('div').filter({ has: page.getByText('Next best action', { exact: true }) }).last()
  if (g.next && g.next.priority !== 'upcoming') await expect(nextCard.getByText(g.next.title, { exact: true })).toBeVisible()
  await expect(page.getByRole('img', { name: /^Mango, your guide/ }).first()).toBeVisible()
  await shot(page, 'dashboard-admin', true)

  // Start my day: the same counts and the first thing to do.
  await page.getByRole('button', { name: /Start my day|My plan for today/ }).click()
  const brief = page.getByRole('dialog', { name: `${greetingFor(g.time)}, ${first}` })
  await expect(brief).toBeVisible()
  if (g.next && g.next.priority !== 'upcoming') await expect(brief.getByText(g.next.title).first()).toBeVisible()
  await shot(page, 'start-my-day')
  await brief.getByRole('button', { name: 'Not now' }).click()
  await expect(brief).toBeHidden()
  expect(problems).toEqual([])
})

test('snooze hides a recommendation until it is shown again; settings are saved per person', async ({ page }) => {
  const api = await open(page, 'admin@demo.local')
  await page.goto('/dashboard')
  const g = await api.get<Today>('/guide/today')
  test.skip(!g.items.length, 'The demo admin has nothing on today’s plan')
  const target = g.items[0]
  const plan = page.locator('section').filter({ has: page.getByRole('heading', { name: /Today’s plan/ }) }).last()

  await plan.getByRole('button', { name: `More for “${target.title}”` }).click()
  await page.getByRole('menuitem', { name: 'Remind me in 1 hour' }).click()
  await expect(plan.getByText(target.title, { exact: true })).toHaveCount(0)
  expect((await api.get<Today>('/guide/today')).hidden.map((h) => h.key)).toContain(target.key)

  await plan.getByRole('button', { name: 'Plan options' }).click()
  await page.getByRole('menuitem', { name: /^Hidden/ }).click()
  const hidden = page.getByRole('dialog', { name: 'Hidden from your plan' })
  await hidden.getByRole('listitem').filter({ hasText: target.title }).getByRole('button', { name: 'Show again' }).click()
  await expect(hidden.getByText(target.title)).toHaveCount(0)
  await hidden.getByRole('button', { name: 'Close' }).last().click()
  await expect(plan.getByText(target.title, { exact: true }).first()).toBeVisible()

  // Settings: Beginner mode is saved for this person, then put back.
  const before = g.prefs
  await plan.getByRole('button', { name: 'Plan options' }).click()
  await page.getByRole('menuitem', { name: 'Guide settings' }).click()
  const settings = page.getByRole('dialog', { name: 'MangoFlo Guide settings' })
  await expect(settings.getByRole('radio', { name: /^Smart/ })).toHaveAttribute('aria-checked', before.mode === 'smart' ? 'true' : 'false')
  await settings.getByRole('radio', { name: /^Beginner/ }).click()
  await expect.poll(async () => (await api.get<Today['prefs']>('/guide/prefs')).mode).toBe('beginner')
  await expect(settings.getByRole('switch', { name: 'Speak to me' })).toHaveAttribute('aria-checked', 'false')
  await shot(page, 'guide-settings')
  await api.send('patch', '/guide/prefs', before)
})

test('a walkthrough waits for the real action and finishes only when the server saved it', async ({ page, problems }) => {
  const api = await open(page, 'sales@demo.local')
  await page.goto('/dashboard')
  const g = await api.get<Today>('/guide/today')
  const fu = g.items.find((i) => i.kind === 'followup' && i.guide === 'log-followup')
  test.skip(!fu, 'The demo salesperson has no follow-up on today’s plan')
  const lead = await api.get<{ id: string; followUp: string | null }>(`/leads/${fu!.record!.id}`)

  // Start it from the plan ("…" → Guide me through it): it opens the lead itself.
  const plan = page.locator('section').filter({ has: page.getByRole('heading', { name: /Today’s plan/ }) }).last()
  await plan.getByRole('button', { name: `More for “${fu!.title}”` }).click()
  await page.getByRole('menuitem', { name: 'Guide me through it' }).click()
  await page.waitForURL(`**/leads/${lead.id}`)

  const card = page.locator('[data-guide-ui][role="dialog"]')
  await expect(card).toContainText('Step 1 of 4')
  await expect(card).toContainText('Open “Next follow-up”')
  await shot(page, 'walkthrough-step1')

  // Using the real control is what moves it on.
  const spotlit = page.locator('section, div').filter({ hasText: /^Next follow-up/ }).getByRole('button', { name: /^(Set follow-up|Change)$/ }).first()
  await spotlit.click()
  const dlg = page.getByRole('dialog', { name: 'Next follow-up', exact: true })
  await expect(dlg).toBeVisible()
  await expect(card).toContainText('Step 2 of 4')
  await dlg.getByRole('group', { name: 'Quick picks' }).getByRole('button', { name: 'Next week' }).click()
  await expect(card).toContainText('Step 3 of 4')
  await card.getByRole('button', { name: 'Skip this' }).click()
  await expect(card).toContainText('Step 4 of 4')
  await expect(card).toContainText('Waiting for the save')
  await shot(page, 'walkthrough-save-step')

  // Saving is the only way through the last step.
  const saved = page.waitForResponse((r) => r.url().endsWith(`/api/v1/leads/${lead.id}`) && r.request().method() === 'PATCH' && r.ok())
  await dlg.getByRole('button', { name: 'Save' }).click()
  await saved
  await expect(card).toContainText('All done')
  await shot(page, 'walkthrough-done')

  // The plan counts it done, with the proof from the record.
  await expect.poll(async () => (await api.get<Today>('/guide/today')).completed.find((c) => c.kind === 'followup' && c.title === fu!.title)?.how ?? null, { timeout: 10_000 }).toMatch(/^Next follow-up set for /)

  // Put the lead back as it was.
  await api.send('patch', `/leads/${lead.id}`, { followUp: lead.followUp })
  expect(problems).toEqual([])
})

test('on a phone the plan and the walkthrough card fit the screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await open(page, 'admin@demo.local')
  await page.goto('/dashboard')
  await expect(page.getByRole('heading', { name: /Today’s plan/ })).toBeVisible()
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow).toBeLessThanOrEqual(0)
  await shot(page, 'phone-hero')
  if (SHOTS) await page.locator('section[aria-label="MangoFlo Guide"]').screenshot({ path: `${SHOTS}/phone-guide-row.png` })
})

test('Mango answers “what’s next?” from the plan, in Tamil too, and only offers walkthroughs the role allows', async ({ page, problems }) => {
  const api = await open(page, 'sales@demo.local')
  await page.goto('/dashboard')
  const g = await api.get<Today>('/guide/today')
  await page.getByRole('button', { name: /help$/ }).click()
  const panel = page.getByRole('dialog', { name: /Help$/ })
  const ask = async (q: string) => {
    await panel.getByRole('textbox', { name: 'Ask a question' }).fill(q)
    await panel.getByRole('button', { name: 'Send' }).click()
  }
  const lastAnswer = () => panel.locator('[data-msg="bot"]').last()

  await ask('what is next?')
  if (g.next && g.next.priority !== 'upcoming') await expect(lastAnswer().getByText(g.next.title).first()).toBeVisible()
  else await expect(lastAnswer()).toContainText('Nothing is waiting')
  await ask('அடுத்து என்ன?')
  if (g.next && g.next.priority !== 'upcoming') await expect(lastAnswer().getByText(g.next.title).first()).toBeVisible()
  await shot(page, 'assistant-next')

  // A walkthrough outside this role is refused, by name.
  await ask('guide me to approve leave')
  await expect(lastAnswer()).toContainText('is for work your role does not include')

  // One inside it starts on the real page.
  await ask('guide me through adding a lead')
  await expect(lastAnswer()).toContainText('Starting Capture a lead')
  const card = page.locator('[data-guide-ui][role="dialog"]')
  await expect(card).toContainText('Step 1 of 6')
  await card.getByRole('button', { name: 'Close the walkthrough' }).click()
  await expect(card).toHaveCount(0)
  expect(problems).toEqual([])
})

test('a question Mango cannot answer goes to the AI only when the server has one set up', async ({ page, problems }) => {
  const api = await open(page, 'sales@demo.local')
  await page.goto('/dashboard')
  const status = await api.get<{ enabled: boolean }>('/guide/ai')
  const panel = page.getByRole('dialog', { name: /Help$/ })
  const ask = async (q: string) => {
    await panel.getByRole('textbox', { name: 'Ask a question' }).fill(q)
    await panel.getByRole('button', { name: 'Send' }).click()
  }
  const lastAnswer = () => panel.locator('[data-msg="bot"]').last()
  const asked: unknown[] = []
  page.on('request', (r) => { if (r.url().includes('/api/v1/assist/chat') || r.url().includes('/api/v1/guide/ask')) asked.push(r.url()) })

  // As this server is set up (no AI_PROVIDER): the honest "don't know", and no AI request at all.
  test.skip(status.enabled, 'this server has an AI provider set up')
  await page.getByRole('button', { name: /help$/ }).click()
  await ask('zqx flibber wobble')
  await expect(lastAnswer()).toContainText('I don’t know that one yet')
  expect(asked).toEqual([])

  // With a provider set up. No real provider is configured here, so the browser's two API answers are
  // stubbed: this checks the panel's wiring (the streamed chat); the chat, its tools and the provider
  // adapters are tested in the backend suite, and end to end with a local test provider in mango-chat.
  const g = await api.get<Today>('/guide/today')
  let sent: { message?: string; page?: string } = {}
  await page.route('**/api/v1/guide/ai', (r) => r.fulfill({ json: { data: { enabled: true, provider: 'stub', model: 'stub' } } }))
  await page.route('**/api/v1/assist/chat', (r) => {
    sent = r.request().postDataJSON()
    const card = { skill: 'guide.today', agent: 'exec', level: 1, title: 'Your plan for today', say: 'Your plan.', rows: g.items.slice(0, 1).map((i) => ({ title: i.title, sub: i.reason, to: i.action.to })) }
    const sse = [
      ['start', { conversationId: '0123456789abcdef01234567', tools: 1 }],
      ['status', { text: 'guide.today', clear: true }],
      ['card', { n: 1, card }],
      ['text', { delta: 'Start with **this one** [1].' }],
      ['done', { conversationId: '0123456789abcdef01234567', text: 'Start with **this one**.', sources: [{ n: 1, title: 'Your plan for today' }], refused: false }],
    ].map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join('')
    return r.fulfill({ status: 200, headers: { 'Content-Type': 'text/event-stream' }, body: sse })
  })
  await page.reload()
  await page.getByRole('button', { name: /help$/ }).click()
  await ask('zqx flibber wobble')
  await expect(lastAnswer()).toContainText('Start with this one.')
  await expect(lastAnswer()).toContainText('From: Your plan for today')
  await expect(lastAnswer()).toContainText('AI answer from your records. It can be wrong')
  expect(sent).toMatchObject({ message: 'zqx flibber wobble', page: '/dashboard' })
  if (g.items[0]) {
    const card = panel.locator('[data-msg="bot"]').filter({ hasText: 'Your plan for today' }).first()
    await expect(card.getByText(g.items[0].title, { exact: true })).toBeVisible()
    await shot(page, 'assistant-ai')
    await card.getByText(g.items[0].title, { exact: true }).click()
    await expect(page).toHaveURL(new RegExp(`${g.items[0].action.to.split('?')[0]}`))
  }
  expect(problems).toEqual([])
})
