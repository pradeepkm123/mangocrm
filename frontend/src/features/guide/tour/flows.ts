import type { Saved } from '@/lib/api'
import { byText, control, dialog, q, section } from './find'

/**
 * MangoFlo Guide walkthroughs. Each step points at the real control and moves on only when the person
 * really does it: the page is reached, the control is used, a field is filled, or — for every save —
 * the server has accepted the change (the app's "saved" event fires only on a 2xx answer).
 * Nothing here clicks or types for the person.
 */

export type Done =
  | { on: 'route'; match: RegExp }
  | { on: 'visible'; find: () => Element | null }
  | { on: 'filled'; min?: number }
  | { on: 'changed' }
  | { on: 'saved'; method: string; path: RegExp; check?: (s: Saved) => boolean }
  | { on: 'when'; test: () => boolean }
  | { on: 'next' }

export type Step = {
  title: string
  body: string
  /** The element to spotlight (none: the card sits in the middle). */
  find?: () => Element | null
  done: Done
  /** May be passed over (an optional field). */
  optional?: boolean
  /** Not needed right now (e.g. the field day is already started). */
  skipIf?: () => boolean
  /** The page this step happens on; the card offers to go back there. */
  page?: RegExp
  say?: { ta: string; hi: string }
}

export type Flow = {
  id: string
  title: string
  /** One sentence: what you will have done at the end. */
  outcome: string
  /** Who may run it: the same permission (any of) and plan feature as the page itself. */
  perm: string[]
  feature?: string
  /** Where it starts; `{to}` is the record the recommendation was about. */
  start: string | ((ctx: { to?: string }) => string | undefined)
  /** For work on one record: what to open when the walkthrough was started without one. */
  needs?: { text: string; list: string }
  steps: Step[]
}

const inDialog = (title: string | RegExp, sel: string, text: string | RegExp) => () => {
  const d = dialog(title)
  return d ? byText(sel, text, d) : null
}
const POST = 'POST'

