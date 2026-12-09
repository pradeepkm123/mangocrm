import { lazy, Suspense, useState, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { MessageCircle } from 'lucide-react'
import { api, post, qs } from '@/lib/api'
import type { Lead } from '@/lib/types'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Select } from '@/components/ui/form'
import { ErrorState, Skeleton } from '@/components/ui/misc'
import { errMsg } from '../shared'
import { Conversation } from '../whatsapp/Conversation'
import { fmtPhone, numberName, useWaStatus, type Thread, type ThreadList } from '../whatsapp/api'
import { leadName } from './LeadParts'

const SetupSheet = lazy(() => import('../whatsapp/Setup').then((m) => ({ default: m.SetupSheet })))

/**
 * The lead's WhatsApp chat inside the lead panel / page: the chat linked to the lead, else one with
 * its WhatsApp or phone number (the server applies the usual chat visibility). Without a chat,
 * people who may send can start one; when WhatsApp is not connected it says so (and offers setup
 * to those who manage WhatsApp). Mount only for whatsapp.view on a plan with WhatsApp.
 */
export default function LeadWhatsApp({ lead, height = 'h-[36rem]' }: { lead: Lead; height?: string }) {
  const qc = useQueryClient()
  const status = useWaStatus()
  const phone = lead.whatsapp || lead.phone || ''
  const [picked, setPicked] = useState<string | null>(null)
  const [numberId, setNumberId] = useState('')
  const [setup, setSetup] = useState(false)
  const threads = useQuery({
    queryKey: ['whatsapp', 'threads', 'lead', lead.id, phone],
    queryFn: () => api<ThreadList>(`/whatsapp/threads${qs({ tab: 'all', leadId: lead.id, phone: phone || undefined, limit: 10 })}`),
    enabled: !!status.data,
  })
  const start = useMutation({
    mutationFn: (nid: string) => post<Thread>('/whatsapp/threads', { numberId: nid, phone, name: leadName(lead), leadId: lead.id }),
    onSuccess: (t) => {
      setPicked(t.id)
      qc.invalidateQueries({ queryKey: ['whatsapp', 'threads'] })
    },
    onError: errMsg,
  })

  if (status.error) return <ErrorState error={status.error} onRetry={() => status.refetch()} />
  if (threads.error) return <ErrorState error={threads.error} onRetry={() => threads.refetch()} />
  const s = status.data
  if (!s || !threads.data) return <Skeleton className="h-24" />

  // The chat linked to this lead first, then the most recent one on its number.
  const list = [...threads.data.data].sort((a, b) => Number(b.lead?.id === lead.id) - Number(a.lead?.id === lead.id))
  const active = list.find((t) => t.id === picked) || list[0]
  const ready = s.numbers.filter((n) => n.ready)
  const setupSheet = setup && (
    <Suspense fallback={null}>
      <SetupSheet open onOpenChange={setSetup} />
    </Suspense>
  )

  if (active)
    return (
      <div>
        {list.length > 1 && (
          <div className="mb-2 flex flex-wrap gap-1.5" role="tablist" aria-label="WhatsApp chats">
            {list.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={t.id === active.id}
                onClick={() => setPicked(t.id)}
                className={cn('h-8 rounded-[10px] border px-3 text-xs font-bold', t.id === active.id ? 'border-accent bg-tint text-accent' : 'border-line bg-surface text-dim hover:text-fg')}
              >
                {numberName(t.number)} · {fmtPhone(t.phone)}
              </button>
            ))}
          </div>
        )}
        <div className={cn('flex flex-col overflow-hidden rounded-2xl border border-line bg-surface', height)}>
          <Conversation key={active.id} id={active.id} status={s} embedded onBack={() => undefined} onSetup={s.can.manage ? () => setSetup(true) : undefined} />
        </div>
        {setupSheet}
      </div>
    )

  // No chat yet.
  let body: ReactNode
  if (!s.configured)
    body = (
      <>
        <p>
          <b className="text-fg">WhatsApp is not connected yet.</b> Messages cannot be sent or received from the CRM until {s.can.manage ? 'you connect' : 'an administrator connects'} a WhatsApp Business number.
        </p>
        {s.can.manage && (
          <Button size="sm" className="mt-3" onClick={() => setSetup(true)}>
            Set up WhatsApp
          </Button>
        )}
      </>
    )
  else if (!phone) body = <p>Add the lead’s phone or WhatsApp number to chat with them on WhatsApp.</p>
  else if (!s.can.send) body = <p>No WhatsApp chat with this lead yet.</p>
  else if (!ready.length)
    body = (
      <>
        <p>No WhatsApp number is ready to send from{s.can.manage ? '' : ' that you can use'}.</p>
        {s.can.manage && (
          <Button size="sm" variant="secondary" className="mt-3" onClick={() => setSetup(true)}>
            WhatsApp numbers
          </Button>
        )}
      </>
    )
  else {
    const nid = numberId || ready[0].id
    body = (
      <>
        <p>
          No WhatsApp chat with {leadName(lead)} yet. They have not written to you, so the first message must be an approved template.
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {ready.length > 1 && (
            <Select value={nid} onChange={(e) => setNumberId(e.target.value)} className="h-9 w-auto" aria-label="From number">
              {ready.map((n) => (
                <option key={n.id} value={n.id}>
                  {numberName(n)}
                </option>
              ))}
            </Select>
          )}
          <Button size="sm" loading={start.isPending} onClick={() => start.mutate(nid)}>
            <MessageCircle className="h-4 w-4" /> Start WhatsApp chat
          </Button>
        </div>
      </>
    )
  }
  return (
    <div className="rounded-2xl border border-dashed border-line px-4 py-4 text-[13px] text-dim">
      {body}
      {setupSheet}
    </div>
  )
}
