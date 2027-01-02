import { useEffect, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { onSaved, type Saved } from '@/lib/api'
import { refreshGuideSoon } from '@/lib/socket'
import { can } from '@/store/auth'
import { Mascot } from './Mascot'
import { useGuide, type GuideToday } from './data'
import { effectiveLang, sayItem, speak } from './voice'
import { TourHost } from './tour/TourHost'
import { canGuide, useTour } from './tour/store'

/**
 * MangoFlo Guide, app-wide: the walkthrough overlay, a refresh of today's plan after every accepted
 * save, and "what next" prompts — after a known step of a business process, and whenever an item on
 * the plan is confirmed done. Prompts only point at work this person may do; they never act alone.
 */
export function GuideHost() {
  useNextSteps()
  return <TourHost />
}

type Prompt = { title: string; body: string; label: string; run: () => void }
const obj = (v: unknown) => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {})
const idOf = (path: string) => path.split('/')[path.startsWith('/billing/docs/') ? 3 : 2]

/** The next step of a business process, from the save that just went through (or null). */
function workflowPrompt(s: Saved, open: (to: string, flow?: string) => void): Prompt | null {
  const body = obj(s.body)
  const data = obj(s.data)
  if (s.method === 'POST' && /^\/billing\/docs\/[^/]+\/status$/.test(s.path) && body.status === 'Approved' && can('billing.create')) {
    const to = `/billing/${idOf(s.path)}`
    return { title: 'Quotation approved', body: 'Next: turn it into an invoice, with the same items.', label: 'Make the invoice', run: () => open(to, 'convert-quotation') }
  }
  if (s.method === 'POST' && /^\/billing\/docs\/[^/]+\/convert$/.test(s.path) && body.to === 'invoice' && data.id && can('payments.create')) {
    return { title: `Invoice ${String(data.number || '')} made`, body: 'Next: send it to the customer, and record the payment when it comes in.', label: 'Record a payment', run: () => open(`/billing/${String(data.id)}`, 'record-payment') }
  }
  if (s.method === 'POST' && s.path === '/services' && data.id && !data.technicianId && can('services.assign')) {
    return { title: 'Ticket saved', body: 'Next: assign a technician so the job can be planned.', label: 'Assign a technician', run: () => open(`/services/${String(data.id)}`, 'assign-technician') }
  }
  if (s.method === 'POST' && /^\/services\/[^/]+\/done$/.test(s.path) && data.status === 'Awaiting Payment') {
    return { title: 'Work done', body: 'Next: collect the payment from the customer before you leave.', label: 'Open the ticket', run: () => open(`/services/${idOf(s.path)}`) }
  }
  // `open: false`: the number belongs to a lead this login cannot open, so there is no next step to offer.
  if (s.method === 'POST' && /^\/calls\/[^/]+\/accept$/.test(s.path) && obj(data.lead).id && obj(data.lead).open !== false && can('leads.view')) {
    return { title: 'The call is a lead now', body: 'Next: call them back and set the follow-up date.', label: 'Open the lead', run: () => open(`/leads/${String(obj(data.lead).id)}`) }
  }
  if (s.method === 'POST' && s.path === '/leads' && data.id && !data.followUp && can('leads.edit')) {
    return { title: 'Lead saved', body: 'Next: set when to follow up, so it comes back on your plan that day.', label: 'Set the follow-up', run: () => open(`/leads/${String(data.id)}`, 'log-followup') }
  }
  return null
}

function useNextSteps() {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const { data: g } = useGuide()
  const prefs = useRef(g?.prefs)
  useEffect(() => {
    prefs.current = g?.prefs
  }, [g?.prefs])
  const lastWorkflow = useRef(0)

  const announce = (plan: GuideToday, doneTitle: string) => {
    const next = plan.next && plan.next.priority !== 'upcoming' ? plan.next : null
    toast(`Done: ${doneTitle}`, {
      id: 'guide-next',
      description: next ? `Next: ${next.title}` : `That was the last thing on your plan for now. ${plan.progress.done} done today.`,
      duration: 9000,
      icon: <Mascot state={next ? 'success' : 'completion'} size={30} label={false} />,
      action: next ? { label: next.action.label, onClick: () => navigate(next.action.to) } : undefined,
    })
    if (plan.prefs.voice) {
      const lang = effectiveLang(plan.prefs.lang)
      const lead = lang === 'ta' ? 'முடிந்தது. அடுத்து: ' : lang === 'hi' ? 'हो गया। अगला: ' : 'Done. Next: '
      speak(next ? lead + sayItem(next, lang) : lead.split(/[.।]/)[0], lang)
    }
  }

  const show = (p: Prompt, state: 'success' | 'guidance' = 'success') =>
    toast(p.title, { id: 'guide-next', description: p.body, duration: 10000, icon: <Mascot state={state} size={30} label={false} />, action: { label: p.label, onClick: p.run } })

  // Every accepted save may finish (or add) plan items: refresh the plan shortly, and suggest the next step.
  useEffect(
    () =>
      onSaved((s) => {
        if (s.path.startsWith('/guide/')) return
        refreshGuideSoon(qc, 500)
        const mode = prefs.current?.mode
        if (!mode || mode === 'expert' || useTour.getState().run) return
        const p = workflowPrompt(s, (to, flow) => {
          // Beginners are walked through it; everyone else is taken straight to the record.
          if (flow && mode === 'beginner' && canGuide(flow)) useTour.getState().start(flow, { to })
          else navigate(to)
        })
        if (!p) return
        lastWorkflow.current = Date.now()
        show(p)
        if (prefs.current?.voice) speak(`${p.title}. ${p.body}`, 'en')
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one listener for the session
    [qc, navigate],
  )

  // When the plan shows an item as done (proved by its record), say so and offer the next one.
  const seen = useRef<Set<string> | null>(null)
  useEffect(() => {
    if (!g) return
    const keys = new Set(g.completed.map((c) => c.key))
    if (seen.current === null || seen.current.size > keys.size) {
      seen.current = keys // first load (or a new day): nothing to announce
      return
    }
    const fresh = g.completed.filter((c) => !seen.current!.has(c.key))
    seen.current = keys
    if (!fresh.length || g.prefs.mode === 'expert' || useTour.getState().run) return
    if (Date.now() - lastWorkflow.current < 6000) return // the process step's own prompt already said what is next
    announce(g, fresh[0].title)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reacts to new plan data only
  }, [g])

}
