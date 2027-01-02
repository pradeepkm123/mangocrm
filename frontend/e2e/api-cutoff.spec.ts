import { test, expect, signIn } from './fixtures'

/**
 * An answer that stops halfway (the connection dropped while a big list was coming) is not "no data": the page treats it as a broken
 * connection, asks again on its own, and never shows the query's internal words ("data is undefined"). The cut-off answer is made here
 * with a route that sends half of a body once; every later ask reaches the server.
 */
test.describe('a list whose answer is cut off on the way', () => {
  test('is asked for again, and the Team page shows its members instead of "data is undefined"', async ({ page, problems }) => {
    void problems
    await signIn(page, 'admin@demo.local')
    let cut = 0
    await page.route('**/api/v1/users', async (route) => {
      if (route.request().method() !== 'GET' || cut >= 1) return route.fallback()
      cut++
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[{"id":"6b3"' })
    })
    await page.goto('/team')
    await expect(page.getByRole('heading', { level: 1, name: 'Team' })).toBeVisible()
    // The second ask reaches the server: a member of the demo company is on the page.
    await expect(page.getByText('Kavya Iyer').first()).toBeVisible()
    expect(cut).toBe(1)
    await expect(page.getByText('data is undefined')).toHaveCount(0)
    await expect(page.getByText('Could not load this data')).toHaveCount(0)
  })

  test('that keeps being cut off says the connection is the trouble, in plain words, with a way to try again', async ({ page, problems }) => {
    void problems
    await signIn(page, 'admin@demo.local')
    let cut = 0
    await page.route('**/api/v1/users', async (route) => {
      if (route.request().method() !== 'GET') return route.fallback()
      cut++
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[{"id":"6b3"' })
    })
    await page.goto('/team')
    const alert = page.getByRole('alert').filter({ hasText: 'Could not load this data' })
    await expect(alert).toContainText('The answer did not arrive whole. Check your connection and try again.')
    await expect(alert).not.toContainText('data is undefined')
    expect(cut).toBe(3) // the first ask and the two tries the page makes for a broken connection
    // The connection comes back: "Try again" loads the members.
    await page.unroute('**/api/v1/users')
    await alert.getByRole('button', { name: 'Try again' }).click()
    await expect(page.getByText('Kavya Iyer').first()).toBeVisible()
  })
})
