import { test, expect, signIn, openTodo, PASSWORD } from './fixtures'

/**
 * To-dos with proof, in the app: one marked done without its photo stays open, waiting for proof;
 * with the photo it is done. The giver checks the proof someone else sent. Suggestions of who could
 * take a to-do come with their reasons; HR sees the team's skills.
 */
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex')
const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })

test.describe('To-dos: proof, checking it, suggestions', () => {
  test.use({ actionTimeout: 15_000 })
  test('done without proof waits for it; the giver checks proof; suggestions give reasons', async ({ page, playwright }) => {
    test.setTimeout(120_000)
    const authed = page.waitForRequest((r) => r.url().includes('/api/v1/') && !!r.headers().authorization)
    await signIn(page, 'admin@demo.local')
    const h = { headers: { authorization: (await authed).headers().authorization } }
    const stamp = Date.now()
    const made: string[] = []
    try {
      // Someone else finishes a to-do the admin gave, with a photo. (Their own request context: signing
      // in through the page's would replace the page's session cookie.)
      const other = await playwright.request.newContext({ baseURL: new URL(page.url()).origin })
      const login = (await (await other.post('/api/v1/auth/login', { data: { email: 'sales@demo.local', password: PASSWORD } })).json()).data
      const s = { headers: { authorization: `Bearer ${login.accessToken}` } }
      const given = (await (await page.request.post('/api/v1/tasks', { ...h, data: { title: `Photo of the fitted camera ${stamp}`, date: today, assigneeId: login.user.id, proofNeed: 'photo' } })).json()).data
      made.push(given.id)
      const file = (await (await other.post('/api/v1/files', { ...s, multipart: { purpose: 'task.proof', file: { name: 'camera.png', mimeType: 'image/png', buffer: PNG } } })).json()).data
      const sent = (await (await other.patch(`/api/v1/tasks/${given.id}`, { ...s, data: { done: true, proof: { fileIds: [file.id] } } })).json()).data
      expect(sent.verify.state).toBe('waiting_check')
      await other.dispose()

      const own = (await (await page.request.post('/api/v1/tasks', { ...h, data: { title: `Shelf photo ${stamp}`, date: today, proofNeed: 'photo' } })).json()).data
      made.push(own.id)

      await openTodo(page)
      // My own: ticked without the photo, it stays open, waiting for proof.
      const mine = page.locator('li', { hasText: `Shelf photo ${stamp}` })
      await mine.getByLabel(`Mark "Shelf photo ${stamp}" done`).click()
      const finish = page.getByRole('dialog', { name: 'Finish with proof' })
      await expect(finish).toContainText('needs a photo')
      await finish.getByRole('button', { name: 'Mark done' }).click()
      await expect(page.getByText('Waiting for proof', { exact: true })).toBeVisible()
      await expect(mine.getByText('Waiting for proof: a photo')).toBeVisible()
      // With the photo it is done (no one else needs to check a to-do you gave yourself).
      await mine.getByLabel(`Mark "Shelf photo ${stamp}" done`).click()
      await finish.getByLabel('Add a proof file').setInputFiles({ name: 'shelf.png', mimeType: 'image/png', buffer: PNG })
      await expect(finish.getByText('shelf.png')).toBeVisible()
      await finish.getByRole('button', { name: 'Mark done' }).click()
      await expect(page.getByText('Done — proof checked')).toBeVisible()
      await expect(mine.getByText(/^Proof checked/)).toBeVisible()

      // The giver checks the proof the other person sent.
      // The giver opens the list of the person who sent the proof. (Not "Everyone": on the demo that is every open to-do of the company,
      // a response of about 350 KB, and one that large can stall part-way on a Windows loopback, leaving the list loading or stale.)
      await page.getByLabel('Whose list').selectOption({ label: login.user.name })
      const theirs = page.locator('li', { hasText: `Photo of the fitted camera ${stamp}` })
      await expect(theirs.getByText('Proof waiting to be checked')).toBeVisible()
      await theirs.getByRole('button', { name: 'Check the proof' }).click()
      const check = page.getByRole('dialog', { name: 'Check the proof' })
      await expect(check.getByRole('link', { name: 'Proof file 1' })).toBeVisible()
      await expect(check.getByRole('button', { name: 'Send back' })).toBeDisabled()
      await check.getByRole('button', { name: 'Accept' }).click()
      await expect(page.getByText('Proof accepted')).toBeVisible()
      await expect(theirs.getByText(/^Proof checked · /)).toBeVisible()

      // Who could take it: ranked, each with its reasons.
      await page.getByRole('button', { name: /^Add task/ }).click()
      const form = page.getByRole('dialog', { name: 'Add to the list' })
      await form.getByLabel('Task').fill('Install the CCTV cameras at the new site')
      const suggested = page.waitForResponse((r) => r.url().includes('/api/v1/tasks/suggest') && r.ok())
      await form.getByRole('button', { name: 'Suggest who could take it' }).click()
      const list = (await (await suggested).json()).data as { suggestions: { name: string; reasons: string[] }[] }
      expect(list.suggestions.length).toBeGreaterThan(0)
      await expect(form.getByRole('button', { name: `Give it to ${list.suggestions[0].name}` })).toContainText(list.suggestions[0].reasons[0])
      await form.getByRole('button', { name: 'Cancel' }).click()

      // HR's view of the team's skills.
      await page.getByRole('button', { name: 'Team skills' }).click()
      const team = page.getByRole('dialog', { name: 'Team skills' })
      await expect(team.getByRole('list', { name: 'People' }).getByRole('listitem').first()).toBeVisible()
      await team.getByRole('button', { name: 'Close' }).first().click()
    } finally {
      for (const id of made) await page.request.delete(`/api/v1/tasks/${id}`, h)
    }
  })
})
