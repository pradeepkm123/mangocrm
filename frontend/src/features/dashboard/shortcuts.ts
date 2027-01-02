import { CalendarClock, FileText, Fingerprint, MessageSquare, Target, Wrench } from 'lucide-react'
import type { useUi } from '@/store/ui'

type Quick = NonNullable<ReturnType<typeof useUi.getState>['quick']>

export type Shortcut = { key: string; title: string; sub: string; icon: typeof Target; quick?: Quick; to?: string; perm: string; tone: string }
const SHORTCUTS: Shortcut[] = [
  { key: 'lead', title: 'Capture a lead', sub: 'Add an enquiry and its follow-up', icon: Target, quick: 'lead', perm: 'leads.create', tone: 'from-[#7b78f5] to-[#4f4bd8]' },
  { key: 'service', title: 'Log a service job', sub: 'Create a ticket and assign it', icon: Wrench, quick: 'service', perm: 'services.create', tone: 'from-[#5aa9ff] to-[#3b6fe0]' },
  { key: 'quote', title: 'Send a quotation', sub: 'Price it with GST in a minute', icon: FileText, quick: 'quotation', perm: 'billing.create', tone: 'from-[#ff8fae] to-[#e5487a]' },
  { key: 'task', title: 'Plan your day', sub: 'Add a to-do or a reminder', icon: CalendarClock, quick: 'task', perm: 'tasks.create', tone: 'from-[#3cd3a3] to-[#0f9a73]' },
  { key: 'chat', title: 'Talk to your team', sub: 'Messages, photos and voice notes', icon: MessageSquare, to: '/chat', perm: 'chat.use', tone: 'from-[#7b78f5] to-[#4f4bd8]' },
  { key: 'attendance', title: 'Mark attendance', sub: 'Check in with your location', icon: Fingerprint, to: '/attendance', perm: 'attendance.mark', tone: 'from-[#5aa9ff] to-[#3b6fe0]' },
]

/** The shortcuts this person may use (at most three): none means the Quick actions card is not drawn. */
export const quickShortcuts = (can: (p: string) => boolean) => SHORTCUTS.filter((s) => can(s.perm)).slice(0, 3)

