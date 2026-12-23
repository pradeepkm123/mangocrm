import type { Page } from '@playwright/test'
import { test, expect, signIn } from './fixtures'

/**
 * Job Vacancies: HR and the Super Admin post, edit and delete jobs; everyone else only views the open
 * ones. The demo company starts with six jobs posted by HR (backend/src/modules/vacancies/seed.js):
 * four open, "Network Engineer Intern" on hold and "Store Keeper" closed.
 */

const openPage = async (page: Page) => {
  await page.getByRole('link', { name: 'Job Vacancies' }).first().click()
  await expect(page).toHaveURL(/\/vacancies$/)
  await expect(page.getByRole('heading', { name: 'Job Vacancies' })).toBeVisible()
}
const list = (page: Page) => page.getByRole('list', { name: 'Vacancies' })
const row = (page: Page, title: string) => list(page).getByRole('button', { name: `${title}: see details` })
const show = (page: Page, filter: RegExp) => page.getByRole('radiogroup', { name: 'Show' }).getByRole('radio', { name: filter }).click()

test('HR posts a vacancy, edits it, puts it on hold and deletes it', async ({ page, problems }) => {
  const title = `Delivery Driver ${Date.now() % 100000}`
  await signIn(page, 'hr@demo.local')
  await openPage(page)
  await expect(row(page, 'CCTV Installation Technician')).toBeVisible()
  await expect(row(page, 'Store Keeper')).toHaveCount(0)

  // A description that is too short is refused, and says why.
  await page.getByRole('button', { name: 'Post a vacancy' }).first().click()
  const form = page.getByRole('dialog', { name: 'Post a vacancy' })
  await form.getByLabel('Job title').fill(title)
  await form.getByLabel('Department').fill('Logistics')
  await form.getByLabel('Type').selectOption('contract')
  await form.getByLabel('Openings').fill('2')
  await form.getByLabel('About the job').fill('Drive')
  await form.getByRole('button', { name: 'Post' }).click()
  await expect(form.getByText('Describe the job in a sentence or two')).toBeVisible()
  // The browser logs the server's refusal; that one is expected.
  const refused = problems.findIndex((p) => p.includes('status of 422'))
  expect(refused).toBeGreaterThanOrEqual(0)
  problems.splice(refused, 1)

  await form.getByLabel('About the job').fill('Deliver cameras and cables from the store to customer sites, and bring back old equipment.')
  await form.getByLabel('Salary').fill('₹15,000 a month')
  await form.getByLabel('Skills').fill('Driving licence, Tamil')
  await form.getByLabel('How to apply').fill('Tell HR who you are referring.')
  await form.getByRole('button', { name: 'Post' }).click()
  await expect(form).toBeHidden()
  await expect(page.getByText('Vacancy posted: everyone can see it now')).toBeVisible()
  await expect(row(page, title)).toBeVisible()

  // Its details, then Edit: a new title and On hold.
  await row(page, title).click()
  const details = page.getByRole('dialog', { name: title })
  await expect(details.getByText('Logistics · Contract · Any branch')).toBeVisible()
  await expect(details.getByRole('list', { name: 'Skills' }).getByText('Driving licence')).toBeVisible()
  await expect(details.getByText('Tell HR who you are referring.')).toBeVisible()
  await expect(details.getByText('Posted by')).toBeVisible()
  await details.getByRole('button', { name: 'Edit' }).click()
  const edit = page.getByRole('dialog', { name: 'Edit vacancy' })
  await expect(edit.getByLabel('Skills')).toHaveValue('Driving licence, Tamil')
  await edit.getByLabel('Job title').fill(`${title} (night)`)
  await edit.getByRole('radiogroup', { name: 'Status' }).getByRole('radio', { name: 'On hold' }).click()
  await edit.getByRole('button', { name: 'Save' }).click()
  await expect(edit).toBeHidden()
  await expect(row(page, `${title} (night)`)).toHaveCount(0)
  await show(page, /^On hold/)
  await expect(row(page, `${title} (night)`)).toBeVisible()
  await expect(row(page, 'Network Engineer Intern')).toBeVisible()

  // Delete, after confirming.
  await row(page, `${title} (night)`).click()
  await page.getByRole('dialog', { name: `${title} (night)` }).getByRole('button', { name: 'Delete' }).click()
  await page.getByRole('alertdialog').or(page.getByRole('dialog', { name: /Delete/ })).getByRole('button', { name: 'Delete' }).click()
  await expect(page.getByText('Vacancy deleted')).toBeVisible()
  await expect(row(page, `${title} (night)`)).toHaveCount(0)
  await show(page, /^All/)
  await expect(row(page, 'Store Keeper')).toBeVisible()
})

test('the Super Admin posts and deletes a vacancy too', async ({ page, problems }) => {
  void problems
  const title = `Office Assistant ${Date.now() % 100000}`
  await signIn(page, 'admin@demo.local')
  await openPage(page)
  await page.getByRole('button', { name: 'Post a vacancy' }).first().click()
  const form = page.getByRole('dialog', { name: 'Post a vacancy' })
  await form.getByLabel('Job title').fill(title)
  await form.getByLabel('About the job').fill('Keep the front office, answer visitors and manage the courier book.')
  await form.getByRole('button', { name: 'Post' }).click()
  await expect(row(page, title)).toBeVisible()
  await row(page, title).click()
  await page.getByRole('dialog', { name: title }).getByRole('button', { name: 'Delete' }).click()
  await page.getByRole('alertdialog').or(page.getByRole('dialog', { name: /Delete/ })).getByRole('button', { name: 'Delete' }).click()
  await expect(row(page, title)).toHaveCount(0)
})

test('everyone else only views the open jobs, on a computer and on a phone', async ({ page, problems }) => {
  void problems
  await signIn(page, 'sales@demo.local')
  await openPage(page)
  await expect(row(page, 'CCTV Installation Technician')).toBeVisible()
  await expect(row(page, 'Sales Executive')).toBeVisible()
  await expect(row(page, 'Network Engineer Intern')).toHaveCount(0)
  await expect(row(page, 'Store Keeper')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Post a vacancy' })).toHaveCount(0)
  await expect(page.getByRole('radiogroup', { name: 'Show' })).toHaveCount(0)

  // Search narrows the list.
  await page.getByLabel('Search vacancies').fill('tally')
  await expect(row(page, 'Accounts Assistant')).toBeVisible()
  await expect(row(page, 'CCTV Installation Technician')).toHaveCount(0)
  await page.getByLabel('Search vacancies').fill('')

  // The details, without Edit or Delete.
  await row(page, 'CCTV Installation Technician').click()
  const details = page.getByRole('dialog', { name: 'CCTV Installation Technician' })
  await expect(details.getByText('How to apply')).toBeVisible()
  await expect(details.getByRole('button', { name: /Edit|Delete/ })).toHaveCount(0)
  await expect(details.getByText('Posted by')).toHaveCount(0)
  await details.getByRole('button', { name: 'Close' }).first().click()
  await expect(details).toBeHidden()

  // On a phone the list fits the screen.
  await page.setViewportSize({ width: 390, height: 844 })
  await page.reload()
  await expect(row(page, 'CCTV Installation Technician')).toBeVisible()
  const box = await list(page).boundingBox()
  expect(box!.width).toBeLessThanOrEqual(390)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
})
