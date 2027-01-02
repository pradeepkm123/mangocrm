import type { APIResponse, BrowserContext } from '@playwright/test'

/**
 * Every page of the app asks Google for its web fonts before its scripts run. With a slow or missing network that one request holds the whole page back
 * for a minute or more (the sign-in form never appears) and is then logged as a failed request. In a test the fonts are asked for with a short patience:
 * when they do not come in time the page gets an empty style sheet, so nothing waits and nothing is logged as failed. Where the network works, the page
 * gets the real fonts as before.
 */
export async function keepPagesMoving(context: BrowserContext, patienceMs = 4000) {
  await context.route('https://fonts.googleapis.com/**', async (route) => {
    const got: APIResponse | null = await route.fetch({ timeout: patienceMs }).catch(() => null)
    const answer = got ? { response: got } : { status: 200, contentType: 'text/css', body: '/* the web fonts did not come in time */' }
    await route.fulfill(answer).catch(() => undefined)
  })
}
