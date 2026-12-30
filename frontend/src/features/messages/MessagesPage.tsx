import { useMemo } from 'react'
import { useSearchParams } from 'react-router-dom'
import { get, post, qs } from '@/lib/api'
import { uploadFile } from '@/lib/files'
import { useCan } from '@/store/auth'
import { PageHeader } from '@/components/ui/misc'
import { Inbox, type Contact, type Row, type Source, type StartBody, type Thread } from './Inbox'

/** Staff: the company's conversations their role covers, one per party and subject. */
export default function MessagesPage() {
  const can = useCan()
  const [params, setParams] = useSearchParams()
  const selected = params.get('c')
  const source = useMemo<Source>(() => {
    const filters = [
      { value: '', label: 'All' },
      ...(can('billing.view') ? [{ value: 'partners', label: 'Partners' }] : []),
      ...(can('purchases.view') ? [{ value: 'vendors', label: 'Vendors' }] : []),
      ...(can('warranty.view') || can('services.view') ? [{ value: 'customers', label: 'Customers' }] : []),
    ]
    return {
      key: ['conversations', 'staff'],
      list: (q) => get<{ items: Row[]; unread: number }>(`/conversations${qs(q)}`),
      open: (id) => get<Thread>(`/conversations/${id}`),
      send: (id, b) => post<Thread>(`/conversations/${id}/messages`, b),
      start: (b: StartBody) => post<Thread>('/conversations', b),
      contacts: (q) => get<Contact[]>(`/conversations/contacts${qs({ q })}`),
      upload: (f) => uploadFile(f, 'conversation.file'),
      filters: filters.length > 2 ? filters : undefined,
    }
  }, [can])
  const select = (id: string | null) => setParams((p) => { const n = new URLSearchParams(p); if (id) n.set('c', id); else n.delete('c'); return n }, { replace: !id })
  return (
    <div>
      <PageHeader kicker="Partners & customers" title="Messages" subtitle="Conversations with vendors, distributors, dealers and customers, each in one place with its files. Partners and customers can write only to those they work with." />
      <Inbox source={source} selected={selected} onSelect={select} />
    </div>
  )
}
