import { test, expect } from './fixtures'

/**
 * The sign-in panel's "One connected workspace" story: the MangoFlo name and tagline, the cards arriving
 * in order on a 15-second loop, pause / play, a still picture for people who ask for less motion,
 * and a panel that stays filled on a wide screen.
 */
test.describe('sign-in story', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  test('plays the cards in order on a 15-second loop, and pauses and plays again', async ({ page, problems }) => {
    void problems
    test.setTimeout(40_000)
    await page.goto('/login')
    await expect(page).toHaveTitle('MangoFlo')
    await expect(page.locator('aside').getByText('MangoFlo', { exact: true })).toBeVisible()
    await expect(page.locator('aside').getByText('Smarter CRM. Stronger Business.')).toBeVisible()
    await expect(page.getByText('One workspace. Every possibility.')).toBeVisible()

    const story = page.locator('.mf-story')
    await expect(story).toBeVisible()
    // An illustration: hidden from screen readers by its wrapper.
    expect(await page.locator('[aria-hidden="true"]:has(.mf-story)').count()).toBe(1)
    const opacity = (cls: string) => story.locator(`.${cls}`).evaluate((el) => Number(getComputedStyle(el).opacity))
    const loop = (cls: string) => story.locator(`.${cls}`).evaluate((el) => getComputedStyle(el).animationDuration)
    for (const c of ['mf-lead', 'mf-invoice', 'mf-team', 'mf-done']) expect(await loop(c)).toBe('15s')

    // At the start only the dashboard is out; the lead arrives first and "All up to date" last.
    expect(await opacity('mf-lead')).toBeLessThan(0.2)
    expect(await opacity('mf-done')).toBeLessThan(0.2)
    await expect.poll(() => opacity('mf-lead'), { timeout: 6_000 }).toBeGreaterThan(0.9)
    expect(await opacity('mf-done')).toBeLessThan(0.2)
    await expect(story.getByText('New lead captured')).toBeAttached()

    // Pause stops the story and its progress line; play starts them again.
    const progress = page.locator('.mf-progress > span')
    expect(await progress.evaluate((el) => getComputedStyle(el).animationDuration)).toBe('15s')
    await page.getByRole('button', { name: 'Pause the animation' }).click()
    await expect(story).toHaveAttribute('data-paused', 'true')
    const before = await progress.evaluate((el) => el.getBoundingClientRect().width)
    await page.waitForTimeout(800)
    expect(await progress.evaluate((el) => el.getBoundingClientRect().width)).toBe(before)
    expect(await story.locator('.mf-lead').evaluate((el) => getComputedStyle(el).animationPlayState)).toBe('paused')
    await page.getByRole('button', { name: 'Play the animation' }).click()
    await expect(story).not.toHaveAttribute('data-paused', 'true')
    await page.waitForTimeout(400)
    expect(await progress.evaluate((el) => el.getBoundingClientRect().width)).not.toBe(before)
  })

  test('shows the finished picture, still, to people who ask for less motion', async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' })
    const page = await ctx.newPage()
    await page.goto('/login')
    const story = page.locator('.mf-story')
    await expect(story).toBeVisible()
    for (const c of ['mf-lead', 'mf-invoice', 'mf-team', 'mf-done']) {
      expect(await story.locator(`.${c}`).evaluate((el) => [getComputedStyle(el).animationName, Number(getComputedStyle(el).opacity)])).toEqual(['none', 1])
    }
    await expect(page.getByRole('button', { name: 'Pause the animation' })).toBeHidden()
    await ctx.close()
  })

  test('fills the brand panel on a wide screen, centred', async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 2560, height: 1290 } })
    const page = await ctx.newPage()
    await page.goto('/login')
    const stage = page.locator('.mf-story')
    await expect(stage).toBeVisible()
    const panel = (await page.locator('aside').boundingBox())!
    const story = (await stage.boundingBox())!
    expect(story.width).toBeGreaterThan(panel.width * 0.75)
    const gapLeft = story.x - panel.x
    const gapRight = panel.x + panel.width - (story.x + story.width)
    expect(Math.abs(gapLeft - gapRight)).toBeLessThan(24)
    await ctx.close()
  })
})
