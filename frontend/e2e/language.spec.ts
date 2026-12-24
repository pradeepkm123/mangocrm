import type { Locator } from '@playwright/test'
import { test, expect, signIn } from './fixtures'
import { sentenceLang, unwake, WAKE } from '../src/features/help/lang'

/**
 * Each sentence is answered in the language it was said in: an English question, then a Tamil one
 * (answered in Tamil), then Hindi in English letters (answered in Hindi), then English again.
 * Also the language guess itself and the Tamil and Hindi wake phrases.
 */
const TAMIL = /[\u0B80-\u0BFF]/
const DEVANAGARI = /[\u0900-\u097F]/
const lastBot = (panel: Locator) => panel.locator('[data-msg="bot"]').last()

test.describe('Mango languages', () => {
  test('the language of each sentence, and the wake phrases', () => {
    expect(sentenceLang('Who is absent today?')).toBe('en')
    expect(sentenceLang('இன்று யார் வரவில்லை?', 'en')).toBe('ta')
    expect(sentenceLang('आज कौन नहीं आया?', 'en')).toBe('hi')
    expect(sentenceLang('aaj kitna collection hua', 'en')).toBe('hi')
    expect(sentenceLang('inniki evvalavu sales irukku', 'en')).toBe('ta')
    // Nothing to go on: the conversation's language stays.
    expect(sentenceLang('5000', 'ta')).toBe('ta')
    expect(sentenceLang('yes', 'hi')).toBe('hi')
    expect(sentenceLang('sari', 'en')).toBe('ta')
    for (const [said, rest] of [
      ['Hey Mango, who is absent today', 'who is absent today'],
      ['vanakkam mango inniki sales', 'inniki sales'],
      ['ஹே மேங்கோ இன்று யார் வரவில்லை', 'இன்று யார் வரவில்லை'],
      ['नमस्ते मैंगो आज कौन नहीं आया', 'आज कौन नहीं आया'],
    ]) {
      expect(said.match(WAKE)?.[1]).toBe(rest)
      expect(unwake(said)).toBe(rest)
    }
    expect('I ate a mango today'.match(WAKE)).toBeNull()
  })

  test('a Tamil sentence after an English one is answered in Tamil', async ({ page, problems }) => {
    void problems
    test.setTimeout(90_000)
    await signIn(page, 'admin@demo.local')
    await page.getByRole('button', { name: /help$/i }).click()
    const panel = page.getByRole('dialog', { name: /help/i })
    const ask = async (q: string) => {
      const n = await panel.locator('[data-msg="bot"]').count()
      await panel.getByLabel('Ask a question').fill(q)
      await panel.getByRole('button', { name: 'Send' }).click()
      await expect(panel.locator('[data-msg="bot"]')).toHaveCount(n + 1)
      await expect(lastBot(panel)).not.toContainText('Looking it up')
      return (await lastBot(panel).innerText()).trim()
    }
    const en = await ask('Who is absent today?')
    expect(en).not.toMatch(TAMIL)
    const ta = await ask('இன்று யார் வரவில்லை?')
    expect(ta).toMatch(TAMIL)
    const hi = await ask('aaj kaun absent hai')
    expect(hi).toMatch(DEVANAGARI)
    const back = await ask('Who is absent today?')
    expect(back).not.toMatch(TAMIL)
    expect(back).not.toMatch(DEVANAGARI)
  })
})
