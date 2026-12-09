import { test, expect, signIn, PASSWORD } from './fixtures'
import { request as http, type APIRequestContext, type Page, type Response } from '@playwright/test'

/**
 * Service Flow: status cards, list and pipeline, the engineers pop-up and the office billing stage.
 * Numbers are read from the API responses the page loaded, never hardcoded. Tickets this spec makes
 * for itself (one to assign, one to bill) are deleted at the end, so the demo data stays as it was.
 */

type Counts = Record<string, number>
type Stage = { key: string; label: string; count: number; items: { id: string; ticketNo: number }[] }
type Engineer = { id: string; name: string; state: 'free' | 'busy' | 'away'; jobs: unknown[] }
type Board = { engineers: Engineer[]; counts: { free: number; busy: number; away: number; all: number } }

const path = (r: Response) => new URL(r.url()).pathname
const isCounts = (r: Response) => path(r) === '/api/v1/services/counts' && r.ok()
const CARD_KEYS: [string, string][] = [
  ['all', 'All'], ['unassigned', 'Not assigned'], ['new', 'New'], ['assigned', 'Assigned'], ['in_progress', 'On-process'],
  ['pending', 'Pending'], ['billing', 'Billing'], ['payment', 'Payment'], ['resolved', 'Resolved'], ['cancelled', 'Cancelled'],
]
const card = (page: Page, label: string) => page.locator('.stat-tab').filter({ has: page.locator('small', { hasText: new RegExp(`^${label}$`) }) })

async function newTicket(req: APIRequestContext, authorization: string, data: Record<string, unknown>) {
  const r = await req.post('/api/v1/services', { headers: { authorization }, data: { customer: { name: `E2E Flow ${Date.now()}`, phone: `9${String(Date.now()).slice(-9)}` }, issueType: 'Repair', ...data } })
  expect(r.status()).toBe(201)
  return (await r.json()).data as { id: string; ticketNo: number }
}

test('Service Flow: cards from the API, list and pipeline, search, engineers and assigning', async ({ page, problems }) => {
  void problems
  test.setTimeout(90_000)
  const authed = page.waitForRequest((r) => r.url().includes('/api/v1/') && !!r.headers().authorization)
  await signIn(page, 'admin@demo.local')
  const authorization = (await authed).headers().authorization
  let made: { id: string; ticketNo: number } | null = null

  try {
    let counts: Counts = {}
    let board: Board = { engineers: [], counts: { free: 0, busy: 0, away: 0, all: 0 } }
    await test.step('each status card shows the count the API returned for this month', async () => {
      const res = page.waitForResponse(isCounts)
      const eng = page.waitForResponse((r) => path(r) === '/api/v1/crew/engineers' && r.ok())
      await page.goto('/services')
      await expect(page.getByRole('heading', { name: 'Service Flow' })).toBeVisible()
      counts = (await (await res).json()).data as Counts
      expect(new URL((await res).url()).searchParams.get('period')).toBe('month')
      for (const [key, label] of CARD_KEYS) await expect(card(page, label).locator('b')).toHaveText(String(counts[key]))
      board = (await (await eng).json()).data as Board
      await expect(card(page, 'Free engineers').locator('b')).toHaveText(String(board.counts.free))
      // The list shows the first page of "All".
      await expect(page.getByTestId('ticket-card')).toHaveCount(Math.min(counts.all, 24))
    })

    await test.step('a card filters the list to its stage', async () => {
      for (const [key, label] of [['billing', 'Billing'], ['payment', 'Payment']] as const) {
        const list = page.waitForResponse((r) => path(r) === '/api/v1/services' && new URL(r.url()).searchParams.get('tab') === key && r.ok())
        await card(page, label).click()
        const rows = ((await (await list).json()).data as unknown[]).length
        expect(rows).toBe(Math.min(counts[key], 24))
        await expect(page.getByTestId('ticket-card')).toHaveCount(rows)
        if (rows) await expect(page.locator(`[data-testid="ticket-card"]:not([data-stage="${key}"])`)).toHaveCount(0)
        await expect(card(page, label)).toHaveAttribute('data-on', 'true')
      }
    })

    await test.step('the pipeline has one column per stage with the same numbers', async () => {
      const res = page.waitForResponse((r) => path(r) === '/api/v1/services/pipeline' && r.ok())
      await page.getByRole('radio', { name: 'Pipeline' }).click()
      const stages = ((await (await res).json()).data.stages) as Stage[]
      expect(stages.map((s) => s.key)).toEqual(['new', 'assigned', 'in_progress', 'pending', 'billing', 'payment', 'resolved', 'cancelled'])
      for (const s of stages) {
        expect(s.count).toBe(counts[s.key])
        const col = page.getByRole('region', { name: `${s.label}: ${s.count}` })
        await expect(col).toBeVisible()
        await expect(col.getByTestId('ticket-card')).toHaveCount(s.items.length)
      }
      await page.getByRole('radio', { name: 'List' }).click()
    })

    await test.step('search by ticket number finds a ticket made for this test, unassigned', async () => {
      made = await newTicket(page.request, authorization, { description: 'E2E: assign me from the engineers pop-up' })
      await card(page, 'All').click()
      const res = page.waitForResponse((r) => path(r) === '/api/v1/services' && new URL(r.url()).searchParams.get('q') === `#${made!.ticketNo}` && r.ok())
      await page.getByLabel('Search tickets').fill(`#${made.ticketNo}`)
      await res
      const found = page.getByTestId('ticket-card')
      await expect(found).toHaveCount(1)
      await expect(found).toContainText(`#${made.ticketNo}`)
      await expect(found.getByRole('button', { name: /Unassigned · tap to assign/ })).toBeVisible()
      await page.getByLabel('Search tickets').fill('')
    })

    await test.step('the engineers pop-up groups people and assigns a not-assigned ticket', async () => {
      const waiting = (await (await page.request.get('/api/v1/services?tab=unassigned&limit=1', { headers: { authorization } })).json()).meta.total as number
      // The pop-up shows the board the page already loaded (the "Free engineers" card's number).
      await card(page, 'Free engineers').click()
      const dialog = page.getByRole('dialog', { name: 'Service engineers' })
      await expect(dialog).toBeVisible()
      const tile = (label: string) => dialog.locator('.stat-tab').filter({ has: page.locator('small', { hasText: new RegExp(`^${label}$`) }) })
      await expect(tile('Free now')).toHaveAttribute('data-on', 'true')
      for (const [label, key] of [['Free now', 'free'], ['Busy', 'busy'], ['Away today', 'away'], ['All engineers', 'all']] as const) {
        await expect(tile(label).locator('b')).toHaveText(String(board.counts[key]))
      }
      await expect(dialog.getByText(`${waiting} ticket${waiting === 1 ? '' : 's'} not assigned`)).toBeVisible()
      await expect(dialog.getByTestId('engineer-row')).toHaveCount(board.counts.free)
      await tile('All engineers').click()
      await expect(dialog.getByTestId('engineer-row')).toHaveCount(board.counts.all)
      for (const st of ['free', 'busy', 'away'] as const) {
        await expect(dialog.locator(`[data-testid="engineer-row"][data-state="${st}"]`)).toHaveCount(board.counts[st])
      }
      // Assign to the least busy engineer who is not away; a busy one gets the open-jobs warning.
      const who = board.engineers.find((e) => e.state === 'free') || board.engineers.find((e) => e.state === 'busy')!
      const row = dialog.getByTestId('engineer-row').filter({ hasText: who.name })
      await row.getByRole('button', { name: `Assign a ticket to ${who.name}` }).click()
      const picker = page.getByRole('dialog', { name: 'Not assigned tickets' })
      await expect(picker).toBeVisible()
      await expect(picker).toContainText(`Assign to ${who.name}`)
      if (who.jobs.length) await expect(picker.getByRole('status')).toContainText(`already has ${who.jobs.length} open job`)
      await expect(picker.getByRole('listitem')).toHaveCount(Math.min(waiting, 50))
      const assigned = page.waitForResponse((r) => path(r) === `/api/v1/services/${made!.id}/assign` && r.request().method() === 'POST')
      await picker.getByRole('button', { name: `Assign #${made!.ticketNo} to ${who.name}` }).click()
      expect((await assigned).status()).toBe(200)
      await expect(page.getByText(`#${made!.ticketNo} assigned to ${who.name}`)).toBeVisible()
      // The picker closes and the engineer's row now carries the ticket.
      await expect(picker).toBeHidden()
      await expect(row.getByRole('button', { name: `Open ticket #${made!.ticketNo}` })).toBeVisible()
      await expect(row).toHaveAttribute('data-state', 'busy')
      const t = (await (await page.request.get(`/api/v1/services/${made!.id}`, { headers: { authorization } })).json()).data
      expect(t.technicianId.id).toBe(who.id)
      expect(t.status).toBe('Assigned')
    })
  } finally {
    if (made) expect((await page.request.delete(`/api/v1/services/${(made as { id: string }).id}`, { headers: { authorization } })).status()).toBe(204)
  }
})

