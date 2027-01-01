import { test, expect, signIn } from './fixtures'
import type { Page } from '@playwright/test'

/**
 * The Helper. Every kind of login gets a full page laid out like a chat assistant: staff at /helper, vendors, distributors
 * and dealers at /portal/helper, customers at /my/<company>/helper. A rail with New chat, the whole process and recent
 * chats, a greeting, an ask box with a mic, and questions to start from. Its answers are step by step, from the guide of
 * the signed-in account only.
 */
const helperButton = (page: Page) => page.getByRole('button', { name: /Open the Helper/ }).filter({ visible: true }).first()
const panel = (page: Page) => page.getByRole('dialog').filter({ has: page.getByRole('button', { name: 'Close the Helper' }) })
// The page is loaded when its button is pressed (the old screen stays until it has arrived): allow for a busy machine.
const ARRIVES = { timeout: 15_000 }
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
    await expect(page.getByRole('heading', { level: 1 })).toContainText(/^Hello, /, ARRIVES)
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

  test('how to create a login for a new vendor, distributor or dealer is a guide of its own, and adding a partner still has its own', async ({ page, problems }) => {
    void problems
    await signIn(page, 'admin@demo.local')
    await page.goto('/helper')
    const log = page.getByRole('log')
    await ask(page, 'How Can I Create the new Vendor, Distributor, Dealer Login Portal')
    const guide = log.getByRole('article', { name: /Create a login for a new distributor, dealer or vendor/ })
    await expect(guide).toContainText('0 of 6 done', ARRIVES)
    // Both ways in: a distributor or dealer from Partners, a vendor from Billing, then the invitation.
    await expect(guide).toContainText('Add a partner')
    await expect(guide).toContainText('Billing → Vendors')
    await expect(guide).toContainText('Partner portal')
    await expect(guide).toContainText('Give a login')
    await expect(guide).toContainText('Send invitation')
    await expect(guide).toContainText('Send again')
    await expect(guide).toContainText('Only the Super Admin gives partner logins')
    // Said another way, it is the same guide.
    await ask(page, 'how do i give a dealer a login')
    await expect(log.getByRole('article', { name: /Create a login for a new distributor, dealer or vendor/ })).toHaveCount(2)
    // Adding, moving and switching off a partner is the Partners guide.
    await ask(page, 'how do i add a distributor')
    await expect(log.getByRole('article', { name: /Add distributors, dealers and vendors, and give them logins/ })).toHaveCount(1)
    // "Open" goes to the real page.
    await guide.first().getByRole('link', { name: /^Open Partners/ }).click()
    await expect(page).toHaveURL(/\/partners/)
  })
})

test.describe('Helper page (vendor, distributor and dealer logins)', () => {
  for (const kind of ['vendor', 'distributor', 'dealer']) {
    test(`a ${kind} login gets the same page, with guidance for its own portal`, async ({ page, problems }) => {
      void problems
      await signIn(page, `${kind}@demo.local`)
      await helperButton(page).click()
      await expect(page).toHaveURL(/\/portal\/helper$/)
      await expect(page.getByRole('heading', { level: 1 })).toContainText(/^Hello, /, ARRIVES)
      await expect(box(page)).toBeFocused()
      // The panel is not used any more.
      await expect(panel(page)).toBeHidden()
      // A question to start from is answered step by step.
      await page.getByRole('button', { name: /^How do I / }).first().click()
      const guide = page.getByRole('log').getByRole('article').first()
      await expect(guide).toContainText('Step by step')
      await guide.getByRole('button', { name: /^Step 1(,|$)/ }).click()
      await expect(guide).toContainText('1 of ')
      await page.getByRole('button', { name: 'Back to your portal' }).click()
      await expect(page).not.toHaveURL(/\/helper/)
      await expect(page).toHaveURL(/\/portal/)
    })
  }

  test('a distributor login gets its own guide, never the company staff guide', async ({ page, problems }) => {
    void problems
    await signIn(page, 'distributor@demo.local')
    await page.goto('/portal/helper')
    await expect(page.getByRole('heading', { level: 1 })).toContainText(/^Hello, /)
    // A staff-only task is not in this account's guide.
    await ask(page, 'how do i give a login to a vendor')
    await expect(page.getByRole('log')).not.toContainText('Add distributors, dealers and vendors')
    // Partners have no Mango to ask: the page does not offer it.
    await expect(page.getByRole('button', { name: 'Ask Mango' })).toHaveCount(0)
    await ask(page, 'add a dealer')
    const open = page.getByRole('log').getByRole('link', { name: /^Open Selling/ }).last()
    await expect(open).toBeVisible()
    await open.click()
    await expect(page).toHaveURL(/\/portal\/selling/)
  })

  test('on a phone the floating Helper button opens the page, and the menu drawer leads back to the chats', async ({ page, problems }) => {
    void problems
    await page.setViewportSize({ width: 390, height: 800 })
    await signIn(page, 'dealer@demo.local')
    await helperButton(page).click()
    await expect(page).toHaveURL(/\/portal\/helper$/)
    await expect(page.getByRole('heading', { level: 1 })).toContainText(/^Hello, /, ARRIVES)
    await ask(page, 'how do i see what i owe')
    await expect(page.getByRole('log').getByRole('article').first()).toContainText('Step by step')
    // The rail is a drawer on a phone.
    await page.getByRole('button', { name: 'Open the menu' }).click()
    await expect(page.getByRole('navigation', { name: 'Recent chats' })).toContainText('how do i see what i owe')
  })

  test('opened straight from the address bar, the way back is the portal home', async ({ page, problems }) => {
    void problems
    await signIn(page, 'vendor@demo.local')
    await page.goto('/portal/helper')
    await page.getByRole('button', { name: 'Close the Helper and go back' }).click()
    await expect(page).toHaveURL(/\/portal\/?$/)
  })
})

