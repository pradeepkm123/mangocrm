import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Plus } from 'lucide-react'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Segmented } from '@/components/ui/form'
import { PageHeader } from '@/components/ui/misc'
import { ManagePosts, type PostFilter } from './ManagePosts'
import { asId, usePostMeta } from './util'
import { PostForm } from './PostForm'
import { PostSheet } from './PostSheet'
import { UpdatesFeed } from './UpdatesFeed'
import type { ManagePost } from './types'

type View = 'manage' | 'feed'

/**
 * Company Updates. Every employee reads the feed (and acknowledges and comments); HR and the Super Admin also get the
 * tools to write, schedule, pin and archive announcements and to see who has read them, on a second tab. A link from a
 * notification (?post=<id>) opens that update as the person reads it.
 */
export default function UpdatesPage() {
  const manage = useCan()('hrms.manage')
  const [params, setParams] = useSearchParams()
  const linked = asId(params.get('post'))
  const [view, setView] = useState<View>(manage && !linked ? 'manage' : 'feed')
  const [filter, setFilter] = useState<PostFilter>('published')
  const [form, setForm] = useState<ManagePost | 'new' | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  // The counts and categories are HR's (the API refuses them to everyone else): an employee's page never asks.
  const meta = usePostMeta(manage).data
  const showManage = manage && view === 'manage' && !linked

  const setLinked = (id: string | null) => setParams(id ? { post: id } : {}, { replace: true })
  return (
    <div className="page-in">
      <PageHeader
        kicker="Human Resources"
        title={manage ? 'Company News & Announcements' : 'Company Updates'}
        subtitle={manage
          ? 'Write news and notices for the whole company, a branch or chosen people. See who has read them and who still has to acknowledge.'
          : 'News and announcements from HR and the management. Open one to read it, acknowledge it when asked, and comment.'}
        actions={manage && <Button onClick={() => setForm('new')} disabled={!meta}><Plus className="h-4 w-4" /> New announcement</Button>}
      />
      <div className="space-y-4">
        {manage && (
          <Segmented
            tabs
            label="View"
            value={showManage ? 'manage' : 'feed'}
            onChange={(v) => { setView(v); if (v === 'manage' && linked) setLinked(null) }}
            options={[{ value: 'manage', label: 'Manage announcements' }, { value: 'feed', label: 'The feed employees see' }]}
          />
        )}
        {showManage ? (
          <ManagePosts state={filter} onState={setFilter} onOpen={setOpen} onCreate={() => setForm('new')} />
        ) : (
          <UpdatesFeed openId={linked} onOpen={setLinked} onClose={() => setLinked(null)} />
        )}
      </div>
      {open && meta && (
        <PostSheet
          id={open}
          today={meta.today}
          onClose={() => setOpen(null)}
          onEdit={(p) => { setOpen(null); setForm(p) }}
        />
      )}
      {form && meta && (
        <PostForm
          post={form === 'new' ? null : form}
          categories={meta.categories}
          today={meta.today}
          onClose={() => setForm(null)}
          onSaved={(p) => {
            setForm(null)
            setFilter(p.state)
            setView('manage')
            setOpen(p.id)
          }}
        />
      )}
    </div>
  )
}
