import type { Locator, Page } from '@playwright/test'
import { test, expect, signIn } from './fixtures'
import { fakeSpeech } from './speech'

/**
 * Mango fills in a form by conversation ("add a new customer"): it asks each detail, checks every
 * answer with the create form's own rules, says who already has a mobile number, takes corrections,
 * and saves through the usual create endpoint only after "yes", then opens the new record.
 * Voice mode is the same conversation spoken: the browser's speech recognition and speech synthesis
 * are stood in for (speech.ts: a test browser has no microphone or speakers).
 */

/** A mobile number no demo record has. */
const newMobile = () => `9${String(Date.now()).slice(-9)}`
const WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine']
const spoken = (digits: string) => [...digits].map((d) => WORDS[Number(d)]).join(' ')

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

test.describe('Mango fills in forms', () => {
  test('adds a customer by conversation, checking each answer with the form’s rules', async ({ page, problems }) => {
    void problems
    await signIn(page, 'admin@demo.local')
    const panel = await openMango(page)

    await type(panel, 'Add a new customer')
    await expect(lastBot(panel)).toContainText('New customer')
    await expect(lastBot(panel)).toContainText('What is the customer’s name?')
    await type(panel, 'sample voice traders')
    await expect(lastBot(panel)).toContainText('What is the customer’s mobile number?')
    await expect(lastBot(panel)).toContainText('Sample Voice Traders')

    // A wrong number is refused with the create form's own message, and asked again.
    await type(panel, '12345')
    await expect(lastBot(panel)).toContainText('That mobile number doesn’t look right: Enter a valid phone number')
    const mobile = newMobile()
    await type(panel, mobile)
    await expect(lastBot(panel)).toContainText('What is the customer’s company name?')
    await type(panel, 'skip')
    await expect(lastBot(panel)).toContainText('Shall I save this customer?')
    await expect(lastBot(panel)).toContainText('Skipped')

    await panel.getByRole('button', { name: 'Yes, save it' }).click()
    await expect(page).toHaveURL(/\/customers\/[0-9a-f]{24}$/)
    await expect(page.getByRole('heading', { level: 1, name: 'Sample Voice Traders' })).toBeVisible()
    await expect(lastBot(panel)).toContainText('Customer Sample Voice Traders has been added.')

    // The same mobile number again: who has it is named, and another is asked for.
    await panel.getByRole('button', { name: 'Add another customer' }).click()
    await expect(lastBot(panel)).toContainText('What is the customer’s name?')
    await type(panel, `Ravi Sample, mobile ${mobile}`)
    await expect(lastBot(panel)).toContainText('Sample Voice Traders already has this mobile number')
    await expect(panel.getByRole('link', { name: /open sample voice traders/i })).toBeVisible()
    await type(panel, 'cancel')
    await expect(lastBot(panel)).toContainText('Stopped. The customer was not saved.')
  })

  test('takes several details from one sentence, a choice and corrections for a lead', async ({ page, problems }) => {
    void problems
    await signIn(page, 'admin@demo.local')
    const panel = await openMango(page)
    const stamp = String(Date.now()).slice(-6)

    await type(panel, `add a lead called Asha Verma mobile ${newMobile()}`)
    await expect(lastBot(panel)).toContainText('What is the lead’s requirement?')
    await expect(lastBot(panel)).toContainText('Asha')
    await expect(lastBot(panel)).toContainText('Verma')
    await type(panel, 'CCTV cameras for the office')
    await expect(lastBot(panel)).toContainText('Is this lead Hot, Warm or Cold?')
    await panel.getByRole('button', { name: 'Hot', exact: true }).click()
    await expect(lastBot(panel)).toContainText('Shall I save this lead?')

    await type(panel, `email is asha.${stamp}@example.com`)
    await expect(lastBot(panel)).toContainText(`asha.${stamp}@example.com`)
    await type(panel, 'change the last name to Varma')
    await expect(lastBot(panel)).toContainText('Varma')
    await expect(lastBot(panel)).toContainText('Shall I save this lead?')
    await type(panel, 'yes')
    await expect(page).toHaveURL(/\/leads\/[0-9a-f]{24}$/)
    await expect(page.getByRole('heading', { level: 1, name: /Asha Varma/ })).toBeVisible()
  })

  test('on a phone the new record opens and the conversation keeps that it was added', async ({ page, problems }) => {
    void problems
    await page.setViewportSize({ width: 390, height: 844 })
    await signIn(page, 'admin@demo.local')
    const panel = await openMango(page)
    await type(panel, `add a customer called Sample Phone Stores mobile ${newMobile()}`)
    await expect(lastBot(panel)).toContainText('What is the customer’s company name?')
    await type(panel, 'skip')
    await expect(lastBot(panel)).toContainText('Shall I save this customer?')
    await type(panel, 'yes')
    // Opening the record closes the sheet on a phone; the "added" message is kept for next time.
    await expect(page).toHaveURL(/\/customers\/[0-9a-f]{24}$/)
    await expect(panel).toBeHidden()
    await expect(page.getByRole('heading', { level: 1, name: 'Sample Phone Stores' })).toBeVisible()
    await page.getByRole('button', { name: /help$/i }).click()
    await expect(lastBot(panel)).toContainText('Customer Sample Phone Stores has been added.')
    await expect(panel.getByRole('button', { name: 'Add another customer' })).toBeVisible()
  })

  test('creates a service ticket for the customer whose page is open', async ({ page, problems }) => {
    void problems
    await signIn(page, 'admin@demo.local')
    await page.goto('/customers')
    await page.getByRole('table').getByRole('row').nth(1).click()
    await page.getByRole('link', { name: 'Full page' }).click()
    await expect(page).toHaveURL(/\/customers\/[0-9a-f]{24}$/)
    // The address changes before the customer's page has drawn (the list's "Customers" heading is still on screen until it has), so wait for the page itself.
    await expect(page.getByText('Customer 360°', { exact: true })).toBeVisible()
    const name = (await page.getByRole('heading', { level: 1 }).textContent())!.trim()
    expect(name).not.toBe('Customers')

    const panel = await openMango(page)
    await type(panel, 'Create a service ticket for this customer')
    await expect(lastBot(panel)).toContainText('New service ticket')
    await expect(lastBot(panel)).toContainText(name)
    await expect(lastBot(panel)).toContainText('What is the service ticket’s problem?')
    await type(panel, 'Camera not recording at night')
    await expect(lastBot(panel)).toContainText('What is the service ticket’s product?')
    await type(panel, 'skip')
    await expect(lastBot(panel)).toContainText('Low, Normal, High or Urgent')
    await panel.getByRole('button', { name: 'High', exact: true }).click()
    await expect(lastBot(panel)).toContainText('Shall I save this service ticket?')
    await panel.getByRole('button', { name: 'Yes, save it' }).click()
    await expect(page).toHaveURL(/\/services\/[0-9a-f]{24}$/)
    await expect(page.getByText('Camera not recording at night').first()).toBeVisible()
    await expect(lastBot(panel)).toContainText(`A service ticket for ${name} has been added.`)
  })

  test('never starts a form for someone who cannot add the record', async ({ page, problems }) => {
    void problems
    await signIn(page, 'tech@demo.local')
    const panel = await openMango(page)
    await type(panel, 'add a new customer')
    await expect(lastBot(panel)).not.toContainText('What is the customer’s name?')
    await expect(panel.getByText('New customer', { exact: true })).toHaveCount(0)
  })

  test('voice mode: Mango says each answer, listens, and fills the form by voice', async ({ page, problems }) => {
    void problems
    const { saidAloud, hear } = await fakeSpeech(page)

    await signIn(page, 'admin@demo.local')
    const panel = await openMango(page)
    await panel.getByRole('button', { name: 'Talk with Mango (voice mode)' }).click()
    const bar = panel.getByRole('group', { name: 'Voice mode' })
    await expect(bar).toBeVisible()
    await expect.poll(saidAloud).toMatch(/Good (morning|afternoon|evening), .+\. How can I help you\?/)
    await expect(bar.getByRole('status')).toHaveText('Listening…')

    await hear('Hey Mango, add a new customer')
    await expect(lastBot(panel)).toContainText('What is the customer’s name?')
    await expect.poll(saidAloud).toContain('Of course,')
    await hear('sample voice shop')
    await expect(lastBot(panel)).toContainText('What is the customer’s mobile number?')
    await hear(spoken(newMobile()))
    await expect(lastBot(panel)).toContainText('What is the customer’s company name?')
    await hear('skip')
    await expect(lastBot(panel)).toContainText('Shall I save this customer?')
    await expect.poll(saidAloud).toContain('Shall I save this customer?')
    await hear('yes save it')
    await expect(page).toHaveURL(/\/customers\/[0-9a-f]{24}$/)
    await expect(page.getByRole('heading', { level: 1, name: 'Sample Voice Shop' })).toBeVisible()
    await expect.poll(saidAloud).toContain('Customer Sample Voice Shop has been added.')

    await expect(bar.getByRole('status')).toHaveText('Listening…')
    await hear('stop')
    await expect(lastBot(panel)).toContainText('Okay, I’ve stopped listening.')
    await expect(bar).toBeHidden()
  })
})
