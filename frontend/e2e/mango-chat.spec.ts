import http from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Locator, Page } from '@playwright/test'
import { test, expect, signIn } from './fixtures'

/**
 * Mango's AI chat, end to end: the Super Admin sets up the company's AI provider in Settings, a
 * question no built-in answer covers goes to it, the AI reads the person's records through Mango's
 * skills (cards in the chat, cited as sources), an action it asks for only becomes a card the person
 * answers, and every answer shows in the activity and in Usage & cost.
 *
 * No real AI service is called: a small OpenAI-compatible test provider runs inside this test, on
 * 127.0.0.1, and answers in a fixed way (a tool request first, then a sentence citing it). The
 * backend talks to it exactly as it would to a real provider. Its settings are removed at the end.
 * The backend must run with AI_ALLOW_PRIVATE_ADDRESSES=true: a company's AI address on this
 * machine's own network is refused otherwise.
 */

type ChatReq = { model: string; tools?: { function: { name: string } }[]; messages: { role: string; content: string | null }[] }
const toolCall = (name: string, args: Record<string, unknown>) => ({ choices: [{ message: { content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }], usage: { prompt_tokens: 900, completion_tokens: 25 } })
const words = (content: string) => ({ choices: [{ message: { content } }], usage: { prompt_tokens: 1100, completion_tokens: 30 } })

function testProvider(): Promise<{ url: string; seen: ChatReq[]; close: () => void }> {
  const seen: ChatReq[] = []
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => (raw += c))
    req.on('end', () => {
      const b = JSON.parse(raw || '{}') as ChatReq
      seen.push(b)
      const last = b.messages.at(-1)
      const asked = [...b.messages].reverse().find((m) => m.role === 'user')?.content || ''
      const reply = !b.tools
        ? words('OK')
        : last?.role === 'tool'
          ? words(/plink/.test(asked) ? 'Please confirm the note on the card [1].' : 'Your open enquiries are on the card [1].')
          : /plink/.test(asked)
            ? toolCall('memory_save', { text: 'A note from the chat test' })
            : toolCall('leads_pending', {})
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(reply))
    })
  })
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, seen, close: () => server.close() })))
}

async function openMango(page: Page) {
  await page.getByRole('button', { name: /help$/i }).click()
  const panel = page.getByRole('dialog', { name: /help/i })
  await expect(panel).toBeVisible()
  return panel
}
const lastBot = (panel: Locator) => panel.locator('[data-msg="bot"]').last()
async function type(panel: Locator, text: string) {
  await panel.getByLabel('Ask a question').fill(text)
  await panel.getByLabel('Ask a question').press('Enter')
}
const aiPanel = (page: Page) => page.locator('section', { has: page.getByRole('heading', { name: 'AI provider', exact: true }) })

test('the company’s AI answers from the person’s records with Mango’s skills, and proposes only', async ({ page, problems }) => {
  const provider = await testProvider()
  const authed = page.waitForRequest((r) => r.url().includes('/api/v1/') && !!r.headers().authorization)
  await signIn(page, 'admin@demo.local')
  const headers = { authorization: (await authed).headers().authorization, 'x-requested-with': 'crm' }
  try {
    // Settings → AI provider: this company's own provider and key.
    await page.goto('/settings')
    const box = aiPanel(page)
    await expect(box).toContainText('In use now:')
    await box.getByRole('button', { name: 'Set up a provider' }).click()
    await box.getByLabel('Main: provider').selectOption({ label: 'OpenAI or compatible' })
    await box.getByLabel('Main: model').fill('stub-model')
    await box.getByLabel('Main: API key').fill('test-provider-key')
    await box.getByLabel('Main: address').fill(provider.url)
    await box.getByRole('button', { name: 'Save' }).click()
    await expect(page.getByText('AI settings saved')).toBeVisible()
    await expect(box).toContainText('OpenAI or compatible · stub-model')
    await expect(box).toContainText('this company’s')
    // The key is never shown again, only that one is saved.
    await expect(box.getByLabel('Main: API key')).toHaveValue('')
    await expect(box).toContainText('A key is saved')
    await box.getByRole('button', { name: 'Test' }).click()
    await expect(page.getByText(/OpenAI or compatible answered in/)).toBeVisible()

    // A question none of Mango's own answers covers goes to the AI, which reads with a skill.
    const panel = await openMango(page)
    await type(panel, 'zqx flibber wobble')
    await expect(lastBot(panel)).toContainText('Your open enquiries are on the card.')
    await expect(lastBot(panel)).toContainText('AI answer from your records. It can be wrong')
    await expect(lastBot(panel).getByRole('link', { name: 'Pending enquiries' })).toBeVisible()
    const card = panel.locator('[data-msg="bot"]').filter({ hasText: 'Pending enquiries' }).first()
    await expect(card).toBeVisible()
    // The provider got Mango's skills as tools (the Super Admin's), the lead data back as data.
    const first = provider.seen.find((b) => b.tools)!
    expect(first.model).toBe('stub-model')
    expect(first.tools!.map((t) => t.function.name)).toEqual(expect.arrayContaining(['leads_pending', 'finance_outstanding', 'guide_today']))
    expect(provider.seen.some((b) => b.messages.some((m) => m.role === 'tool' && String(m.content).includes('<tool_data>')))).toBe(true)

    // An action it asks for is a card the person answers: saying no changes nothing.
    await type(panel, 'zqx plink wobble')
    await expect(lastBot(panel)).toContainText('Remember')
    await expect(panel.locator('[data-msg="bot"]').filter({ hasText: 'Please confirm the note on the card.' })).toBeVisible()
    await type(panel, 'no')
    await expect(lastBot(panel)).toContainText('Okay, I didn’t do it. Nothing was changed.')
    await panel.getByRole('button', { name: /close help/i }).click()

    // Every answer is in Mango's activity, and its use in Usage & cost.
    await page.goto('/mango?tab=activity')
    await expect(page.getByRole('listitem').filter({ hasText: 'Chat with Mango' }).first()).toBeVisible()
    await expect(page.getByRole('listitem').filter({ hasText: 'Said no' }).first()).toBeVisible()
    await page.getByRole('tab', { name: 'Usage & cost' }).click()
    await expect(page).toHaveURL(/tab=usage/)
    const byModel = page.locator('section', { has: page.getByRole('heading', { name: 'By model' }) })
    await expect(byModel.getByRole('listitem').filter({ hasText: 'stub-model' })).toContainText('No price')
    await expect(page.getByText('AI in use:')).toContainText('stub-model')
  } finally {
    // Back to the server's own settings, whatever happened above.
    await page.request.put('/api/v1/assist/ai/settings', { headers, data: { primary: null, fallback: null } })
    provider.close()
  }
  await page.goto('/settings')
  await expect(aiPanel(page)).toContainText('In use now:')
  await expect(aiPanel(page).getByRole('button', { name: 'Set up a provider' })).toBeVisible()
  expect(problems).toEqual([])
})
