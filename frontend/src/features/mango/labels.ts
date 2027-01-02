import type { Tone } from '@/components/ui/misc'

/** Mango's agents and actions in plain words (the server's ids in modules/assist). */
export const AGENT_LABEL: Record<string, string> = {
  crm: 'Customers & leads',
  sales: 'Sales',
  finance: 'Finance & billing',
  purchase: 'Purchasing',
  hr: 'HR & attendance',
  inventory: 'Stock',
  service: 'Service desk',
  tasks: 'To-dos & delegation',
  exec: 'Business summary',
  memory: 'Notes',
}

export const SKILL_LABEL: Record<string, string> = {
  'leads.pending': 'Pending enquiries',
  'sales.compare': 'Compare sales',
  'finance.outstanding': 'Outstanding payments',
  'billing.invoice': 'Open a new invoice',
  'purchase.new': 'Open a new purchase',
  'finance.payment': 'Record a payment',
  'finance.credit': 'Approve credit',
  'hr.absent': 'Who is absent',
  'inventory.out': 'Out of stock',
  'service.assign': 'Assign a ticket',
  'tasks.delegate': 'Hand out to-dos',
  'tasks.delegations': 'Follow up to-dos handed out',
  'tasks.followup': 'Create follow-up to-dos',
  'tasks.handback': 'Hand back to-dos during leave',
  'purchase.request': 'Ask to buy (purchase request)',
  'objective.plan': 'Plan to-dos for a target',
  'objectives.progress': 'Targets and progress',
  'knowledge.answer': 'Answer from company documents',
  'forecast.stock': 'When stock runs out',
  'forecast.payments': 'Who may pay late',
  'exec.insights': 'What needs attention',
  'exec.summary': 'Business summary',
  'memory.save': 'Remember a note',
  'memory.find': 'Find notes',
  'memory.forget': 'Forget a note',
  'guide.ask': 'AI question about the plan',
  'guide.today': 'Your plan for today',
  'mango.chat': 'Chat with Mango (AI)',
}
/** Mango's workflow rules (modules/rules/catalog.js on the server). */
export const RULE_LABEL: Record<string, string> = {
  new_enquiry: 'New enquiry',
  silent_customer: 'Silent customer',
  low_stock: 'Low stock',
  invoice_due_soon: 'Invoice due soon',
  overdue_payment: 'Overdue payment',
  leave_cover: 'Leave',
  late_delivery: 'Delayed delivery',
  repeat_failure: 'Repeated failure',
  slow_approval: 'Delayed approval',
  blocked_task: 'Blocked to-do',
  target_risk: 'Target at risk',
  service_sla: 'Service response time',
  vendor_bill_due: 'Supplier bill due',
  late_purchase_order: 'Late purchase order',
  partner_bill_due: 'Partner bill due',
  partner_low_stock: 'Low stock at a partner',
  warranty_grace_ending: 'Unsold stock: warranty about to start',
  claim_delayed: 'Warranty claim waiting',
}
export const skillLabel = (id: string | null | undefined) => {
  if (!id) return ''
  if (id.startsWith('rule.')) return `Rule: ${RULE_LABEL[id.slice(5)] || id.slice(5)}`
  return SKILL_LABEL[id] || id
}

export const KIND: Record<string, { label: string; tone: Tone }> = {
  read: { label: 'Read', tone: 'neutral' },
  open: { label: 'Opened a page', tone: 'neutral' },
  proposal: { label: 'Proposed', tone: 'info' },
  action: { label: 'Done', tone: 'ok' },
  refused: { label: 'Refused', tone: 'warn' },
  declined: { label: 'Said no', tone: 'neutral' },
  failed: { label: 'Failed', tone: 'bad' },
  ask: { label: 'AI answer', tone: 'accent' },
  request: { label: 'Asked for approval', tone: 'info' },
  approved: { label: 'Approved', tone: 'ok' },
  rejected: { label: 'Not approved', tone: 'neutral' },
  told: { label: 'Told people', tone: 'info' },
}

/** What a rule did about one finding. */
export const RUN_STATUS: Record<string, { label: string; tone: Tone }> = {
  running: { label: 'Running', tone: 'info' },
  done: { label: 'Done', tone: 'ok' },
  proposed: { label: 'Waiting for approval', tone: 'warn' },
  told: { label: 'Told people', tone: 'info' },
  skipped: { label: 'Nothing to do', tone: 'neutral' },
  failed: { label: 'Failed', tone: 'bad' },
}

/** A run's label: a proposal shows what became of it (approved, not approved, expired). */
export function runStatus(status: string, approval?: string | null): { label: string; tone: Tone } {
  if (status === 'proposed' && approval && approval !== 'pending') {
    if (approval === 'done') return { label: 'Approved', tone: 'ok' }
    if (approval === 'running') return { label: 'Approved, running', tone: 'info' }
    if (approval === 'rejected') return { label: 'Not approved', tone: 'neutral' }
    if (approval === 'expired') return { label: 'Proposal expired', tone: 'neutral' }
    if (approval === 'failed') return { label: 'Approved, failed', tone: 'bad' }
  }
  return RUN_STATUS[status] || { label: status, tone: 'neutral' }
}

export const STATUS: Record<string, { label: string; tone: Tone }> = {
  pending: { label: 'Waiting', tone: 'warn' },
  running: { label: 'Running', tone: 'info' },
  done: { label: 'Done', tone: 'ok' },
  rejected: { label: 'Not approved', tone: 'neutral' },
  expired: { label: 'Expired', tone: 'neutral' },
  failed: { label: 'Failed', tone: 'bad' },
}

export const LEVEL_LABEL = ['0 · How-to only', '1 · Reads', '2 · Opens pages', '3 · Creates after yes', '4 · Money with password', '5 · On its own']
