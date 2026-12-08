import { Link } from 'react-router-dom'
import { Mail } from 'lucide-react'
import { APP_NAME, cn, fmtDate } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { buttonClass } from '@/components/ui/button'
import { Badge, Panel } from '@/components/ui/misc'
import { useMailStatus } from '../mail/Compose'

/** Mail is part of the plan's WhatsApp & mail features and needs mail.use, like the Mail menu entry. */
export function useCanMail() {
  const can = useCan()
  const feature = useAuth((s) => !!s.profile && (s.profile.platformRole === 'superadmin' || s.profile.features.includes('whatsapp')))
  return feature && can('mail.use')
}

/** "My email": connect your own mailbox once, then send quotations, invoices and messages from it. */
export function MyEmailPanel({ className }: { className?: string }) {
  const status = useMailStatus()
  const s = status.data
  return (
    <Panel
      title="My email"
      className={className}
      actions={s && <Badge tone={s.via === 'own' ? 'ok' : 'neutral'}>{s.via === 'own' ? 'Connected' : 'Not connected'}</Badge>}
    >
      <div className="flex flex-wrap items-center gap-3">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-tint text-accent" aria-hidden><Mail className="h-5 w-5" /></span>
        <p className="min-w-0 flex-1 text-[13px] text-dim">
          Connect your own email once — then send quotations, invoices and messages from your own address.
          {s?.via === 'own' && s.account?.email && <> Connected as <b className="text-fg">{s.account.email}</b>.</>}
        </p>
        <Link to="/mail" className={buttonClass({ size: 'sm', variant: 'secondary' })}>Open</Link>
      </div>
    </Panel>
  )
}

/** "<app> · Version <build> · <build date>" at the bottom of Settings. */
export function VersionFooter({ className }: { className?: string }) {
  return (
    <p className={cn('py-2 text-center text-xs font-medium text-faint', className)}>
      {APP_NAME} · Version {__APP_VERSION__} · {fmtDate(__BUILD_DATE__)}
    </p>
  )
}