test.describe('Helper page (customers)', () => {
  const info = { company: { name: 'Demo Shop', phone: '', email: '' }, signIn: { sms: false, email: true } }

  test('a customer gets the page from the floating Helper button, signed in or not, with links into their own pages', async ({ page, problems }) => {
    void problems
    await page.route(/\/api\/v1\/my\/demo-shop$/, (route) => route.fulfill({ json: { data: info } }))
    await page.goto('/my/demo-shop')
    await helperButton(page).click()
    await expect(page).toHaveURL(/\/my\/demo-shop\/helper$/)
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Hello, there', ARRIVES)
    await expect(page.getByText('Ask how to do anything on the Demo Shop pages')).toBeVisible()
    await ask(page, 'how do i check a warranty')
    const log = page.getByRole('log')
    await expect(log.getByRole('article').first()).toContainText('Step by step')
    // The link goes into the company's own pages, whoever is looking.
    await expect(log.getByRole('link', { name: /^Open / }).first()).toHaveAttribute('href', '/my/demo-shop/warranty')
    await page.getByRole('button', { name: 'Back to Demo Shop' }).click()
    await expect(page).toHaveURL(/\/my\/demo-shop\/?$/)
  })

  test('a link to pages that are not open goes to the customer pages, which explain it', async ({ page, problems }) => {
    await page.route(/\/api\/v1\/my\/closed-shop$/, (route) => route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: 'No such company' } } }))
    await page.goto('/my/closed-shop/helper')
    await expect(page).toHaveURL(/\/my\/closed-shop\/?$/)
    await expect(page.getByText('These pages are not open')).toBeVisible()
    // The 404 above is the one this test provokes: the browser reports it, nothing else may be reported.
    problems.splice(0, problems.length, ...problems.filter((p) => !/status of 404/.test(p)))
  })
})

/**
 * The mic. A test browser cannot listen, so the browser's speech recognition is replaced by one that "hears" a
 * fixed sentence: part of it first, then all of it (as the real one does; 'hold' stops after the part), or fails as a real one does.
 */
const fakeSpeech = async (page: Page, mode: 'hear' | 'hold' | 'denied' | 'silent' | 'none') =>
  page.addInitScript((m) => {
    const w = window as unknown as Record<string, unknown>
    delete w.SpeechRecognition
    delete w.webkitSpeechRecognition
    if (m === 'none') return
    class Fake {
      lang = ''
      interimResults = false
      maxAlternatives = 1
      continuous = false
      onresult: ((e: unknown) => void) | null = null
      onerror: ((e: { error: string }) => void) | null = null
      onend: (() => void) | null = null
      start() {
        const heard = (text: string, isFinal: boolean) => ({ results: [Object.assign([{ transcript: text }], { isFinal })] })
        setTimeout(() => {
          if (m === 'denied') { this.onerror?.({ error: 'not-allowed' }); this.onend?.(); return }
          if (m === 'silent') { this.onerror?.({ error: 'no-speech' }); this.onend?.(); return }
          this.onresult?.(heard('how do i check', false))
          // 'hold': the person has said the first words and is still talking, until they tap the mic.
          if (m === 'hold') return
          setTimeout(() => { this.onresult?.(heard('how do i check in', true)); setTimeout(() => this.onend?.(), 40) }, 400)
        }, 60)
      }
      stop() { setTimeout(() => this.onend?.(), 0) }
      abort() { this.stop() }
    }
    w.webkitSpeechRecognition = Fake
  }, mode)

