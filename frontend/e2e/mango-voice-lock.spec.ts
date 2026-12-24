import { chromium, type Locator, type Page } from '@playwright/test'
import { test, expect, signIn } from './fixtures'
import { fakeSpeech } from './speech'
import { fakeMic, voiceFile } from './voices'

/**
 * The voice lock, with real sound: Chromium's fake microphone plays a made-up voice (voices.ts) while
 * speech recognition is stood in for (speech.ts). The owner sets up their voice (consent, three
 * sentences), voice mode answers that voice, and a second browser playing another voice for the same
 * person is refused, three times, then voice mode stops. The profile is deleted at the end.
 */

// This file's browser: its microphone plays the deeper made-up voice, the owner's.
test.use({ launchOptions: { args: fakeMic(voiceFile('low')) }, permissions: ['microphone'] })

async function openMango(page: Page) {
  await page.getByRole('button', { name: /help$/i }).click()
  const panel = page.getByRole('dialog', { name: /help/i })
  await expect(panel).toBeVisible()
  return panel
}
const lastBot = (panel: Locator) => panel.locator('[data-msg="bot"]').last()
const voicePanel = (page: Page) => page.locator('section', { has: page.getByRole('heading', { name: 'Mango voice', exact: true }) })

/** Profile → Mango voice with no voice profile: one left from an earlier run is deleted. */
async function noVoiceProfile(page: Page) {
  await page.goto('/profile')
  // Once the panel has loaded: Delete when a profile is set up, else Set up my voice.
  const either = voicePanel(page).getByRole('button', { name: /^(Delete|Set up my voice)$/ })
  await expect(either).toBeVisible()
  if ((await either.textContent())?.includes('Delete')) {
    await either.click()
    await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click()
    await expect(page.getByText('Your voice profile is deleted')).toBeVisible()
  }
  await expect(voicePanel(page).getByRole('button', { name: 'Set up my voice' })).toBeVisible()
}
 
test.describe('Mango voice lock', () => {
  test.setTimeout(120_000)

  test('answers only the voice that was set up, and refuses another', async ({ page, problems, baseURL }) => {
    void problems
    const { hear } = await fakeSpeech(page)
    await signIn(page, 'admin@demo.local')
    let other: Awaited<ReturnType<typeof chromium.launch>> | null = null
    try {
      // Set up the voice: consent, then three sentences read aloud.
      await noVoiceProfile(page)
      await voicePanel(page).getByRole('button', { name: 'Set up my voice' }).click()
      const dialog = page.getByRole('dialog', { name: 'Set up your Mango voice' })
      await expect(dialog).toContainText('encrypted on the server. No recording is kept')
      await dialog.getByLabel('I agree to Mango keeping my voice profile').click()
      for (let i = 0; i < 3; i++) {
        await dialog.getByRole('button', { name: `Read sentence ${i + 1}` }).click()
        await expect(dialog.getByRole('button', { name: 'Listening… tap when done' })).toBeVisible()
        const sentence = (await dialog.locator('li').nth(i).locator('span').last().textContent())!.replace(/[“”]/g, '')
        await page.waitForTimeout(3500)
        await hear(sentence)
      }
      await expect(page.getByText('Your voice profile is set up')).toBeVisible()
      await expect(voicePanel(page).getByText('Voice set up')).toBeVisible()
      await expect(voicePanel(page).getByRole('switch', { name: 'Answer only my voice in voice mode' })).toBeChecked()

      // The same voice in voice mode: answered.
      const panel = await openMango(page)
      await panel.getByRole('button', { name: 'Talk with Mango (voice mode)' }).click()
      const bar = panel.getByRole('group', { name: 'Voice mode' })
      await expect(bar.getByRole('status')).toHaveText('Listening…')
      await page.waitForTimeout(3500)
      await hear('show all pending enquiries')
      await expect(lastBot(panel)).toContainText('Pending enquiries')
      await expect(bar.getByRole('status')).toHaveText('Listening…')
      // A later turn too, with the waveform's microphone open the whole time: still answered.
      await page.waitForTimeout(3500)
      await hear('compare this month’s sales with last month')
      await expect(lastBot(panel)).toContainText('Sales:')
      await expect(bar.getByRole('status')).toHaveText('Listening…')
      await hear('stop')
      await expect(bar).toBeHidden()

      // Another browser, signed in as the same person, whose microphone plays a different voice.
      other = await chromium.launch({ args: fakeMic(voiceFile('high')) })
      const ctx = await other.newContext({ baseURL, permissions: ['microphone'], viewport: { width: 1440, height: 900 } })
      const page2 = await ctx.newPage()
      const errors: string[] = []
      page2.on('pageerror', (e) => errors.push(e.message))
      const speech2 = await fakeSpeech(page2)
      await signIn(page2, 'admin@demo.local')
      const panel2 = await openMango(page2)
      await panel2.getByRole('button', { name: 'Talk with Mango (voice mode)' }).click()
      const bar2 = panel2.getByRole('group', { name: 'Voice mode' })
      for (let i = 0; i < 3; i++) {
        await expect(bar2.getByRole('status')).toHaveText('Listening…')
        await page2.waitForTimeout(3500)
        await speech2.hear('show all outstanding payments')
        if (i < 2) await expect(lastBot(panel2)).toContainText('That didn’t sound like you')
      }
      await expect(lastBot(panel2)).toContainText('Voice mode stopped: that didn’t sound like you three times.')
      await expect(bar2).toBeHidden()
      await expect(panel2.getByText('Outstanding payments', { exact: true })).toHaveCount(0)
      expect(errors).toEqual([])
    } finally {
      await other?.close()
      // Leave no voice profile behind for other tests.
      await noVoiceProfile(page)
    }
  })
})
