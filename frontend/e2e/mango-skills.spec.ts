import type { Locator, Page } from '@playwright/test'
import { test, expect, signIn, PASSWORD } from './fixtures'
import { fakeSpeech } from './speech'

/**
 * Mango's business skills, in the app: answers from the person's own data (with the records behind
 * them), proposals that change nothing until "yes", money actions that also need the password again
 * and only when the company allows that level, and voice mode that goes on while minimised (speech
 * recognition is stood in for: speech.ts). The voice lock is in mango-voice-lock.spec.ts.
 */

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
const mangoPanel = (page: Page) => page.locator('section', { has: page.getByRole('heading', { name: 'Mango AI', exact: true }) })

async function setLevel(page: Page, level: string) {
  await page.goto('/settings')
  const panel = mangoPanel(page)
  await expect(panel.getByLabel('How far Mango may go')).toBeVisible()
  await panel.getByLabel('How far Mango may go').selectOption({ label: level })
  await panel.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText('Mango AI settings saved')).toBeVisible()
}

test.describe('Mango business answers and actions', () => {
  test('answers from the person’s own data, with the records behind each answer', async ({ page, problems }) => {
    void problems
    await signIn(page, 'admin@demo.local')
    const panel = await openMango(page)

    await type(panel, 'Show all pending enquiries')
    const card = lastBot(panel)
    await expect(card).toContainText('Pending enquiries')
    await expect(card.locator('a[href^="/leads/"]').first()).toBeVisible()

    await type(panel, 'Compare this month’s sales with last month')
    await expect(lastBot(panel)).toContainText('Sales:')
    await expect(lastBot(panel)).toContainText('against')

    await type(panel, 'Give me today’s complete business summary')
    await expect(lastBot(panel)).toContainText('Business summary,')
    await expect(lastBot(panel)).toContainText('Enquiries')

    // A record in the answer opens its page; the panel stays open beside it on a computer.
    await panel.getByRole('button', { name: 'Start over' }).click()
    await type(panel, 'show all pending enquiries')
    await lastBot(panel).locator('a[href^="/leads/"]').first().click()
    await expect(page).toHaveURL(/\/leads\/[0-9a-f]{24}$/)
    await expect(panel).toBeVisible()
  })

  test('hands out a to-do to a team only after yes, then reports how it is going', async ({ page, problems }) => {
    void problems
    await signIn(page, 'admin@demo.local')
    const panel = await openMango(page)
    const title = `Call back the new enquiries ${String(Date.now()).slice(-5)}`

    await type(panel, `Assign ${title} to the sales team`)
    await expect(lastBot(panel)).toContainText('Delegate a to-do')
    await expect(lastBot(panel)).toContainText('Nothing changes until you say yes.')
    await panel.getByRole('button', { name: 'Yes, create the to-dos' }).click()
    await expect(lastBot(panel)).toContainText('To-dos created')
    await expect(lastBot(panel)).toContainText(`the to-do "${title}", and each was told.`)

    await type(panel, 'How are the to-dos I gave going?')
    await expect(lastBot(panel)).toContainText('Delegated to-dos')
    await expect(lastBot(panel)).toContainText(title)
  })

  test('a proposal said no to changes nothing', async ({ page, problems }) => {
    void problems
    await signIn(page, 'admin@demo.local')
    const panel = await openMango(page)
    await type(panel, 'Assign a follow-up task to the sales team')
    await expect(lastBot(panel)).toContainText('Delegate a to-do')
    await type(panel, 'no')
    await expect(lastBot(panel)).toContainText('Okay, I didn’t do it. Nothing was changed.')
    await expect(panel.getByRole('button', { name: 'Yes, create the to-dos' })).toHaveCount(0)
  })

  test('money actions: off at level 3; at level 4 they need the password again', async ({ page, problems }) => {
    void problems
    await signIn(page, 'admin@demo.local')
    const panel = await openMango(page)

    // Who owes money, from the person's own billing data.
    await type(panel, 'Show all outstanding payments')
    await expect(lastBot(panel)).toContainText('Outstanding payments')
    const names = await lastBot(panel).locator('li span.font-semibold').allTextContents()
    // Said as one would say it: "Mr. Vikram Singh" as "mr vikram singh".
    const shown = names.map((n) => n.trim()).find((n) => /^[A-Za-z][A-Za-z. ]+$/.test(n))
    expect(shown, 'a customer who owes money').toBeTruthy()
    const name = shown!.replace(/\./g, '').toLowerCase()

    // Level 3 (the default): recording a payment is not offered at all.
    let asked = 0
    page.on('request', (r) => {
      if (r.url().includes('/api/v1/assist/run') && r.postData()?.includes('finance.payment')) asked += 1
    })
    // Mango explains how to record one on the Payments page instead.
    await type(panel, `record a payment of 100 from ${name}`)
    await expect(lastBot(panel)).toContainText('Open the invoice from Billing → Invoices and tap Record payment.')
    await expect(lastBot(panel)).not.toContainText('needs your password again')
    expect(asked).toBe(0)

    try {
      await page.getByRole('button', { name: 'Close help' }).first().click()
      await setLevel(page, '4 · Money actions with password')
      const again = await openMango(page)
      await type(again, `record a payment of 100 from ${name}`)
      await expect(lastBot(again)).toContainText('Record a payment')
      await expect(lastBot(again)).toContainText('please type your password to confirm')
      await expect(lastBot(again)).toContainText('Changes money records: needs your password again.')
      await again.getByPlaceholder('Your password').fill(PASSWORD)
      await again.getByRole('button', { name: 'Record payment' }).click()
      await expect(lastBot(again)).toContainText('Payment recorded')
      await expect(lastBot(again)).toContainText(`Recorded ₹100 from ${shown}`)
      await page.getByRole('button', { name: 'Close help' }).first().click()
    } finally {
      await setLevel(page, '3 · Creates records after yes')
    }
  })

  test('never asks for business data the person may not see', async ({ page, problems }) => {
    void problems
    let asked = 0
    page.on('request', (r) => {
      if (r.url().includes('/api/v1/assist/run') && /finance\.|sales\.compare/.test(r.postData() || '')) asked += 1
    })
    await signIn(page, 'tech@demo.local')
    const panel = await openMango(page)
    await type(panel, 'Show all outstanding payments')
    await expect(lastBot(panel)).not.toContainText('Outstanding payments')
    await type(panel, 'Compare this month’s sales with last month')
    await expect(lastBot(panel)).not.toContainText('Sales:')
    expect(asked).toBe(0)
  })
})

