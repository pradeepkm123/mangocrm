import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Bell, BellRing } from 'lucide-react'
import { get, post } from '@/lib/api'
import { enablePush, pushStatus } from '@/lib/pwa'
import { ago, cn } from '@/lib/utils'
import type { Notification } from '@/lib/types'
import { useAuth } from '@/store/auth'
import { Menu, MenuContent, MenuItem, MenuTrigger } from '@/components/ui/menu'

/** Emoji per notification type: the most specific prefix wins, then the area, then a bell. */
const ICONS: [string, string][] = [
  ['service.started', '🔧'], ['service.paused', '⏸️'], ['service.done', '✅'], ['service.collection', '💰'], ['service.discount', '🏷️'], ['service.discount_decided', '🏷️'], ['service.assigned', '🧰'], ['service', '🛠️'],
  ['lead.new', '✨'], ['lead.followup', '📞'], ['lead_list', '📋'], ['lead', '🎯'],
  ['calls', '📞'], ['task', '📝'], ['note', '🗒️'],
  ['leave.approved', '✅'], ['leave.rejected', '❌'], ['leave', '🗓️'], ['attendance', '🕘'],
  ['advance', '💵'], ['payroll', '🧾'], ['billing', '🧾'],
  ['holiday.wish', '🎉'], ['holiday', '🏖️'], ['birthday', '🎂'],
  ['hrms.grievance.new', '📥'], ['hrms.grievance.activity', '💬'], ['hrms.grievance.assigned', '📌'], ['hrms.grievance.reply', '💬'], ['hrms.grievance.status', '🔄'], ['hrms.grievance.resolved', '✅'], ['hrms.grievance.closed', '🔒'], ['hrms.grievance.reopen', '🔁'], ['hrms.grievance', '🛡️'],
  ['hrms.document.ready', '📄'],
  ['hrms.asset.return', '📦'], ['hrms.asset.warranty', '🛡️'], ['hrms.asset', '💻'],
  ['hrms.exit.new', '📝'], ['hrms.exit.review', '🔎'], ['hrms.exit.approved', '✅'], ['hrms.exit.waived', '✂️'], ['hrms.exit.withdrawn', '↩️'], ['hrms.exit.completed', '🏁'], ['hrms.exit.reminder', '⏰'], ['hrms.exit.interview', '🗣️'], ['hrms.exit', '🚪'],
  ['hrms.settlement.approval', '✍️'], ['hrms.settlement.approved', '✅'], ['hrms.settlement.paid', '💰'], ['hrms.settlement.cancelled', '🚫'], ['hrms.settlement', '🧮'],
  ['hrms.announcement.reminder', '⏰'], ['hrms.announcement', '📢'], ['hrms.event.reminder', '⏰'], ['hrms.event.cancel', '🚫'], ['hrms.event.update', '🔄'], ['hrms.event.invite', '🎟️'], ['hrms', '🧑‍💼'],
  ['chat.mention', '📣'], ['chat', '💬'], ['whatsapp', '💬'],
  ['backup', '💾'], ['materials', '📦'], ['warranty', '🛡️'], ['project', '🏗️'], ['field', '📍'],
  ['team', '👥'], ['platform', '🏢'], ['plan', '⭐'],
]
export const notifIcon = (type: string) => ICONS.find(([k]) => type === k || type.startsWith(`${k}.`))?.[1] || '🔔'

/**
 * "Turn on" for push alerts, offered only when it can really work: the server has push keys,
 * this browser supports push, the person has not blocked it, and this device is not subscribed yet.
 */
