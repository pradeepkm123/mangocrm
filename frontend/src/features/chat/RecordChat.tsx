import { useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { ExternalLink, MessageSquare, Users } from 'lucide-react'
import { ApiError, post } from '@/lib/api'
import { cn } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button, buttonClass } from '@/components/ui/button'
import { ErrorState, Panel } from '@/components/ui/misc'
import type { ChatDetail, RecordKind } from './api'
import { ChatThread } from './ChatThread'
import { ChatInfo } from './ChatInfo'

const HINT: Record<RecordKind, string> = {
  lead: 'Discuss this lead with your team. Everyone who can see the lead can read and reply.',
  service: 'Discuss this ticket with your team. Everyone who can see the ticket can read and reply.',
  project: 'Team chat for this project. Members and managers who can see the project can read and reply.',
}

/**
 * The discussion thread of a lead, service ticket or project, for detail pages. Opening it makes
 * the viewer a participant (live updates and unread counts in Chat). Hidden without chat access.
 *
 * `details` adds the discussion's details: participants with their roles, mute, and a direct
 * message to any of them (from the thread header in `bare` mode, a "Participants" button on the panel).
 */
export function RecordChat({ kind, id, title = 'Discussion', className, bare, height = 'h-[26rem]', details = false }: { kind: RecordKind; id: string; title?: ReactNode; className?: string; bare?: boolean; height?: string; details?: boolean }) {
  const can = useCan()
  const navigate = useNavigate()
  const [info, setInfo] = useState(false)
  const enabled = can('chat.use')
  // Not keyed under "chat": chat events must not re-run this POST.
  const q = useQuery({ queryKey: ['chat-record', kind, id], queryFn: () => post<ChatDetail>('/chats/record', { kind, id }), enabled, staleTime: Infinity, retry: false })
  if (!enabled) return null
  if (q.error instanceof ApiError && [403, 404].includes(q.error.status)) return null
  const openInfo = details && q.data ? () => setInfo(true) : undefined
  const body = q.error ? (
    <ErrorState error={q.error} onRetry={q.refetch} />
  ) : q.data ? (
    <ChatThread chatId={q.data.id} header={!!bare && details} onInfo={openInfo} className={cn(height, !bare && '-mx-5 -mb-5 border-t border-line')} emptyHint={HINT[kind]} />
  ) : (
    <div className={cn(height, 'grid place-items-center text-sm text-faint')}>Loading discussion…</div>
  )
  // "Message" on a participant opens (or creates) the direct chat in Chat.
  const infoSheet = details && q.data && <ChatInfo chatId={q.data.id} open={info} onOpenChange={setInfo} onLeft={() => undefined} onOpenChat={(chatId) => navigate(`/chat?c=${chatId}`)} />
  if (bare)
    return (
      <div className={className}>
        {body}
        {infoSheet}
      </div>
    )
  return (
    <Panel
      className={cn('overflow-hidden', className)}
      title={<span className="flex items-center gap-2"><MessageSquare className="h-4 w-4 text-accent" /> {title}</span>}
      actions={
        q.data && (
          <>
            {openInfo && (
              <Button variant="ghost" size="sm" onClick={openInfo}>
                <Users className="h-4 w-4" /> Participants
              </Button>
            )}
            <Link to={`/chat?c=${q.data.id}`} className={buttonClass({ variant: 'ghost', size: 'sm' })}>
              <ExternalLink className="h-4 w-4" /> Open in Chat
            </Link>
          </>
        )
      }
    >
      {body}
      {infoSheet}
    </Panel>
  )
}