test('Office billing: work done goes to Billing, the quotation becomes a bill and the ticket moves to Payment', async ({ page, problems }) => {
  void problems
  const authed = page.waitForRequest((r) => r.url().includes('/api/v1/') && !!r.headers().authorization)
  await signIn(page, 'admin@demo.local')
  const authorization = (await authed).headers().authorization
  const h = { headers: { authorization } }
  let made: { id: string; ticketNo: number } | null = null

  try {
    await test.step('work done with office billing puts the ticket in the Billing stage', async () => {
      const techs = (await (await page.request.get('/api/v1/services/technicians', h)).json()).data as { id: string }[]
      made = await newTicket(page.request, authorization, { technicianId: techs[0].id, charges: 500, description: 'E2E: office billing' })
      expect((await page.request.post(`/api/v1/services/${made.id}/start`, { ...h, data: {} })).status()).toBe(200)
      const done = await page.request.post(`/api/v1/services/${made.id}/done`, { ...h, data: { resolution: 'E2E work done', billing: 'office' } })
      expect((await done.json()).data.status).toBe('Awaiting Payment')

      await page.goto(`/services?tab=billing&q=%23${made.ticketNo}`)
      const found = page.getByTestId('ticket-card')
      await expect(found).toHaveCount(1)
      await expect(found).toHaveAttribute('data-stage', 'billing')
      await expect(found).toContainText('Office billing')
    })

    await test.step('the office edits the quotation, saves it and converts it to a bill', async () => {
      await page.getByTestId('ticket-card').getByRole('button', { name: new RegExp(`Ticket #${made!.ticketNo}`) }).click()
      const sheet = page.getByRole('dialog').filter({ hasText: `Ticket #${made!.ticketNo}` })
      const bill = sheet.getByRole('region', { name: 'Bill & quotation' })
      await expect(bill.getByText('Waiting for the office bill')).toBeVisible()
      // Starts from the ticket's charges: one line of ₹500.
      await expect(bill.getByLabel('Line 1 rate in rupees, GST included')).toHaveValue('500')
      await bill.getByRole('button', { name: 'Add line' }).click()
      await bill.getByLabel('Line 2 item').fill('Power adaptor 12V 2A')
      await bill.getByLabel('Line 2 quantity').fill('2')
      await bill.getByLabel('Line 2 rate in rupees, GST included').fill('350')
      await expect(bill.getByText('₹1,200.00').last()).toBeVisible()

      const saved = page.waitForResponse((r) => path(r) === `/api/v1/services/${made!.id}/quote` && r.request().method() === 'PUT')
      await bill.getByRole('button', { name: 'Save quotation' }).click()
      expect((await saved).status()).toBe(200)
      await expect(bill.getByText(/^Saved by /)).toBeVisible()

      const made2 = page.waitForResponse((r) => path(r) === `/api/v1/services/${made!.id}/bill` && r.request().method() === 'POST')
      await bill.getByRole('button', { name: 'Convert to bill' }).click()
      await page.getByRole('dialog', { name: /Make the bill for ₹1,200.00/ }).getByRole('button', { name: 'Convert to bill' }).click()
      const res = await made2
      expect(res.status()).toBe(201)
      const { bill: b } = (await res.json()).data as { bill: { no: number; total: number } }
      expect(b.total).toBe(120000)
      await expect(bill.getByText(`Bill #${b.no}`)).toBeVisible()
      await expect(bill.getByRole('link', { name: 'Print bill' })).toHaveAttribute('href', `/services/${made!.id}/print?doc=bill`)
      // Charges follow the bill and are locked.
      const tiles = sheet.getByTestId('payment-tiles')
      await expect(tiles).toContainText('₹1,200')
      await expect(sheet.getByRole('button', { name: 'Extra charge' })).toHaveCount(0)
      await page.keyboard.press('Escape')
    })

    await test.step('the ticket now sits in Payment, not Billing', async () => {
      await page.goto(`/services?tab=payment&q=%23${made!.ticketNo}`)
      await expect(page.getByTestId('ticket-card')).toHaveAttribute('data-stage', 'payment')
      await expect(page.getByTestId('ticket-card')).toContainText('Due ₹1,200')
      const t = (await (await page.request.get(`/api/v1/services/${made!.id}`, h)).json()).data
      expect(t).toMatchObject({ charges: 120000, status: 'Awaiting Payment' })
    })

    await test.step('the bill prints with its lines', async () => {
      await page.goto(`/services/${made!.id}/print?doc=bill`)
      await expect(page.getByRole('heading', { name: /^Bill #\d+$/ })).toBeVisible()
      await expect(page.getByRole('cell', { name: 'Power adaptor 12V 2A' })).toBeVisible()
    })
  } finally {
    if (made) expect((await page.request.delete(`/api/v1/services/${(made as { id: string }).id}`, h)).status()).toBe(204)
  }
})

test('Ticket panel: chat participants, customer history, a past visit with its chat, and edit / add extra work', async ({ page, problems }) => {
  void problems
  test.setTimeout(90_000)
  const authed = page.waitForRequest((r) => r.url().includes('/api/v1/') && !!r.headers().authorization)
  await signIn(page, 'admin@demo.local')
  const authorization = (await authed).headers().authorization
  const h = { headers: { authorization } }
  const api = async <T,>(url: string) => (await (await page.request.get(url, h)).json()).data as T
  let made: { id: string; ticketNo: number } | null = null

  try {
    // A ticket of its own for a demo customer who has called before (so it has a customer history).
    const unassigned = await api<{ id: string; product?: string; issueType?: string; customerId: { id: string } }[]>('/api/v1/services?tab=unassigned&limit=50')
    const repeat = unassigned.find((t) => t.product && t.issueType?.includes(','))
    expect(repeat, 'the demo has a returning customer with an open ticket').toBeTruthy()
    const r = await page.request.post('/api/v1/services', { ...h, data: { customerId: repeat!.customerId.id, issueType: 'Camera Issue', product: 'E2E dome camera', description: 'E2E: camera at the gate is blank.' } })
    expect(r.status()).toBe(201)
    made = (await r.json()).data as { id: string; ticketNo: number }
    const job = await api<{ previous: number }>(`/api/v1/services/${made.id}/job`)
    const earlier = await api<{ id: string; ticketNo: number }[]>(`/api/v1/services/${made.id}/previous`)
    expect(job.previous).toBeGreaterThan(0)

    await page.goto(`/services?tab=all&q=%23${made.ticketNo}`)
    await page.getByTestId('ticket-card').filter({ hasText: `#${made.ticketNo}` }).locator('button').first().click()
    const panel = page.getByRole('dialog', { name: `Ticket #${made.ticketNo}` })
    await expect(panel.getByText('E2E dome camera')).toBeVisible()

    await test.step('the ticket chat starts with the desk: the participants match the API', async () => {
      await panel.getByRole('button', { name: 'Chat details' }).click()
      const chat = (await (await page.request.post('/api/v1/chats/record', { ...h, data: { kind: 'service', id: made!.id } })).json()).data as { members: unknown[] }
      expect(chat.members.length).toBeGreaterThan(1)
      await expect(page.getByRole('tab', { name: `Participants (${chat.members.length})` }).or(page.getByRole('button', { name: `Participants (${chat.members.length})` }))).toBeVisible()
      await page.keyboard.press('Escape')
    })

    await test.step('customer history is open with every earlier visit; a past visit shows its ratings and chat', async () => {
      const visits = panel.getByRole('button', { name: /^Open visit #/ })
      await expect(visits).toHaveCount(job.previous)
      const details = await Promise.all(earlier.map((v) => api<{ ticketNo: number; chat: { count: number; messages: { text: string }[] } | null; review: unknown }>(`/api/v1/services/${made!.id}/visits/${v.id}`)))
      const withChat = details.find((d) => d.chat && d.review)
      expect(withChat, 'a demo visit has a rating and a team chat').toBeTruthy()
      await panel.getByRole('button', { name: new RegExp(`^Open visit #${withChat!.ticketNo} `) }).click()
      const visit = page.getByRole('dialog', { name: 'Past visit' })
      await expect(visit.getByText(`#${withChat!.ticketNo}`, { exact: true })).toBeVisible()
      await expect(visit.getByLabel(/^company rated \d out of 5$/)).toBeVisible()
      await visit.getByRole('button', { name: new RegExp(`Ticket chat · ${withChat!.chat!.count} message`) }).click()
      await expect(visit.getByText(withChat!.chat!.messages[0].text)).toBeVisible()
      await expect(visit.getByRole('link', { name: 'Open the full service report' })).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(visit).toBeHidden()
    })

    await test.step('edit / add extra work: extra work with no charge, a second issue type and the product, in one save', async () => {
      await panel.getByRole('button', { name: 'Edit / add extra work' }).click()
      const edit = page.getByRole('dialog', { name: 'Edit / add extra work' })
      await edit.getByRole('textbox', { name: 'Extra work' }).fill('E2E: check the parking camera too')
      await edit.getByRole('button', { name: 'Recording Issue', exact: true }).click()
      await expect(edit.getByRole('button', { name: 'Recording Issue', exact: true })).toHaveAttribute('aria-pressed', 'true')
      await edit.getByRole('textbox', { name: 'Product' }).fill('E2E 4 MP dome camera')
      await edit.getByRole('button', { name: 'Save' }).click()
      await expect(page.getByText('Extra work added · Details saved')).toBeVisible()
      await expect(edit).toBeHidden()
      const t = await api<{ issueType: string; product: string; charges: number; extras: { label: string; amount: number }[] }>(`/api/v1/services/${made!.id}`)
      expect(t.issueType).toBe('Camera Issue, Recording Issue')
      expect(t.product).toBe('E2E 4 MP dome camera')
      expect(t.extras).toEqual([expect.objectContaining({ label: 'E2E: check the parking camera too', amount: 0 })])
      expect(t.charges).toBe(0)
      await expect(panel.getByText('E2E 4 MP dome camera')).toBeVisible()
    })
  } finally {
    // Leave the ticket before deleting it, so the open panel does not refetch a ticket that is gone.
    await page.goto('/services').catch(() => undefined)
    if (made) expect((await page.request.delete(`/api/v1/services/${(made as { id: string }).id}`, h)).status()).toBe(204)
  }
})

test('Ticket panel: the WhatsApp chat inside the ticket, the customer quick view, edit customer and the ledger', async ({ page, problems }) => {
  void problems
  test.setTimeout(90_000)
  const authed = page.waitForRequest((r) => r.url().includes('/api/v1/') && !!r.headers().authorization)
  await signIn(page, 'admin@demo.local')
  const authorization = (await authed).headers().authorization
  const h = { headers: { authorization } }
  const api = async <T,>(url: string) => (await (await page.request.get(url, h)).json()).data as T
  let restore: { id: string; pincode: string } | null = null

  try {
    // A demo ticket whose customer already has a chat on the ticket's WhatsApp number.
    type Thread = { id: string; phone: string; numberId: string; sample: boolean; customer: { id: string; name?: string } | null }
    type Ticket = { id: string; ticketNo: number; customerId: { id: string; name: string; phone?: string; whatsapp?: string } }
    const threads = await api<Thread[]>('/api/v1/whatsapp/threads?tab=all&limit=100')
    const tickets = await api<Ticket[]>('/api/v1/services?tab=all&period=all&limit=100')
    let pick: { t: Ticket; thread: Thread } | null = null
    for (const t of tickets) {
      const p = (t.customerId.whatsapp || t.customerId.phone || '').replace(/\D/g, '').slice(-10)
      const mine = threads.filter((x) => x.phone.replace(/\D/g, '').slice(-10) === p)
      if (!mine.length) continue
      const job = await api<{ wa: { available: boolean; number: { id: string } | null } }>(`/api/v1/services/${t.id}/job`)
      const thread = mine.find((x) => x.numberId === job.wa.number?.id)
      if (thread) { pick = { t, thread }; break }
    }
    expect(pick, 'a demo ticket whose customer has a WhatsApp chat').toBeTruthy()
    const { t, thread } = pick!

    await page.goto(`/services?tab=all&period=all&q=%23${t.ticketNo}`)
    await page.getByTestId('ticket-card').filter({ hasText: `#${t.ticketNo}` }).locator('button').first().click()
    const panel = page.getByRole('dialog', { name: `Ticket #${t.ticketNo}` })
    await expect(panel).toBeVisible()

    await test.step('"Open WhatsApp chat" shows the customer’s chat inside the ticket; a sample number cannot send', async () => {
      const open = panel.getByRole('button', { name: /Open WhatsApp chat/ })
      await open.scrollIntoViewIfNeeded()
      await open.click()
      await expect(panel.getByRole('link', { name: 'Open in inbox' })).toHaveAttribute('href', `/whatsapp?t=${thread.id}`)
      if (thread.sample) await expect(panel.getByText(/Demo chat on the sample number/)).toBeVisible()
    })

    await test.step('Contact details: their number, the reply window, and Call / Customer history from there', async () => {
      await panel.getByRole('button', { name: 'More chat actions' }).click()
      await page.getByRole('menuitem', { name: 'Contact details' }).click()
      const contact = page.getByRole('dialog').filter({ hasText: 'WhatsApp contact' })
      await expect(contact.getByText(`+${thread.phone}`, { exact: true })).toBeVisible()
      if (thread.sample) await expect(contact.getByText('Sample number (demo data): nothing is sent')).toBeVisible()
      await expect(contact.getByRole('link', { name: `Call +${thread.phone}` })).toHaveAttribute('href', `tel:+${thread.phone}`)
      if (thread.customer) {
        await contact.getByRole('button', { name: /^Customer history/ }).click()
        await expect(contact).toBeHidden()
        const quick = page.getByRole('dialog', { name: thread.customer.name || t.customerId.name, exact: true })
        await expect(quick).toBeVisible()
        await page.keyboard.press('Escape')
        await expect(quick).toBeHidden()
      } else {
        await page.keyboard.press('Escape')
        await expect(contact).toBeHidden()
      }
    })

    const cust = page.getByRole('dialog', { name: t.customerId.name, exact: true })
    await test.step('"Customer history" opens the customer quick view on top of the ticket, with the API’s totals', async () => {
      await panel.getByRole('button', { name: /^Customer history( · \d+)?$/ }).click()
      await expect(cust).toBeVisible()
      const full = await api<{ summary: { tickets: number; openTickets: number } }>(`/api/v1/customers/${t.customerId.id}/full`)
      await expect(cust.getByTestId('customer-tiles')).toContainText(`${full.summary.tickets} · ${full.summary.openTickets} open`)
    })

    await test.step('Edit customer: the title is its own field, GSTIN Fetch checks the number, the pincode saves', async () => {
      const before = await api<{ name: string; pincode?: string; gstin?: string }>(`/api/v1/customers/${t.customerId.id}`)
      await cust.getByRole('button', { name: 'Edit', exact: true }).click()
      const edit = page.getByRole('dialog', { name: 'Edit customer' })
      const title = before.name.match(/^(Mr|Mrs|Ms|Dr|M\/s)\./i)?.[0]
      if (title) {
        await expect(edit.getByLabel('Title')).toHaveValue(title)
        await expect(edit.getByRole('textbox', { name: 'Name' })).toHaveValue(before.name.slice(title.length).trim())
      }
      if (before.gstin) {
        const res = page.waitForResponse((r) => path(r) === `/api/v1/customers/gstin/${before.gstin}`)
        await edit.getByRole('button', { name: 'Fetch' }).click()
        const body = (await (await res).json()).data as { provider: boolean; state: string; legalName?: string }
        // Without a GST data provider only the check and the state: never a made-up name.
        await expect(edit.getByText(body.provider ? `Found: ${body.legalName}` : `Valid GSTIN · ${body.state}`, { exact: false })).toBeVisible()
      }
      const pin = before.pincode === '600099' ? '600098' : '600099'
      restore = { id: t.customerId.id, pincode: before.pincode || '' }
      await edit.getByRole('textbox', { name: 'Pincode' }).fill(pin)
      const saved = page.waitForResponse((r) => path(r) === `/api/v1/customers/${t.customerId.id}` && r.request().method() === 'PATCH')
      await edit.getByRole('button', { name: 'Save' }).click()
      expect((await saved).status()).toBe(200)
      await expect(edit).toBeHidden()
      expect(await api<{ pincode: string; name: string }>(`/api/v1/customers/${t.customerId.id}`)).toMatchObject({ pincode: pin, name: before.name })
    })

    await test.step('Ledger opens on top with the closing balance the API computes', async () => {
      const l = await api<{ closing: number; opening: number; rows: unknown[] }>(`/api/v1/billing/ledger/customer/${t.customerId.id}`)
      await cust.getByRole('button', { name: 'Ledger' }).click()
      const ledger = page.getByRole('dialog', { name: `Ledger · ${t.customerId.name}` })
      await expect(ledger).toBeVisible()
      await expect(ledger.getByText(l.closing > 0 ? 'Balance due' : l.closing < 0 ? 'In advance' : 'Nothing due')).toBeVisible()
      if (l.rows.length || l.opening) {
        await expect(ledger.getByText('Opening balance')).toBeVisible()
        await expect(ledger.getByText('Closing balance')).toBeVisible()
        await expect(ledger.locator('tbody tr')).toHaveCount(l.rows.length + 1)
      } else await expect(ledger.getByText('No transactions in this period')).toBeVisible()
      await expect(ledger.getByRole('link', { name: 'Print the ledger' })).toHaveAttribute('href', `/billing/ledger/customer/${t.customerId.id}?print=1`)
    })
  } finally {
    await page.goto('/services').catch(() => undefined)
    if (restore) expect((await page.request.patch(`/api/v1/customers/${restore.id}`, { ...h, data: { pincode: restore.pincode } })).status()).toBe(200)
  }
})

test('A request pops up for the approver the moment it is sent, opens Requests, and the tab counts what waits', async ({ page, problems }) => {
  void problems
  test.setTimeout(90_000)
  // The app's realtime socket must be up before the request is sent.
  const connected = new Promise<void>((resolve) => {
    page.on('websocket', (w) => {
      if (w.url().includes('/socket.io')) w.on('framereceived', (f) => { if (String(f.payload).startsWith('40')) resolve() })
    })
  })
  const authed = page.waitForRequest((r) => r.url().includes('/api/v1/') && !!r.headers().authorization)
  await signIn(page, 'admin@demo.local')
  const h = { headers: { authorization: (await authed).headers().authorization } }
  await connected

  // The technician applies from a session of their own.
  const tech = await http.newContext({ baseURL: test.info().project.use.baseURL, extraHTTPHeaders: { 'X-Requested-With': 'crm' } })
  let made: { id: string } | null = null
  try {
    const login = (await (await tech.post('/api/v1/auth/login', { data: { email: 'tech@demo.local', password: PASSWORD } })).json()).data as { accessToken: string; user: { name: string } }
    const th = { headers: { authorization: `Bearer ${login.accessToken}` } }
    const reason = `Family function ${Date.now()}`
    for (let d = 20; !made && d < 45; d++) {
      const day = new Date(Date.now() + d * 864e5)
      if ([0, 6].includes(day.getDay())) continue
      const ymd = day.toISOString().slice(0, 10)
      const r = await tech.post('/api/v1/leave', { ...th, data: { kind: 'leave', leaveType: 'Casual Leave', from: ymd, to: ymd, reason } })
      if (r.status() === 201) made = (await r.json()).data
    }
    expect(made, 'the technician can apply for a day of leave').toBeTruthy()

    const title = `Casual Leave request from ${login.user.name}`
    const pop = page.getByRole('dialog', { name: title })
    await test.step('it pops up for the admin with who, what, when and why', async () => {
      await expect(pop).toBeVisible()
      await expect(pop.getByText('New request')).toBeVisible()
      await expect(pop.getByText(reason, { exact: false })).toBeVisible()
    })

    await test.step('"Open requests" opens Attendance → Requests, counted, with the request waiting', async () => {
      await pop.getByRole('button', { name: 'Open requests' }).click()
      await expect(pop).toBeHidden()
      await expect(page).toHaveURL(/\/attendance\?tab=requests$/)
      const waiting = (await (await page.request.get('/api/v1/leave?scope=team&status=waiting', h)).json()).data as { id: string }[]
      expect(waiting.map((w) => w.id)).toContain(made!.id)
      await expect(page.getByRole('tab', { name: `Requests (${waiting.length})` })).toHaveAttribute('aria-selected', 'true')
      await expect(page.getByText(reason).first()).toBeVisible() // under Waiting (and this month’s list)
      // Opened from the pop-up, so it is read in the bell as well.
      const items = (await (await page.request.get('/api/v1/notifications', h)).json()).data.items as { title: string; body?: string; readAt?: string | null }[]
      expect(items.find((n) => n.title === title && n.body?.includes(reason))?.readAt).toBeTruthy()
    })
  } finally {
    if (made) expect((await page.request.delete(`/api/v1/leave/${made.id}`, h)).status()).toBe(204)
    await tech.dispose()
  }
})

test('Billing: finished work goes back to Assigned, its work stays under Earlier allocations, and the bill makes the GST invoice', async ({ page, problems }) => {
  void problems
  test.setTimeout(90_000)
  const authed = page.waitForRequest((r) => r.url().includes('/api/v1/') && !!r.headers().authorization)
  await signIn(page, 'admin@demo.local')
  const authorization = (await authed).headers().authorization
  const h = { headers: { authorization } }
  let made: { id: string; ticketNo: number } | null = null
  const lines = [{ label: 'Adaptor 12V 2A', qty: 1, unit: 'Nos', rate: 650, gstRate: 18 }, { label: 'Service charges — camera repair', qty: 1, unit: 'Job', rate: 500, gstRate: 18 }]

  try {
    await test.step('work form: what the engineer was given, used and brought back, with its value', async () => {
      // Any ticket with material given out; the cells are compared with the API, not hardcoded.
      type Mat = { id: string; name: string; status: string; issued: number; used: number; returned: number; chargeable: boolean; charged: number }
      const list = (await (await page.request.get('/api/v1/services?tab=all&period=all&limit=200', h)).json()).data as { id: string; ticketNo: number; materials: Mat[] }[]
      const t = list.find((s) => s.materials.some((m) => m.status === 'issued'))
      test.skip(!t, 'No ticket with material given out in this data')
      await page.goto(`/services?tab=all&period=all&q=%23${t!.ticketNo}`)
      await page.getByTestId('ticket-card').getByRole('button', { name: new RegExp(`Ticket #${t!.ticketNo}`) }).click()
      const sheet = page.getByRole('dialog').filter({ hasText: `Ticket #${t!.ticketNo}` })
      const table = sheet.getByRole('region', { name: 'Materials · work form' }).getByRole('table')
      for (const col of ['Material', 'Given', 'Used', 'Back', 'Price']) await expect(table.getByRole('columnheader', { name: col })).toBeVisible()
      const given = t!.materials.filter((m) => m.status === 'issued')
      const first = given[0]
      // Quantities as the page writes them (up to 2 decimals, no trailing zeros).
      const q = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0+$/, '').replace(/\.$/, ''))
      const row = table.getByRole('row').filter({ hasText: first.name }).first()
      await expect(row.getByRole('cell').nth(1)).toHaveText(q(first.issued))
      await expect(row.getByRole('cell').nth(3)).toHaveText(q(first.returned))
      const value = given.reduce((a, m) => a + (m.chargeable ? m.charged : 0), 0)
      const total = table.getByRole('row', { name: /Value of material used/ })
      await expect(total).toContainText(`₹${(value / 100).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`)
      await page.keyboard.press('Escape')
    })

    await test.step('a ticket done with office billing and a saved quotation waits in Billing', async () => {
      made = await newTicket(page.request, authorization, { charges: 500, description: 'E2E: re-allocate from Billing' })
      // Someone not on another branch's open job, so no "busy" confirmation is needed.
      const crew = (await (await page.request.get(`/api/v1/services/${made.id}/crew-options`, h)).json()).data as { people: { id: string; elsewhere: unknown[] }[] }
      const free = crew.people.find((p) => !p.elsewhere.length)
      expect(free, 'a technician free of other branches').toBeTruthy()
      expect((await page.request.post(`/api/v1/services/${made.id}/reallocate`, { ...h, data: { technicianId: free!.id } })).status()).toBe(200)
      expect((await page.request.post(`/api/v1/services/${made.id}/start`, { ...h, data: {} })).status()).toBe(200)
      expect((await (await page.request.post(`/api/v1/services/${made.id}/done`, { ...h, data: { resolution: 'E2E: adaptor replaced', billing: 'office' } })).json()).data.status).toBe('Awaiting Payment')
      expect((await page.request.put(`/api/v1/services/${made.id}/quote`, { ...h, data: { lines } })).status()).toBe(200)
    })

    await test.step('Update ticket sends it back to Assigned for the same person, keeping the work', async () => {
      await page.goto(`/services?tab=billing&period=all&q=%23${made!.ticketNo}`)
      await expect(page.getByTestId('ticket-card')).toHaveAttribute('data-stage', 'billing')
      await page.getByTestId('ticket-card').getByRole('button', { name: new RegExp(`Ticket #${made!.ticketNo}`) }).click()
      const sheet = page.getByRole('dialog').filter({ hasText: `Ticket #${made!.ticketNo}` })
      await expect(sheet.getByRole('region', { name: 'Bill & quotation' }).getByText('Waiting for the office bill')).toBeVisible()
      await expect(sheet.getByRole('region', { name: /^Report book/ })).toBeVisible()
      const assign = sheet.getByRole('region', { name: 'Assign' })
      await expect(assign).toContainText('Update ticket moves this ticket back to Assigned, for a new technician or the same one. The current work, amounts and photos are kept under Earlier allocations.')
      await assign.getByRole('button', { name: 'Update ticket · move to Assigned' }).click()
      const confirm = page.getByRole('dialog', { name: `Move #${made!.ticketNo} back to Assigned?` })
      const moved = page.waitForResponse((r) => path(r) === `/api/v1/services/${made!.id}/reallocate` && r.request().method() === 'POST')
      await confirm.getByRole('button', { name: 'Move to Assigned' }).click()
      expect((await moved).status()).toBe(200)

      await expect(sheet.getByText('Assigned', { exact: true }).first()).toBeVisible()
      const earlier = sheet.getByRole('region', { name: 'Earlier allocations (1)' })
      await expect(earlier).toContainText('Billing')
      await expect(earlier).toContainText('Work done')
      await expect(earlier).toContainText('E2E: adaptor replaced')
      await expect(earlier).toContainText('Office billing')
      await expect(earlier).toContainText('Quotation · ₹1,150')
      await expect(sheet.getByRole('region', { name: 'Bill & quotation' }).getByText('Waiting for the office bill')).toHaveCount(0)
      const timeline = sheet.getByRole('region', { name: 'Timeline & history' })
      await timeline.getByRole('button', { name: /Timeline & history/ }).click()
      await expect(timeline.getByText(/^Re-allocated from "Billing" to the same person \(.+\) — .+'s work, amounts and photos kept on the ticket$/)).toBeVisible()
      await page.keyboard.press('Escape')
      const t = (await (await page.request.get(`/api/v1/services/${made!.id}/job`, h)).json()).data
      expect(t.allocations.at(-1)).toMatchObject({ stage: 'billing', billing: 'office', resolution: 'E2E: adaptor replaced', quoteTotal: 115000 })
    })

    await test.step('done again and billed: the GST invoice is made from the bill lines', async () => {
      expect((await page.request.post(`/api/v1/services/${made!.id}/start`, { ...h, data: {} })).status()).toBe(200)
      expect((await page.request.post(`/api/v1/services/${made!.id}/done`, { ...h, data: { resolution: 'E2E: checked again', billing: 'office' } })).status()).toBe(200)
      const billed = await page.request.post(`/api/v1/services/${made!.id}/bill`, { ...h, data: { lines } })
      expect(billed.status()).toBe(201)
      const no = (await billed.json()).data.bill.no as number
      await page.goto(`/services?tab=payment&period=all&q=%23${made!.ticketNo}`)
      await page.getByTestId('ticket-card').getByRole('button', { name: new RegExp(`Ticket #${made!.ticketNo}`) }).click()
      const sheet = page.getByRole('dialog').filter({ hasText: `Ticket #${made!.ticketNo}` })
      const bill = sheet.getByRole('region', { name: 'Bill & quotation' })
      await expect(bill.getByText(`Bill #${no}`)).toBeVisible()
      await expect(bill).toContainText('Uses the lines above (rates treated as including GST), links it to this ticket, and marks it paid when the ticket’s payment is received.')
      // Once billed, the ticket cannot go back to Assigned: no Update ticket form.
      await expect(sheet.getByRole('button', { name: /Update ticket/ })).toHaveCount(0)
      await bill.getByRole('button', { name: 'Make GST invoice from these lines' }).click()
      const dlg = page.getByRole('dialog', { name: 'GST invoice' })
      await expect(dlg).toContainText(`A GST invoice from the lines of Bill #${no}`)
      // Not created here (it would stay in the demo books); the API test covers making it.
      await dlg.getByRole('button', { name: 'Cancel' }).click()
      await expect(dlg).toHaveCount(0)
      await page.keyboard.press('Escape')
    })
  } finally {
    if (made) expect((await page.request.delete(`/api/v1/services/${(made as { id: string }).id}`, { headers: { authorization } })).status()).toBe(204)
  }
})

test('Payment: a paid ticket shows its discount, payments, service report and stock; unbilled work waiting for payment goes back to Assigned', async ({ page, problems }) => {
  void problems
  test.setTimeout(90_000)
  const authed = page.waitForRequest((r) => r.url().includes('/api/v1/') && !!r.headers().authorization)
  await signIn(page, 'admin@demo.local')
  const authorization = (await authed).headers().authorization
  const h = { headers: { authorization } }
  const rupees = (p: number) => `₹${(p / 100).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`
  const fact = (sheet: ReturnType<Page['getByRole']>, name: string) => sheet.getByTestId('ticket-facts').locator('dt', { hasText: new RegExp(`^${name}$`) }).locator('xpath=following-sibling::dd[1]')
  let made: { id: string; ticketNo: number } | null = null

  try {
    await test.step('a resolved ticket: payment fact, approved discount, the account each payment went into, the report with ratings, stock', async () => {
      type Mat = { productId?: string | null; name: string; status: string; bought: boolean }
      type Svc = {
        id: string; ticketNo: number; charges: number; discount: number; paid: number; materials: Mat[]
        discountRequest?: { status: string; approvedAmount: number; decidedByName?: string }
        review?: { rating: number; engineerRating?: number }
        payments?: { mode: string; amount: number; accountId?: { name: string } | string | null }[]
      }
      const list = (await (await page.request.get('/api/v1/services?tab=resolved&period=all&limit=200', h)).json()).data as Svc[]
      const pick = list.find((s) => s.discountRequest?.status === 'approved' && s.review?.rating)
      test.skip(!pick, 'No resolved ticket with an approved discount and a rating in this data')
      const t = (await (await page.request.get(`/api/v1/services/${pick!.id}`, h)).json()).data as Svc
      const job = (await (await page.request.get(`/api/v1/services/${t.id}/job`, h)).json()).data as { report: { no: number } | null; signature: unknown; stock?: Record<string, number> }

      await page.goto(`/services?tab=all&period=all&q=%23${t.ticketNo}`)
      await page.getByTestId('ticket-card').getByRole('button', { name: new RegExp(`Ticket #${t.ticketNo}`) }).click()
      const sheet = page.getByRole('dialog').filter({ hasText: `Ticket #${t.ticketNo}` })
      const modes = [...new Set((t.payments || []).map((p) => p.mode))].join(', ')
      await expect(fact(sheet, 'Payment')).toHaveText(`Paid${modes ? ` · ${modes}` : ''}`)

      const charges = sheet.getByRole('region', { name: 'Charges' })
      const dr = t.discountRequest!
      await expect(charges.getByTestId('discount-approved')).toContainText(`Discount ${rupees(dr.approvedAmount)} approved by ${dr.decidedByName}`)
      await expect(charges.getByTestId('discount-approved')).toContainText(`Total ${rupees(t.charges - t.discount)}, paid ${rupees(t.paid)}`)
      const named = (t.payments || []).find((p) => p.accountId && typeof p.accountId === 'object')
      if (named) await expect(charges.getByRole('listitem').filter({ hasText: rupees(named.amount) }).first()).toContainText((named.accountId as { name: string }).name)

      const report = sheet.getByRole('region', { name: 'Service report' })
      if (job.report) {
        const link = report.getByRole('link', { name: `Service report #${job.report.no} ${job.signature ? '(signed)' : '(not signed)'}` })
        await expect(link).toHaveAttribute('href', /^\/r\//)
      }
      const rv = t.review!
      await expect(report.getByTestId('report-rating')).toContainText(`Company ${rv.rating}/5${rv.engineerRating ? ` · Engineer ${rv.engineerRating}/5` : ''}`)

      // The store's stock of each product on the work form, as the API reports it.
      const stocked = t.materials.find((m) => m.status === 'issued' && !m.bought && m.productId && job.stock?.[m.productId] != null)
      if (stocked) {
        const q = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0+$/, '').replace(/\.$/, ''))
        const row = sheet.getByRole('region', { name: 'Materials · work form' }).getByRole('row').filter({ hasText: stocked.name }).first()
        await expect(row).toContainText(`stock ${q(job.stock![stocked.productId!])}`)
      }
      await page.keyboard.press('Escape')
    })

    await test.step('work done on site billing waits in Payment, with what is due and its service report', async () => {
      made = await newTicket(page.request, authorization, { charges: 1200, description: 'E2E: re-allocate from Payment' })
      const crew = (await (await page.request.get(`/api/v1/services/${made.id}/crew-options`, h)).json()).data as { people: { id: string; elsewhere: unknown[] }[] }
      const free = crew.people.find((p) => !p.elsewhere.length)
      expect(free, 'a technician free of other branches').toBeTruthy()
      expect((await page.request.post(`/api/v1/services/${made.id}/reallocate`, { ...h, data: { technicianId: free!.id } })).status()).toBe(200)
      expect((await page.request.post(`/api/v1/services/${made.id}/start`, { ...h, data: {} })).status()).toBe(200)
      expect((await (await page.request.post(`/api/v1/services/${made.id}/done`, { ...h, data: { resolution: 'E2E: hard disk changed' } })).json()).data.status).toBe('Awaiting Payment')
      const job = (await (await page.request.get(`/api/v1/services/${made.id}/job`, h)).json()).data as { report: { no: number } | null }

      await page.goto(`/services?tab=payment&period=all&q=%23${made.ticketNo}`)
      await expect(page.getByTestId('ticket-card')).toHaveAttribute('data-stage', 'payment')
      await page.getByTestId('ticket-card').getByRole('button', { name: new RegExp(`Ticket #${made.ticketNo}`) }).click()
      const sheet = page.getByRole('dialog').filter({ hasText: `Ticket #${made.ticketNo}` })
      await expect(fact(sheet, 'Payment')).toHaveText('₹1,200 due')
      const report = sheet.getByRole('region', { name: 'Service report' })
      await expect(report.getByRole('link', { name: `Service report #${job.report!.no} (not signed)` })).toBeVisible()
      await expect(report.getByRole('link', { name: 'WhatsApp' })).toHaveAttribute('href', /^https:\/\/wa\.me\/\d+\?text=/)
      await expect(report.getByRole('button', { name: 'Customer signature' })).toBeVisible()
      await expect(report.getByRole('button', { name: 'Customer rating' })).toBeVisible()
    })

    await test.step('Update ticket moves it back to Assigned, keeping the finished work under Earlier allocations', async () => {
      const sheet = page.getByRole('dialog').filter({ hasText: `Ticket #${made!.ticketNo}` })
      const assign = sheet.getByRole('region', { name: 'Assign' })
      await expect(assign).toContainText('Work is done and waiting for payment. Update ticket moves this ticket back to Assigned')
      await assign.getByRole('button', { name: 'Update ticket · move to Assigned' }).click()
      const confirm = page.getByRole('dialog', { name: `Move #${made!.ticketNo} back to Assigned?` })
      const moved = page.waitForResponse((r) => path(r) === `/api/v1/services/${made!.id}/reallocate` && r.request().method() === 'POST')
      await confirm.getByRole('button', { name: 'Move to Assigned' }).click()
      expect((await moved).status()).toBe(200)

      const earlier = sheet.getByRole('region', { name: 'Earlier allocations (1)' })
      await expect(earlier).toContainText('Payment')
      await expect(earlier).toContainText('E2E: hard disk changed')
      await expect(fact(sheet, 'Payment')).toHaveCount(0) // back at work: nothing to pay yet
      const timeline = sheet.getByRole('region', { name: 'Timeline & history' })
      await timeline.getByRole('button', { name: /Timeline & history/ }).click()
      await expect(timeline.getByText(/^Re-allocated from "Payment" to the same person \(.+\) — .+'s work, amounts and photos kept on the ticket$/)).toBeVisible()
      // Closed before the ticket is deleted, so the panel does not ask for it again.
      await sheet.getByRole('button', { name: 'Close', exact: true }).first().click()
      await expect(sheet).toHaveCount(0)
      const t = (await (await page.request.get(`/api/v1/services/${made!.id}/job`, h)).json()).data
      expect(t.allocations.at(-1)).toMatchObject({ stage: 'payment', billing: 'site', resolution: 'E2E: hard disk changed', charges: 120000 })
    })
  } finally {
    if (made) expect((await page.request.delete(`/api/v1/services/${(made as { id: string }).id}`, { headers: { authorization } })).status()).toBe(204)
  }
})