function PushBanner({ open }: { open: boolean }) {
  const qc = useQueryClient()
  // Alerts on a device are the staff's: a partner's portal login is never offered them, and nothing is asked of the server for it (it refuses).
  const portal = useAuth((s) => Boolean(s.profile?.partner))
  const status = useQuery({ queryKey: ['push-status'], queryFn: pushStatus, enabled: open && !portal, staleTime: 5 * 60_000, retry: false })
  const on = useMutation({
    mutationFn: enablePush,
    onSuccess: () => toast.success('Push notifications are on for this device'),
    onError: (e) => toast.error((e as Error).message),
    onSettled: () => qc.invalidateQueries({ queryKey: ['push-status'] }),
  })
  const s = status.data
  if (!s?.supported || !s.configured || s.subscribed || s.permission === 'denied') return null
  return (
    <div className="mx-1.5 mb-1.5 rounded-xl bg-tint">
      <MenuItem onSelect={() => on.mutate()} disabled={on.isPending}>
        <BellRing className="h-4 w-4 shrink-0 text-accent" aria-hidden />
        <span className="min-w-0 flex-1 text-[12.5px] leading-snug">Get alerts on your phone even when the app is closed</span>
        <span className="shrink-0 rounded-lg bg-accent px-2.5 py-1 text-[11.5px] font-bold text-accent-fg">{on.isPending ? 'Turning on…' : 'Turn on'}</span>
      </MenuItem>
    </div>
  )
}

/** Top-bar bell: latest notifications with type icon, title, text and time; opens the linked record. */
export function NotificationsMenu({ buttonClassName }: { buttonClassName: string }) {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const [open, setOpen] = useState(false)
  const { data } = useQuery({ queryKey: ['notifications'], queryFn: () => get<{ items: Notification[]; unread: number }>('/notifications'), refetchInterval: 120_000 })
  const read = (n?: Notification) => {
    const mark = !n || !n.readAt ? post(n ? `/notifications/${n.id}/read` : '/notifications/read') : Promise.resolve()
    // Opening the record matters more than the read mark: the tap does not wait for the server (a slow or stuck connection must not hold it),
    // and the list is asked for again when the mark has been answered, whether it worked or not.
    if (n?.link) navigate(n.link)
    void Promise.resolve(mark).catch(() => undefined).then(() => qc.invalidateQueries({ queryKey: ['notifications'] }))
  }
  return (
    <Menu open={open} onOpenChange={setOpen}>
      <MenuTrigger asChild>
        <button className={buttonClassName} aria-label={`Notifications${data?.unread ? `, ${data.unread} unread` : ''}`}>
          <Bell className="h-5 w-5" />
          {!!data?.unread && <span className="absolute right-2 top-2 grid h-4 min-w-4 place-items-center rounded-full bg-bad px-1 text-[10px] font-extrabold text-white">{data.unread > 9 ? '9+' : data.unread}</span>}
        </button>
      </MenuTrigger>
      <MenuContent className="w-[360px] max-w-[calc(100vw-24px)]">
        <div className="flex items-center justify-between px-3 py-2">
          <b className="text-sm">Notifications</b>
          {!!data?.unread && (
            // An item of the menu, so the arrow keys reach it (a plain button is skipped by the menu); it keeps the panel open, and it is 36 px tall for a finger.
            <MenuItem className="-my-2 -mr-2.5 min-h-9 px-2.5 py-2 text-xs font-bold text-accent" onSelect={(e) => { e.preventDefault(); read() }}>
              Mark all read
            </MenuItem>
          )}
        </div>
        <PushBanner open={open} />
        <div className="max-h-[60vh] overflow-y-auto">
          {!data?.items.length && <p className="px-3 py-8 text-center text-[13px] text-faint">You’re all caught up.</p>}
          {data?.items.map((n) => (
            <MenuItem key={n.id} onSelect={() => read(n)}>
              <span className="grid h-9 w-9 shrink-0 self-start place-items-center rounded-xl bg-s2 text-[17px] leading-none" aria-hidden>
                {notifIcon(n.type)}
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-start gap-2">
                  <span className={cn('min-w-0 flex-1 leading-snug [overflow-wrap:anywhere]', n.readAt ? 'font-semibold' : 'font-bold')}>{n.title}</span>
                  {!n.readAt && <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-accent" aria-label="Unread" />}
                </span>
                {n.body && <span className="mt-0.5 line-clamp-2 block text-xs font-medium text-dim [overflow-wrap:anywhere]">{n.body}</span>}
                <span className="mt-0.5 block text-[11px] font-medium text-faint">{ago(n.createdAt)}</span>
              </span>
            </MenuItem>
          ))}
        </div>
      </MenuContent>
    </Menu>
  )
}