test.describe('Helper mic', () => {
  test('say a question and it is answered at once: what is heard fills the box, nothing to press', async ({ page, problems }) => {
    void problems
    await fakeSpeech(page, 'hear')
    await signIn(page, 'hr@demo.local')
    await page.goto('/helper')
    await page.getByRole('button', { name: 'Ask by voice' }).click()
    await expect(page.getByRole('button', { name: 'Stop listening and ask' })).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByRole('status').filter({ hasText: 'Listening' })).toBeVisible()
    // Live words first ...
    await expect(box(page)).toHaveValue('how do i check')
    // ... then the whole sentence is asked on its own, and the answer is the guide for it.
    const log = page.getByRole('log')
    await expect(log).toContainText('how do i check in')
    await expect(log.getByRole('article', { name: /Check in and check out/ })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Ask by voice' })).toHaveAttribute('aria-pressed', 'false')
    await expect(box(page)).toHaveValue('')
    await expect(page.getByRole('navigation', { name: 'Recent chats' })).toContainText('how do i check in')
  })

  test('the mic works the same on a partner page, and a tap ends the listening early', async ({ page, problems }) => {
    void problems
    await fakeSpeech(page, 'hold')
    await signIn(page, 'dealer@demo.local')
    await page.goto('/portal/helper')
    await page.getByRole('button', { name: 'Ask by voice' }).click()
    await expect(box(page)).toHaveValue('how do i check')
    // Tapping the mic again means "that is all": what was heard so far is asked.
    await page.getByRole('button', { name: 'Stop listening and ask' }).click()
    await expect(page.getByRole('log')).toContainText('how do i check')
    await expect(page.getByRole('button', { name: 'Ask by voice' })).toHaveAttribute('aria-pressed', 'false')
  })

  test('when it cannot listen it says why and asks nothing', async ({ page, problems }) => {
    void problems
    await fakeSpeech(page, 'denied')
    await signIn(page, 'hr@demo.local')
    await page.goto('/helper')
    await page.getByRole('button', { name: 'Ask by voice' }).click()
    await expect(page.getByRole('status')).toContainText('Microphone permission is off for this site.')
    await expect(page.getByRole('button', { name: 'Ask by voice' })).toHaveAttribute('aria-pressed', 'false')
    await expect(page.getByRole('log')).toHaveCount(0)
  })

  test('when nothing is said it says so, and the box stays free for typing', async ({ page, problems }) => {
    void problems
    await fakeSpeech(page, 'silent')
    await signIn(page, 'hr@demo.local')
    await page.goto('/helper')
    await page.getByRole('button', { name: 'Ask by voice' }).click()
    await expect(page.getByRole('status')).toContainText('I did not hear anything. Try again.')
    await ask(page, 'how do i apply for leave')
    await expect(page.getByRole('log').getByRole('article', { name: /Apply for leave/ })).toBeVisible()
  })

  test('a browser without speech recognition shows no mic, and typing still works', async ({ page, problems }) => {
    void problems
    await fakeSpeech(page, 'none')
    await signIn(page, 'hr@demo.local')
    await page.goto('/helper')
    await expect(box(page)).toBeVisible()
    await expect(page.getByRole('button', { name: 'Ask by voice' })).toHaveCount(0)
    await ask(page, 'how do i apply for leave')
    await expect(page.getByRole('log').getByRole('article', { name: /Apply for leave/ })).toBeVisible()
  })
})

/**
 * Reading aloud. A test browser cannot be heard, so the browser's speech is replaced by one that records what it is
 * asked to say (`__said`, a sentence or two at a time) and takes a moment over each, as a voice does. `broken` is a
 * voice that fails, `none` a browser without one.
 */
type Voice = { __said: string[]; __cancels: number }
const fakeVoice = async (page: Page, mode: 'works' | 'broken' | 'none') =>
  page.addInitScript((m) => {
    const w = window as unknown as Voice & Record<string, unknown>
    if (m === 'none') {
      Object.defineProperty(w, 'SpeechSynthesisUtterance', { value: undefined, configurable: true })
      return
    }
    w.__said = []
    w.__cancels = 0
    class Utterance {
      lang = ''
      voice: unknown = null
      rate = 1
      onstart: ((e: unknown) => void) | null = null
      onend: ((e: unknown) => void) | null = null
      onerror: ((e: { error: string }) => void) | null = null
      constructor(public text: string) {}
    }
    w.SpeechSynthesisUtterance = Utterance
    let timer: ReturnType<typeof setTimeout> | undefined
    const synth = {
      paused: false,
      speaking: false,
      getVoices: () => [{ lang: 'en-IN', name: 'Test voice' }],
      addEventListener() {},
      removeEventListener() {},
      resume() {},
      speak(u: Utterance) {
        if (m === 'broken') { setTimeout(() => u.onerror?.({ error: 'synthesis-failed' }), 10); return }
        setTimeout(() => {
          u.onstart?.({})
          w.__said.push(u.text)
          timer = setTimeout(() => u.onend?.({}), 250)
        }, 20)
      },
      cancel() { w.__cancels += 1; clearTimeout(timer) },
    }
    Object.defineProperty(w, 'speechSynthesis', { value: synth, configurable: true })
  }, mode)
