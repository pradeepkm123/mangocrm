import type { Locator, Page } from '@playwright/test'
import { test, expect, signIn } from './fixtures'

/**
 * The shared side sheet and dialog (src/components/ui/dialog.tsx) and the toasts that are drawn over them (src/components/ui/toaster.tsx):
 *
 *   1. A sheet with something typed in it asks "Throw away what you wrote?" before Escape, a click beside it or its Close button throws the words away.
 *      "Keep writing" leaves the sheet and the words as they were; "Throw it away" closes it and puts focus back on the button that opened it. A sheet
 *      with nothing typed closes at once, and a save closes it without a question.
 *   2. A toast never covers the Close button of an open sheet, on a desktop or on a phone.
 *   3. The Close button of a dialog, a sheet and the phone's "All pages" sheet is at least 36 px square on a phone once it has stopped moving
 *      (it is drawn a little small while the panel is still growing into place).
 *
 * The sheet used is the settlement settings (HR): its three fields are real, and a save is answered by the test where a failure is needed.
 */

const opener = (page: Page) => page.getByRole('button', { name: 'Settings', exact: true })
const sheetOf = (page: Page) => page.getByRole('dialog', { name: 'Settlement settings' })
const days = (sheet: Locator) => sheet.getByLabel('Divide the monthly salary by (days)')
const question = (page: Page) => page.getByRole('dialog', { name: 'Throw away what you wrote?' })

/** Every animation that ends (the aurora behind the glass goes on for ever) has ended. */
const still = async (page: Page) => {
  await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => undefined))))
  await page.waitForTimeout(120)
}

test('a sheet with words in it asks before they are thrown away, and keeps them when told to; an empty one closes at once', async ({ page }) => {
  await signIn(page, 'hr@demo.local')
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/hrms/settlements')
  const button = opener(page)
  await expect(button).toBeVisible()
  const sheet = sheetOf(page)

  // Nothing typed: Escape closes it, with no question, and focus goes back to the button that opened it.
  await button.focus()
  await page.keyboard.press('Enter')
  await expect(sheet).toBeVisible()
  await expect(days(sheet)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()
  await expect(question(page)).toHaveCount(0)
  await expect(button).toBeFocused()

  // Something typed: Escape asks. "Keep writing" leaves the sheet as it was, words and all.
  await page.keyboard.press('Enter')
  await expect(sheet).toBeVisible()
  await days(sheet).fill('26')
  await page.keyboard.press('Escape')
  await expect(question(page)).toBeVisible()
  await question(page).getByRole('button', { name: 'Keep writing' }).click()
  await expect(question(page)).toBeHidden()
  await expect(sheet).toBeVisible()
  await expect(days(sheet)).toHaveValue('26')

  // The Close button and a click beside the sheet ask the same question, and "Keep writing" keeps the words each time.
  await sheet.getByRole('button', { name: 'Close' }).click()
  await expect(question(page)).toBeVisible()
  await question(page).getByRole('button', { name: 'Keep writing' }).click()
  await expect(question(page)).toBeHidden()
  await expect(days(sheet)).toHaveValue('26')
  await page.mouse.click(20, 450)
  await expect(question(page)).toBeVisible()
  await question(page).getByRole('button', { name: 'Keep writing' }).click()
  await expect(question(page)).toBeHidden()
  await expect(sheet).toBeVisible()
  await expect(days(sheet)).toHaveValue('26')

  // Throwing them away closes the sheet and focus goes back to the button that opened it.
  await page.keyboard.press('Escape')
  await question(page).getByRole('button', { name: 'Throw it away' }).click()
  await expect(sheet).toBeHidden()
  await expect(question(page)).toBeHidden()
  await expect(button).toBeFocused()

  // Nothing was saved: the sheet opens again with the value it had.
  await button.click()
  await expect(sheet).toBeVisible()
  await expect(days(sheet)).not.toHaveValue('26')

  // Words put back as they were are not "something typed": the question is not asked.
  const before = await days(sheet).inputValue()
  await days(sheet).fill('26')
  await days(sheet).fill(before)
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()
  await expect(question(page)).toHaveCount(0)
})

test('a toast is drawn below the Close button of an open sheet, never over it, on a desktop and on a phone', async ({ page }) => {
  await signIn(page, 'hr@demo.local')
  // The save is refused by the server, so that a toast comes while the sheet stays open.
  await page.route('**/api/v1/hrms/settlements/settings', async (route) => {
    if (route.request().method() !== 'PUT') return route.continue()
    await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ success: false, error: { code: 'INTERNAL', message: 'The settings could not be saved just now' } }) })
  })
  for (const [w, h] of [[1440, 900], [390, 844]] as const) {
    await page.setViewportSize({ width: w, height: h })
    await page.goto('/hrms/settlements')
    await opener(page).click()
    const sheet = sheetOf(page)
    await expect(days(sheet)).toBeVisible()
    await still(page)
    await days(sheet).fill('27')
    await sheet.getByRole('button', { name: 'Save the settings' }).click()
    const toast = page.locator('[data-sonner-toast]').filter({ hasText: 'could not be saved' }).first()
    await expect(toast).toBeVisible()
    await page.waitForTimeout(700)
    const close = sheet.getByRole('button', { name: 'Close' })
    const t = (await toast.boundingBox())!
    const c = (await close.boundingBox())!
    const apart = t.y >= c.y + c.height || t.y + t.height <= c.y || t.x >= c.x + c.width || t.x + t.width <= c.x
    expect(apart, `at ${w}px the toast (${JSON.stringify(t)}) sits over the Close button (${JSON.stringify(c)})`).toBe(true)
    // And the Close button can really be pressed: what is at its middle is the button.
    const hit = await close.evaluate((el) => {
      const r = el.getBoundingClientRect()
      const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
      return Boolean(at && el.contains(at))
    })
    expect(hit, `at ${w}px something else is over the Close button`).toBe(true)
    // It asks first (words are typed), and the toast does not stop it being answered.
    await close.click()
    await expect(question(page)).toBeVisible()
    await question(page).getByRole('button', { name: 'Throw it away' }).click()
    await expect(sheet).toBeHidden()
    await page.waitForTimeout(300)
  }
})