export const FLOWS: Flow[] = [
  {
    id: 'create-lead',
    title: 'Capture a lead',
    outcome: 'A new enquiry is saved with its follow-up date.',
    perm: ['leads.create'],
    feature: 'leads',
    start: '',
    steps: [
      { title: 'Open the create menu', body: 'The “+ Create” button at the top works from any page.', find: () => q('header button[aria-label="Create new"]'), done: { on: 'visible', find: () => byText('[role="menuitem"]', 'New lead') }, say: { ta: 'உருவாக்கு மெனுவைத் திறக்கவும்.', hi: 'बनाएँ मेनू खोलिए।' } },
      { title: 'Choose “New lead”', body: 'A short form opens. Only the name is required.', find: () => byText('[role="menuitem"]', 'New lead'), done: { on: 'visible', find: () => dialog('New lead') }, say: { ta: '“New lead” என்பதைத் தேர்ந்தெடுக்கவும்.', hi: '“New lead” चुनिए।' } },
      { title: 'Type the person’s name', body: 'First name at least; the surname and company help you find them later.', find: () => q('[role="dialog"] input[name="firstName"]'), done: { on: 'filled', min: 2 }, say: { ta: 'நபரின் பெயரை எழுதவும்.', hi: 'व्यक्ति का नाम लिखिए।' } },
      { title: 'Add the phone number', body: 'With a number you can call or WhatsApp them from the lead, and duplicates are caught.', find: () => q('[role="dialog"] input[name="phone"]'), done: { on: 'filled', min: 10 }, optional: true, say: { ta: 'தொலைபேசி எண்ணைச் சேர்க்கவும்.', hi: 'फ़ोन नंबर डालिए।' } },
      { title: 'Set the follow-up date', body: 'The day you will call back. It shows on your plan that morning.', find: () => q('[role="dialog"] input[name="followUp"]'), done: { on: 'filled' }, optional: true, say: { ta: 'ஃபாலோ-அப் தேதியைத் தேர்ந்தெடுக்கவும்.', hi: 'फ़ॉलो-अप की तारीख चुनिए।' } },
      { title: 'Save the lead', body: 'Press “Create lead”. This step finishes when the lead is really saved.', find: inDialog('New lead', 'button', 'Create lead'), done: { on: 'saved', method: POST, path: /^\/leads$/ }, say: { ta: 'லீடைச் சேமிக்கவும்.', hi: 'लीड सेव कीजिए।' } },
    ],
  },
  {
    id: 'log-followup',
    needs: { text: 'Open the lead you spoke to.', list: '/leads' },
    title: 'Log a follow-up',
    outcome: 'The call is noted and the next follow-up date is set.',
    perm: ['leads.edit'],
    feature: 'leads',
    start: ({ to }) => (to?.startsWith('/leads/') ? to : undefined),
    steps: [
      {
        title: 'Open “Next follow-up”',
        body: 'After you speak to the customer, set when to call next. (The “Follow-up” button at the top makes a to-do instead.)',
        page: /^\/leads\/[^/]+$/,
        find: () => {
          const b = byText('button', /^(Set follow-up|Change)$/)
          return b && /Next follow-up/.test(b.closest('section,div[class*="rounded"]')?.textContent || '') ? b : byText('button', 'Set follow-up')
        },
        done: { on: 'visible', find: () => dialog('Next follow-up') },
        say: { ta: 'அடுத்த ஃபாலோ-அப்பைத் திறக்கவும்.', hi: 'अगला फ़ॉलो-अप खोलिए।' },
      },
      { title: 'Pick the next date', body: 'Type a date or use a quick pick: Tomorrow, In 3 days, Next week.', find: () => q('[role="dialog"] input[type="date"]'), done: { on: 'changed' }, say: { ta: 'அடுத்த தேதியைத் தேர்ந்தெடுக்கவும்.', hi: 'अगली तारीख चुनिए।' } },
      { title: 'Note what the customer said', body: 'One line is enough. It is saved on the lead’s timeline.', find: () => { const d = dialog('Next follow-up'); return d ? q('textarea', d) : null }, done: { on: 'filled', min: 3 }, optional: true, say: { ta: 'வாடிக்கையாளர் சொன்னதைக் குறிப்பிடவும்.', hi: 'ग्राहक ने जो कहा, वह लिखिए।' } },
      { title: 'Save', body: 'This step finishes when the new date is saved.', find: inDialog('Next follow-up', 'button', 'Save'), done: { on: 'saved', method: 'PATCH', path: /^\/leads\/[^/]+$/, check: (s) => !!s.body && typeof s.body === 'object' && 'followUp' in s.body }, say: { ta: 'சேமிக்கவும்.', hi: 'सेव कीजिए।' } },
    ],
  },
  {
    id: 'convert-quotation',
    needs: { text: 'Open an approved quotation.', list: '/billing?tab=quotation' },
    title: 'Turn a quotation into an invoice',
    outcome: 'An invoice is made from the approved quotation, with the same items.',
    perm: ['billing.create'],
    feature: 'billing',
    start: ({ to }) => (to?.startsWith('/billing/') ? to : undefined),
    steps: [
      { title: 'Press “Convert”', body: 'It is at the top of an approved quotation.', page: /^\/billing\/[^/]+$/, find: () => byText('button', 'Convert'), done: { on: 'visible', find: () => byText('[role="menuitem"]', 'To invoice') }, say: { ta: 'Convert பொத்தானை அழுத்தவும்.', hi: 'Convert बटन दबाइए।' } },
      { title: 'Choose “To invoice”', body: 'The invoice opens when it is made; this step finishes then.', find: () => byText('[role="menuitem"]', 'To invoice'), done: { on: 'saved', method: POST, path: /^\/billing\/docs\/[^/]+\/convert$/ }, say: { ta: '“To invoice” என்பதைத் தேர்ந்தெடுக்கவும்.', hi: '“To invoice” चुनिए।' } },
    ],
  },
  {
    id: 'record-payment',
    needs: { text: 'Open the invoice that was paid.', list: '/billing?tab=invoice' },
    title: 'Record a payment',
    outcome: 'The payment is on the invoice and the balance goes down.',
    perm: ['payments.create'],
    feature: 'billing',
    start: ({ to }) => (to?.startsWith('/billing/') ? to : undefined),
    steps: [
      { title: 'Press “Record payment”', body: 'A draft invoice needs “Issue” first.', page: /^\/billing\/[^/]+$/, find: () => byText('button', /^(Record payment|Payment received)$/), done: { on: 'visible', find: () => dialog('Record payment') }, say: { ta: 'Record payment பொத்தானை அழுத்தவும்.', hi: 'Record payment बटन दबाइए।' } },
      { title: 'Check the amount', body: 'It starts at the balance due. Change it for a part payment.', find: () => control(dialog('Record payment'), 'Amount'), done: { on: 'next' }, say: { ta: 'தொகையைச் சரிபார்க்கவும்.', hi: 'रकम जाँच लीजिए।' } },
      { title: 'Choose how it was paid', body: 'UPI, cash, card, bank transfer or cheque. Add the reference number if there is one.', find: () => control(dialog('Record payment'), 'Mode'), done: { on: 'next' }, say: { ta: 'பணம் செலுத்திய முறையைத் தேர்ந்தெடுக்கவும்.', hi: 'भुगतान का तरीका चुनिए।' } },
      { title: 'Save the payment', body: 'Press the “Record ₹…” button. This step finishes when the payment is saved.', find: inDialog('Record payment', 'button', /^Record\b/), done: { on: 'saved', method: POST, path: /^\/payments$/ }, say: { ta: 'பணத்தைப் பதிவு செய்யவும்.', hi: 'भुगतान दर्ज कीजिए।' } },
    ],
  },
  {
    id: 'assign-technician',
    needs: { text: 'Open the ticket that needs a technician.', list: '/services' },
    title: 'Assign a technician',
    outcome: 'The ticket has a technician and moves to Assigned; they are told at once.',
    perm: ['services.assign'],
    feature: 'service',
    start: ({ to }) => (to?.startsWith('/services/') ? to : undefined),
    steps: [
      { title: 'Press “Allocate”', body: 'It is in the Crew panel of the ticket.', page: /^\/services\/[^/]+$/, find: () => byText('button', /^(Allocate|Re-allocate)$/), done: { on: 'visible', find: () => dialog(/^(Allocate|Re-allocate) #/) }, say: { ta: 'Allocate பொத்தானை அழுத்தவும்.', hi: 'Allocate बटन दबाइए।' } },
      { title: 'Choose the technician', body: 'Add a helper if the job needs two people.', find: () => control(dialog(/^(Allocate|Re-allocate) #/), 'Technician', 'select'), done: { on: 'changed' }, say: { ta: 'டெக்னீஷியனைத் தேர்ந்தெடுக்கவும்.', hi: 'टेक्नीशियन चुनिए।' } },
      { title: 'Save', body: 'Press “Update ticket”. This step finishes when the ticket is updated.', find: inDialog(/^(Allocate|Re-allocate) #/, 'button', /^Update ticket/), done: { on: 'saved', method: POST, path: /^\/services\/[^/]+\/(reallocate|assign)$/ }, say: { ta: 'டிக்கெட்டைப் புதுப்பிக்கவும்.', hi: 'टिकट अपडेट कीजिए।' } },
    ],
  },
  {
    id: 'start-job',
    needs: { text: 'Open your job.', list: '/jobs' },
    title: 'Start a job',
    outcome: 'The job is In Progress, with the time (and place, if you allow it) you started.',
    perm: ['services.view'],
    feature: 'service',
    start: ({ to }) => (to?.startsWith('/services/') ? to : undefined),
    steps: [
      { title: 'Press “Start work” when you reach', body: 'Allow location when the phone asks; you can also start without it.', page: /^\/services\/[^/]+$/, find: () => byText('button', /^(Start work|Resume work)$/), done: { on: 'saved', method: POST, path: /^\/services\/[^/]+\/start$/ }, say: { ta: 'வேலையைத் தொடங்கவும்.', hi: 'काम शुरू कीजिए।' } },
    ],
  },
  {
    id: 'attendance-checkin',
    title: 'Check in for the day',
    outcome: 'Your check-in time is recorded for today.',
    perm: ['attendance.mark'],
    feature: 'attendance',
    start: '/attendance',
    steps: [
      { title: 'Press “Check in”', body: 'Allow location when asked. If your office needs a selfie, take it first.', page: /^\/attendance/, find: () => { const s = q('section[aria-label="Today"]'); return s ? byText('button', /^Check in$/, s) : null }, done: { on: 'saved', method: POST, path: /^\/attendance\/(check-in|requests)$/ }, say: { ta: 'செக்-இன் செய்யவும்.', hi: 'चेक-इन कीजिए।' } },
    ],
  },
  {
    id: 'approve-leave',
    title: 'Decide a leave request',
    outcome: 'The request is approved or rejected and the person is told.',
    perm: ['leave.approve'],
    feature: 'attendance',
    start: '/attendance?tab=requests',
    steps: [
      { title: 'Open “Requests”', body: 'Requests waiting for you are listed first.', page: /^\/attendance/, find: () => byText('[role="tab"]', /^Requests/), done: { on: 'when', test: () => byText('[role="tab"]', /^Requests/)?.getAttribute('aria-selected') === 'true' }, say: { ta: 'Requests தாவலைத் திறக்கவும்.', hi: 'Requests टैब खोलिए।' } },
      { title: 'Read the request', body: 'Check the dates and the reason, and who else is away then.', find: () => section('Waiting'), done: { on: 'next' }, say: { ta: 'கோரிக்கையைப் படிக்கவும்.', hi: 'अर्ज़ी पढ़िए।' } },
      { title: 'Approve, or reject with a reason', body: 'This step finishes when your decision is saved.', find: () => { const s = section('Waiting'); return s ? byText('button', 'Approve', s) : null }, done: { on: 'saved', method: POST, path: /^\/leave\/[^/]+\/decide$/ }, say: { ta: 'ஒப்புதல் அளிக்கவும் அல்லது நிராகரிக்கவும்.', hi: 'मंज़ूर या नामंज़ूर कीजिए।' } },
    ],
  },
  {
    id: 'decide-call',
    title: 'Handle a waiting call',
    outcome: 'The call is a lead now, or set aside with a reason.',
    perm: ['calls.view'],
    feature: 'leads',
    start: '/calls',
    steps: [
      { title: 'These calls are waiting', body: 'Each one is a call nobody has turned into a lead yet.', page: /^\/calls/, find: () => byText('button', 'Add to leads')?.closest('li') || null, done: { on: 'next' }, say: { ta: 'இந்த அழைப்புகள் காத்திருக்கின்றன.', hi: 'ये कॉल इंतज़ार कर रही हैं।' } },
      { title: 'Add it to leads, or set it aside', body: '“Add to leads” for an enquiry; “Ignore…” with a reason for a wrong number or spam. This step finishes when it is saved.', find: () => byText('button', 'Add to leads'), done: { on: 'saved', method: POST, path: /^\/calls\/[^/]+\/(accept|ignore)$/ }, say: { ta: 'லீடாகச் சேர்க்கவும் அல்லது காரணத்துடன் விட்டுவிடவும்.', hi: 'लीड में जोड़िए, या कारण के साथ छोड़िए।' } },
    ],
  },
  {
    id: 'field-checkin',
    title: 'Check in at a planned visit',
    outcome: 'The visit is recorded with the place and time you reached.',
    perm: ['field.use'],
    feature: 'field',
    start: '/field-visits?tab=day',
    steps: [
      { title: 'Start your field day', body: 'Your route is tracked only while the day is on.', page: /^\/field-visits/, find: () => byText('button', 'Start day'), skipIf: () => !byText('button', 'Start day'), done: { on: 'saved', method: POST, path: /^\/field\/day\/start$/ }, say: { ta: 'உங்கள் நாளைத் தொடங்கவும்.', hi: 'अपना दिन शुरू कीजिए।' } },
      { title: 'Press “Check in” on the visit', body: 'Do it when you reach the place.', find: () => { const s = section('Planned visits'); return s ? byText('button', 'Check in', s) : null }, done: { on: 'visible', find: () => dialog('Check in') }, say: { ta: 'சந்திப்பு இடத்தில் செக்-இன் செய்யவும்.', hi: 'विज़िट पर चेक-इन कीजिए।' } },
      { title: 'Confirm the check-in', body: 'Wait for “Location found”, add a photo if asked, then press “Check in”.', find: inDialog('Check in', 'button', 'Check in'), done: { on: 'saved', method: POST, path: /^\/field\/visits$/ }, say: { ta: 'செக்-இன்னை உறுதிப்படுத்தவும்.', hi: 'चेक-इन पक्का कीजिए।' } },
    ],
  },
]

export const flowById = (id: string | null | undefined) => FLOWS.find((f) => f.id === id) || null