const said = (page: Page) => page.evaluate(() => (window as unknown as Voice).__said.join(' '))
const cancels = (page: Page) => page.evaluate(() => (window as unknown as Voice).__cancels)
const readAloud = (page: Page) => page.getByRole('button', { name: 'Read answers aloud' })

test.describe('Helper reads answers aloud', () => {
  test('an answer to a spoken question is read aloud, step by step, and can be stopped', async ({ page, problems }) => {
    void problems
    await fakeSpeech(page, 'hear')
    await fakeVoice(page, 'works')
    await signIn(page, 'hr@demo.local')
    await page.goto('/helper')
    await page.getByRole('button', { name: 'Ask by voice' }).click()
    const log = page.getByRole('log')
    await expect(log.getByRole('article', { name: /Check in and check out/ })).toBeVisible()
    // It speaks the title, then each step announced by its number, with no markup read out.
    await expect.poll(() => said(page)).toContain('Check in and check out')
    await expect.poll(() => said(page)).toContain('Step 1.')
    await expect(page.getByRole('status')).toContainText('Reading the answer aloud')
    await expect(log.getByRole('button', { name: 'Stop reading' })).toBeVisible()
    expect(await said(page)).not.toContain('**')
    // Tapping Stop ends it; nothing more is said afterwards.
    const before = await cancels(page)
    await log.getByRole('button', { name: 'Stop reading' }).click()
    await expect(log.getByRole('button', { name: 'Read this answer aloud' })).toBeVisible()
    expect(await cancels(page)).toBeGreaterThan(before)
    const heard = await said(page)
    await page.waitForTimeout(700)
    expect(await said(page)).toBe(heard)
    await expect(page.getByRole('status')).not.toContainText('Reading the answer aloud')
    // And the step that was highlighted is no longer.
    await expect(page.locator('[aria-current="step"]')).toHaveCount(0)
  })

  test('a typed question is not read aloud until the switch is on, and the switch is remembered', async ({ page, problems }) => {
    void problems
    await fakeVoice(page, 'works')
    await signIn(page, 'hr@demo.local')
    await page.goto('/helper')
    await expect(readAloud(page)).toHaveAttribute('aria-pressed', 'false')
    await ask(page, 'how do i apply for leave')
    await expect(page.getByRole('log').getByRole('article', { name: /Apply for leave/ })).toBeVisible()
    await page.waitForTimeout(600)
    expect(await said(page)).toBe('')

    await readAloud(page).click()
    await expect(readAloud(page)).toHaveAttribute('aria-pressed', 'true')
    await ask(page, 'how do i check in')
    await expect.poll(() => said(page)).toContain('Check in and check out')
    // Remembered in this browser.
    await page.reload()
    await expect(readAloud(page)).toHaveAttribute('aria-pressed', 'true', ARRIVES)
    // Turning it off stops what is being read.
    await ask(page, 'how do i apply for leave')
    await expect.poll(() => said(page)).toContain('Apply for leave')
    await readAloud(page).click()
    await expect(page.getByRole('status')).not.toContainText('Reading the answer aloud')
  })

  test('Listen reads one answer on request, and starting the mic stops the reading', async ({ page, problems }) => {
    void problems
    await fakeSpeech(page, 'hold')
    await fakeVoice(page, 'works')
    await signIn(page, 'hr@demo.local')
    await page.goto('/helper')
    await ask(page, 'how do i apply for leave')
    const log = page.getByRole('log')
    await log.getByRole('button', { name: 'Read this answer aloud' }).click()
    await expect.poll(() => said(page)).toContain('Apply for leave')
    await expect(log.getByRole('button', { name: 'Stop reading' })).toBeVisible()
    // The mic must not hear the Helper talking.
    await page.getByRole('button', { name: 'Ask by voice' }).click()
    await expect(page.getByRole('button', { name: 'Stop listening and ask' })).toBeVisible()
    await expect(log.getByRole('button', { name: 'Read this answer aloud' })).toBeVisible()
  })

  test('where the browser cannot speak, nothing about reading aloud is offered', async ({ page, problems }) => {
    void problems
    await fakeVoice(page, 'none')
    await signIn(page, 'hr@demo.local')
    await page.goto('/helper')
    await ask(page, 'how do i apply for leave')
    await expect(page.getByRole('log').getByRole('article', { name: /Apply for leave/ })).toBeVisible()
    await expect(readAloud(page)).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Read this answer aloud' })).toHaveCount(0)
  })

  test('when the voice fails it says so, and the answer is still on the screen', async ({ page, problems }) => {
    void problems
    await fakeVoice(page, 'broken')
    await signIn(page, 'hr@demo.local')
    await page.goto('/helper')
    await ask(page, 'how do i apply for leave')
    await page.getByRole('log').getByRole('button', { name: 'Read this answer aloud' }).click()
    await expect(page.getByRole('status')).toContainText('I cannot speak out loud in this browser right now')
    await expect(page.getByRole('log').getByRole('article', { name: /Apply for leave/ })).toBeVisible()
  })

  test('a partner hears its own guide read aloud too', async ({ page, problems }) => {
    void problems
    await fakeSpeech(page, 'hear')
    await fakeVoice(page, 'works')
    await signIn(page, 'dealer@demo.local')
    await page.goto('/portal/helper')
    await page.getByRole('button', { name: 'Ask by voice' }).click()
    await expect(page.getByRole('log')).toContainText('how do i check in')
    // Whatever the guide says for this login, it is said the same way: the reply starts with the answer's own words.
    await expect.poll(() => said(page)).not.toBe('')
    await expect(page.getByRole('log').getByRole('button', { name: /^(Stop reading|Read this answer aloud)$/ })).toBeVisible()
  })
})

