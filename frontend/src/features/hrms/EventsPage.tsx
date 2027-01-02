import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Plus } from 'lucide-react'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Segmented } from '@/components/ui/form'
import { PageHeader } from '@/components/ui/misc'
import { EventForm } from './EventForm'
import { asId } from './util'
import { EventSheet } from './EventSheet'
import { EventsFeed } from './EventsFeed'
import { ManageEvents, type EventFilter } from './ManageEvents'
import type { ManageEvent } from './types'

type View = 'manage' | 'mine'

/**
 * Company Events. Every employee sees the events they are invited to and answers Attending or Not attending; HR and the
 * Super Admin also set events up, send the invitations, mark who came and add photographs, on a second tab. A link from
 * a notification (?event=<id>) opens that event as the person reads it.
 */
export default function EventsPage() {
  const manage = useCan()('hrms.manage')
  const [params, setParams] = useSearchParams()
  const linked = asId(params.get('event'))
  const [view, setView] = useState<View>(manage && !linked ? 'manage' : 'mine')
  const [filter, setFilter] = useState<EventFilter>('upcoming')
  const [form, setForm] = useState<ManageEvent | 'new' | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const showManage = manage && view === 'manage' && !linked

  const setLinked = (id: string | null) => setParams(id ? { event: id } : {}, { replace: true })
  return (
    <div className="page-in">
      <PageHeader
        kicker="Human Resources"
        title="Company Events"
        subtitle={manage
          ? 'Set up lunches, training days and get-togethers. Invite everyone, some branches or chosen people, see who is coming and mark who came.'
          : 'The events you are invited to. Tell HR whether you are coming; you can change your answer until the event is over.'}
        actions={manage && <Button onClick={() => setForm('new')}><Plus className="h-4 w-4" /> New event</Button>}
      />
      <div className="space-y-4">
        {manage && (
          <Segmented
            tabs
            label="View"
            value={showManage ? 'manage' : 'mine'}
            onChange={(v) => { setView(v); if (v === 'manage' && linked) setLinked(null) }}
            options={[{ value: 'manage', label: 'Manage events' }, { value: 'mine', label: 'My invitations' }]}
          />
        )}
        {showManage ? (
          <ManageEvents state={filter} onState={setFilter} onOpen={setOpen} onCreate={() => setForm('new')} />
        ) : (
          <EventsFeed openId={linked} onOpen={setLinked} onClose={() => setLinked(null)} />
        )}
      </div>
      {open && <EventSheet id={open} onClose={() => setOpen(null)} onEdit={(e) => { setOpen(null); setForm(e) }} />}
      {form && (
        <EventForm
          event={form === 'new' ? null : form}
          onClose={() => setForm(null)}
          onSaved={(e) => {
            setForm(null)
            setFilter(e.state)
            setView('manage')
            setOpen(e.id)
          }}
        />
      )}
    </div>
  )
}
