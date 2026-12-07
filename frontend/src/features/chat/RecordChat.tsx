import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { ExternalLink, MessageSquare } from 'lucide-react'
import { ApiError, post } from '@/lib/api'
import { cn } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { buttonClass } from '@/components/ui/button'
import { ErrorState, Panel } from '@/components/ui/misc'
import type { ChatDetail, RecordKind } from './api'
import { ChatThread } from './ChatThread'

const HINT: Record<RecordKind, string> = {
  lead: 'Discuss this lead with your team. Everyone who can see the lead can read and reply.',
  service: 'Discuss this ticket with your team. Everyone who can see the ticket can read and reply.',
  project: 'Team chat for this project. Members and managers who can see the project can read and reply.',
}

/**
 * The discussion thread of a lead, service ticket or project, for detail pages. Opening it makes
 * the viewer a participant (live updates and unread counts in Chat). Hidden without chat access.
 */
export function RecordChat({ kind, id, title = 'Discussion', className, bare, height = 'h-[26rem]' }: { kind: RecordKind; id: string; title?: string; className?: string; bare?: boolean; height?: string }) {
  const can = useCan()
  const enabled = can('chat.use')
  // Not keyed under "chat": chat events must not re-run this POST.
  const q = useQuery({ queryKey: ['chat-record', kind, id], queryFn: () => post<ChatDetail>('/chats/record', { kind, id }), enabled, staleTime: Infinity, retry: false })
  if (!enabled) return null
  if (q.error instanceof ApiError && [403, 404].includes(q.error.status)) return null
  const body = q.error ? (
    <ErrorState error={q.error} onRetry={q.refetch} />
  ) : q.data ? (
    <ChatThread chatId={q.data.id} header={false} className={cn(height, !bare && '-mx-5 -mb-5 border-t border-line')} emptyHint={HINT[kind]} />
  ) : (
    <div className={cn(height, 'grid place-items-center text-sm text-faint')}>Loading discussion…</div>
  )
  if (bare) return <div className={className}>{body}</div>
  return (
    <Panel
      className={cn('overflow-hidden', className)}
      title={<span className="flex items-center gap-2"><MessageSquare className="h-4 w-4 text-accent" /> {title}</span>}
      actions={
        q.data && (
          <Link to={`/chat?c=${q.data.id}`} className={buttonClass({ variant: 'ghost', size: 'sm' })}>
            <ExternalLink className="h-4 w-4" /> Open in Chat
          </Link>
        )
      }
    >
      {body}
    </Panel>
  )
}
