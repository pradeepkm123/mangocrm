import { test, expect, signIn } from './fixtures'
import type { Page } from '@playwright/test'

/**
 * The Helper. A staff login gets a full page (/helper) laid out like a chat assistant: a rail with New chat, the whole
 * process and recent chats, a greeting, an ask box and questions to start from. Its answers are step by step, from the
 * guide of the signed-in account only. Partner logins keep the panel at the bottom left.
 */
const helperButton = (page: Page) => page.getByRole('button', { name: /Open the Helper/ }).filter({ visible: true }).first()
const panel = (page: Page) => page.getByRole('dialog').filter({ has: page.getByRole('button', { name: 'Close the Helper' }) })
const box = (page: Page) => page.getByLabel('Ask the Helper a question')
const ask = async (page: Page, text: string) => {
  await box(page).fill(text)
  await box(page).press('Enter')
}

test.describe('Helper page (staff)', () => {
  test('the Helper button opens a page: greeting, ask box, questions to start from, and a way back', async ({ page, problems }) => {
    void problems
    await signIn(page, 'admin@demo.local')
    await helperButton(page).click()
    await expect(page).toHaveURL(/\/helper$/)
    await expect(page.getByRole('heading', { level: 1 })).toContainText(/^Hello, /)
    await expect(page.getByRole('button', { name: 'New chat' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'The whole process' })).toBeVisible()
    await expect(box(page)).toBeFocused()
    await expect(page.getByRole('button', { name: /^How do I / }).first()).toBeVisible()
    // The panel is not used for staff.
    await expect(panel(page)).toBeHidden()
    await page.getByRole('button', { name: 'Back to MangoFlo' }).click()
    await expect(page).not.toHaveURL(/\/helper/)
  })

  test('a question is answered step by step: steps to tick off, the real page, and what comes next', async ({ page, problems }) => {
    void problems
    await signIn(page, 'admin@demo.local')
    await page.goto('/helper')
    await ask(page, 'how do i add a lead')
    const log = page.getByRole('log')
    await expect(log).toContainText('how do i add a lead')
    const guide = log.getByRole('article', { name: /Follow up an enquiry/ })
    await expect(guide).toContainText('Step by step')
    await expect(guide).toContainText('0 of 5 done')
    // Each step is ticked when it is done, and un-ticked again.
    await guide.getByRole('button', { name: /^Step 1(,|$)/ }).click()
    await guide.getByRole('button', { name: /^Step 2(,|$)/ }).click()
    await expect(guide).toContainText('2 of 5 done')
    await guide.getByRole('button', { name: /^Step 2(,|$)/ }).click()
    await expect(guide).toContainText('1 of 5 done')
    // The next stage is one tap away and becomes the next answer.
    await log.getByRole('button', { name: /^Next: / }).click()
    await expect(log.getByRole('article')).toHaveCount(2)
    // Something the guide does not cover is said plainly, never invented.
    await ask(page, 'how do i fly a kite')
    await expect(log).toContainText('I did not find that in the guide for your account')
    // "Open" goes to the real page.
    await guide.getByRole('link', { name: /^Open Leads/ }).click()
    await expect(page).toHaveURL(/\/leads/)
  })

  test('chats are listed under Recent and can be reopened, started again and deleted; the whole process lists every stage', async ({ page, problems }) => {
    void problems
    await signIn(page, 'admin@demo.local')
    await page.goto('/helper')
    await ask(page, 'how do i add a lead')
    const recent = page.getByRole('navigation', { name: 'Recent chats' })
    await expect(recent).toContainText('how do i add a lead')

    await page.getByRole('button', { name: 'New chat' }).click()
    await expect(page.getByRole('heading', { level: 1 })).toContainText(/^Hello, /)
    await recent.getByRole('button', { name: 'how do i add a lead', exact: true }).click()
    await expect(page.getByRole('log').getByRole('article', { name: /Follow up an enquiry/ })).toBeVisible()

    await page.getByRole('button', { name: 'The whole process' }).click()
    await expect(page.getByRole('heading', { level: 1 })).toContainText(/how the business runs/i)
    await page.getByRole('button', { name: /Quote, invoice and take payment/ }).first().click()
    await expect(page.getByRole('log').getByRole('article', { name: /Quote, invoice and take payment/ })).toBeVisible()

    // A stage opened from the list joins the chat on screen, so there is still one chat here.
    await expect(recent.getByRole('listitem')).toHaveCount(1)
    await page.getByRole('button', { name: 'New chat' }).click()
    await ask(page, 'how do i raise a service ticket')
    await expect(recent.getByRole('listitem')).toHaveCount(2)

    await recent.getByRole('button', { name: /^Delete the chat/ }).first().click({ force: true })
    await expect(recent.getByRole('listitem')).toHaveCount(1)
    await expect(recent).not.toContainText('raise a service ticket')
    await expect(page.getByRole('heading', { level: 1 })).toContainText(/^Hello, /)
  })

  test('an HR login is guided through attendance and leave, and Show me on screen starts the walkthrough', async ({ page, problems }) => {
    void problems
    await signIn(page, 'hr@demo.local')
    await page.goto('/helper')
    await ask(page, 'how do i apply for leave')
    const log = page.getByRole('log')
    const leave = log.getByRole('article', { name: 'Apply for leave' })
    await expect(leave).toContainText('Leave type')
    await expect(leave.getByRole('link', { name: /^Open Attendance/ })).toBeVisible()

    await ask(page, 'how do i check in')
    const checkIn = log.getByRole('article', { name: /Check in and check out/ })
    await expect(checkIn).toBeVisible()
    await checkIn.getByRole('button', { name: /Show me on screen: Check in for the day/ }).click()
    await expect(page).toHaveURL(/\/attendance/)
    const tour = page.locator('[data-guide-ui]').getByRole('dialog')
    await expect(tour).toBeVisible()
    await expect(tour).toContainText('Check in')
    await page.getByRole('button', { name: 'Close the walkthrough' }).click()
  })

  test('a login sees only its own guide: HR gets the steps of a sales page without an Open button', async ({ page, problems }) => {
    void problems
    await signIn(page, 'hr@demo.local')
    await page.goto('/helper')
    await ask(page, 'how do i add a lead')
    const guide = page.getByRole('log').getByRole('article', { name: /Follow up an enquiry/ })
    await expect(guide).toContainText('not part of your role')
    await expect(guide.getByRole('link', { name: /^Open / })).toHaveCount(0)
    await expect(guide.getByRole('button', { name: /Show me on screen/ })).toHaveCount(0)
  })
})

test.describe('Helper panel (partner logins)', () => {
  test('a distributor login gets its own guide, never the company staff guide', async ({ page, problems }) => {
    void problems
    await signIn(page, 'distributor@demo.local')
    await helperButton(page).click()
    const p = panel(page)
    await expect(p.getByRole('heading', { name: /as a distributor/i })).toBeVisible()
    await p.getByRole('button', { name: 'Ask a question' }).click()
    const field = p.getByLabel('Ask the Helper a question')
    // A staff-only task is not in this account's guide.
    await field.fill('how do i give a login to a vendor')
    await field.press('Enter')
    await expect(p.getByRole('log')).not.toContainText('Add distributors, dealers and vendors')
    await field.fill('add a dealer')
    await field.press('Enter')
    await expect(p.getByRole('log').getByRole('link', { name: /^Open Selling/ }).last()).toBeVisible()
  })
})