test.describe('Mango voice mode', () => {
  test('minimised, Mango goes on listening and answering', async ({ page, problems }) => {
    void problems
    const { hear, saidAloud } = await fakeSpeech(page)
    await signIn(page, 'admin@demo.local')
    const panel = await openMango(page)
    await panel.getByRole('button', { name: 'Talk with Mango (voice mode)' }).click()
    const bar = panel.getByRole('group', { name: 'Voice mode' })
    await expect(bar.getByRole('status')).toHaveText('Listening…')

    await panel.getByRole('button', { name: 'Minimise (Mango keeps listening)' }).click()
    await expect(panel).toBeHidden()
    const orb = page.getByRole('button', { name: 'Mango is listening. Open help' })
    await expect(orb).toBeVisible()

    await hear('show all pending enquiries')
    await expect.poll(saidAloud).toMatch(/enquir/i)
    await orb.click()
    await expect(panel).toBeVisible()
    await expect(lastBot(panel)).toContainText('Pending enquiries')
    await expect(bar.getByRole('status')).toHaveText('Listening…')
    await hear('stop')
    await expect(bar).toBeHidden()
  })

  test('started again straight after the greeting, Mango says it again instead of adding a second', async ({ page, problems }) => {
    void problems
    const { saidAloud } = await fakeSpeech(page)
    await signIn(page, 'admin@demo.local')
    const panel = await openMango(page)
    const greeting = panel.locator('[data-msg="bot"]').getByText(/^Good (morning|afternoon|evening), .+\. How can I help you\?$/)
    const voice = panel.getByRole('button', { name: 'Talk with Mango (voice mode)' })
    const bar = panel.getByRole('group', { name: 'Voice mode' })

    await voice.click()
    await expect(bar.getByRole('status')).toHaveText('Listening…')
    await bar.getByRole('button', { name: 'Stop' }).click()
    await expect(bar).toBeHidden()
    await voice.click()
    await expect(bar.getByRole('status')).toHaveText('Listening…')
    await expect(greeting).toHaveCount(1)
    await expect.poll(async () => (await saidAloud()).match(/How can I help you\?/g)?.length).toBe(2)
    await bar.getByRole('button', { name: 'Stop' }).click()
    await expect(bar).toBeHidden()
  })

  test('when the browser cannot speak, Mango says so once on screen and goes on listening', async ({ page, problems }) => {
    void problems
    test.setTimeout(60_000)
    const { hear } = await fakeSpeech(page, { silent: true })
    await signIn(page, 'admin@demo.local')
    const panel = await openMango(page)
    await panel.getByRole('button', { name: 'Talk with Mango (voice mode)' }).click()
    const bar = panel.getByRole('group', { name: 'Voice mode' })
    const note = panel.getByText(/^I can’t speak out loud in this browser right now/)

    // Never "Speaking…": nothing came out.
    await expect(bar.getByRole('status')).toHaveText('Thinking…')
    await expect(note).toBeVisible({ timeout: 15_000 })
    await expect(bar.getByRole('status')).toHaveText('Listening…')

    await hear('show all pending enquiries')
    await expect(lastBot(panel)).toContainText('Pending enquiries')
    // No waiting for speech now: Mango listens again at once, and the note is not repeated.
    await expect(bar.getByRole('status')).toHaveText('Listening…', { timeout: 2_000 })
    await expect(note).toHaveCount(1)
    await hear('stop')
    await expect(bar).toBeHidden()
  })
})
