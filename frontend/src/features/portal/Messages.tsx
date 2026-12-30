import { useSearchParams } from 'react-router-dom'
import { api, get, post, qs } from '@/lib/api'
import { useAuth } from '@/store/auth'
import { PageHeader } from '@/components/ui/misc'
import { Inbox, type Contact, type FileView, type Row, type Source, type StartBody, type Thread } from '@/features/messages/Inbox'
import { usePortalCan } from './ui'

/** A file for a message, uploaded from the portal (photo or PDF): the partner's own until it is sent. */
export const portalUpload = async (f: File) => {
  const form = new FormData()
  form.append('file', f, f.name)
  return (await api<{ data: FileView }>('/portal/messages/files', { method: 'POST', form })).data
}

/** The portal's calls: the server lists only this partner's conversations and whom it may write to. */
export const usePortalSource = (): Source => {
  const can = usePortalCan()
  return {
    key: ['conversations', 'portal'],
    list: (q) => get<{ items: Row[]; unread: number }>(`/portal/messages${qs(q)}`),
    open: (id) => get<Thread>(`/portal/messages/${id}`),
    send: (id, b) => post<Thread>(`/portal/messages/${id}`, b),
    start: (b: StartBody) => post<Thread>('/portal/messages', b),
    contacts: (q) => get<Contact[]>(`/portal/messages/contacts${qs({ q })}`),
    upload: portalUpload,
    canWrite: can('messages.manage'),
  }
}

const WHO = {
  vendor: 'The company you supply.',
  distributor: 'The company and the dealers you supply.',
  dealer: 'The company, your distributor, and the customers who asked you for service.',
} as const

export function PortalMessages() {
  const kind = useAuth((s) => s.profile?.partner?.kind)
  const [params, setParams] = useSearchParams()
  const source = usePortalSource()
  const select = (id: string | null) => setParams((p) => { const n = new URLSearchParams(p); if (id) n.set('c', id); else n.delete('c'); return n }, { replace: !id })
  return (
    <div>
      <PageHeader title="Messages" subtitle={`Conversations with those you work with: ${kind ? WHO[kind as keyof typeof WHO] : ''}`} />
      <Inbox source={source} selected={params.get('c')} onSelect={select} />
    </div>
  )
}