test.describe('Helper follows its voice on the screen', () => {
  // The label of the step card's highlighted step ("Step 3"), or null when none is.
  const highlighted = (page: Page) => page.evaluate(() => document.querySelector('[aria-current="step"] button')?.getAttribute('aria-label') ?? null)

  test('the step being read is highlighted, moves on with the voice, and is gone when it ends', async ({ page, problems }) => {
    void problems
    await fakeSpeech(page, 'hear')
    await fakeVoice(page, 'works')
    await signIn(page, 'hr@demo.local')
    await page.goto('/helper')
    await page.getByRole('button', { name: 'Ask by voice' }).click()
    const log = page.getByRole('log')
    await expect(log.getByRole('article', { name: /Check in and check out/ })).toBeVisible()
    // Watch the highlight until the reading is over (the Listen button is back): each step once, in order.
    const seen: string[] = []
    await expect
      .poll(
        async () => {
          const label = await highlighted(page)
          if (label && seen[seen.length - 1] !== label) seen.push(label)
          return log.getByRole('button', { name: 'Read this answer aloud' }).count()
        },
        { timeout: 25_000, intervals: [30] },
      )
      .toBe(1)
    expect(seen.length).toBeGreaterThanOrEqual(6)
    expect(seen).toEqual(seen.map((_, i) => `Step ${i + 1}`))
    await expect(page.locator('[aria-current="step"]')).toHaveCount(0)
    await expect(page.getByRole('status')).not.toContainText('Reading the answer aloud')
  })

  test('the status line says which step is being read', async ({ page, problems }) => {
    void problems
    await fakeSpeech(page, 'hear')
    await fakeVoice(page, 'works')
    await signIn(page, 'hr@demo.local')
    await page.goto('/helper')
    await page.getByRole('button', { name: 'Ask by voice' }).click()
    await expect(page.getByRole('status')).toContainText(/Reading the answer aloud: step [1-6]\./)
  })

  test('the highlighted step is brought into view when it is below the fold', async ({ page, problems }) => {
    void problems
    await page.setViewportSize({ width: 1100, height: 520 })
    await fakeSpeech(page, 'hear')
    await fakeVoice(page, 'works')
    await signIn(page, 'hr@demo.local')
    await page.goto('/helper')
    await page.getByRole('button', { name: 'Ask by voice' }).click()
    const log = page.getByRole('log')
    await expect(log.getByRole('article', { name: /Check in and check out/ })).toBeVisible()
    const last = log.getByRole('button', { name: /^Step 6/ })
    // In this small window the last step starts off the screen; the voice brings it in when it gets there.
    await expect(last).not.toBeInViewport()
    await expect.poll(() => highlighted(page), { timeout: 25_000, intervals: [30] }).toBe('Step 6')
    await expect(last).toBeInViewport()
  })
})