test('on a phone the Close button of a dialog, a sheet and the "All pages" sheet is 36 px or more once it has stopped moving', async ({ page }) => {
  test.setTimeout(90_000)
  await signIn(page, 'hr@demo.local')
  await page.setViewportSize({ width: 390, height: 844 })
  const size = async (close: Locator) => {
    await still(close.page())
    const b = (await close.boundingBox())!
    return { w: Math.round(b.width * 10) / 10, h: Math.round(b.height * 10) / 10 }
  }
  const measured: Record<string, { w: number; h: number }> = {}

  // A dialog.
  await page.goto('/hrms/assets/inventory')
  await page.getByRole('button', { name: 'Register an asset' }).first().click()
  const dialog = page.getByRole('dialog', { name: 'Register an asset' })
  await expect(dialog).toBeVisible()
  measured.dialog = await size(dialog.getByRole('button', { name: 'Close' }).first())
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()

  // A sheet.
  await page.goto('/hrms/settlements')
  await opener(page).click()
  const sheet = sheetOf(page)
  await expect(days(sheet)).toBeVisible()
  measured.sheet = await size(sheet.getByRole('button', { name: 'Close' }))
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()

  // The phone's "All pages" sheet.
  // The tab's name carries its count of things waiting ("More, 36 ...").
  await page.getByRole('button', { name: /^More\b/ }).click()
  const pages = page.getByRole('dialog', { name: 'All pages' })
  await expect(pages).toBeVisible()
  measured.allPages = await size(pages.getByRole('button', { name: 'Close' }))

  for (const [name, m] of Object.entries(measured)) {
    expect(m.w, `the ${name} Close button is ${m.w} x ${m.h}`).toBeGreaterThanOrEqual(35.9)
    expect(m.h, `the ${name} Close button is ${m.w} x ${m.h}`).toBeGreaterThanOrEqual(35.9)
  }
  if (process.env.UI_SHEET_SIZES) console.log('CLOSE SIZES', JSON.stringify(measured))
})
