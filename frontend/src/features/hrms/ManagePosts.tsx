import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Megaphone, MessageSquare, Plus, Search } from 'lucide-react'
import { api, qs } from '@/lib/api'
import { cn, fmtDate } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input, Segmented, Select } from '@/components/ui/form'
import { Badge, Empty, ErrorState, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'
import type { Listed, ManagePostList, PostState } from './types'
import { PinnedBadge, PriorityBadge } from './ui'
import { POST_STATE, audienceText, plural, useDebounced, usePage, usePostMeta } from './util'

export type PostFilter = 'all' | PostState


/** HR's list of announcements: filter by state, category and words; open one for its page. */
export function ManagePosts({ state, onState, onOpen, onCreate }: { state: PostFilter; onState: (s: PostFilter) => void; onOpen: (id: string) => void; onCreate: () => void }) {
  const [category, setCategory] = useState('')
  const [search, setSearch] = useState('')
  const q = useDebounced(search.trim())
  const [page, setPage] = usePage(JSON.stringify([q, state, category]))
  const meta = usePostMeta().data
  const list = useQuery({
    queryKey: ['hrms', 'posts', 'manage', { state, category, q, page }],
    queryFn: () => api<Listed<ManagePostList>>(`/hrms/announcements${qs({ state: state === 'all' ? '' : state, category, q, page })}`),
    placeholderData: keepPreviousData,
  })
  const d = list.data?.data
  const pages = list.data?.meta
  const c = meta?.counts
  const count = (s: PostState) => (c ? ` (${c[s]})` : '')
  const total = c ? Object.values(c).reduce((a, b) => a + b, 0) : undefined
  const filtered = Boolean(category || q)
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Segmented
          label="Show"
          value={state}
          onChange={onState}
          options={[
            { value: 'published', label: `Live${count('published')}` },
            { value: 'scheduled', label: `Scheduled${count('scheduled')}` },
            { value: 'draft', label: `Drafts${count('draft')}` },
            { value: 'expired', label: `Expired${count('expired')}` },
            { value: 'archived', label: `Archived${count('archived')}` },
            { value: 'all', label: `All${total === undefined ? '' : ` (${total})`}` },
          ]}
        />
        <Select className="w-auto max-w-full" value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Category">
          <option value="">All categories</option>
          {(meta?.categories || []).map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}
        </Select>
        <div className="relative ml-auto w-full sm:w-64">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search titles and text" aria-label="Search announcements" className="pl-9" />
        </div>
      </div>
      {list.error && !d ? <ErrorState error={list.error} onRetry={list.refetch} /> : !d ? <SkeletonRows rows={4} /> : !d.items.length ? (
        total === 0 ? (
          <Empty title="No announcements yet" icon={<Megaphone className="h-6 w-6" />} action={<Button onClick={onCreate}><Plus className="h-4 w-4" /> New announcement</Button>}>
            Write the first one: pick who it is for, attach a picture or a PDF if you like, and publish it. Employees are told in the app.
          </Empty>
        ) : (
          <Empty title={filtered ? 'No announcements match' : `Nothing ${state === 'all' ? 'here' : `is ${POST_STATE[state].label.toLowerCase()}`}`} icon={<Search className="h-6 w-6" />}>
            {filtered ? 'Try another word or category, or clear the filters.' : 'Choose another group above, or write a new announcement.'}
          </Empty>
        )
      ) : (
        <>
          <Panel pad={false}>
            <ul className="divide-y divide-line" aria-label="Announcements">
              {d.items.map((p) => {
                const reach = p.stats.audience
                const out = p.state === 'published' || p.state === 'expired' || p.state === 'archived'
                return (
                  <li key={p.id}>
                    <button type="button" onClick={() => onOpen(p.id)} aria-label={`${p.title}: open, ${POST_STATE[p.state].label.toLowerCase()}${p.pinned ? ', pinned' : ''}`} className={cn('flex w-full flex-col gap-1.5 px-4 py-3.5 text-left hover:bg-hover md:px-5', p.state === 'archived' && 'opacity-70')}>
                      <span className="flex flex-wrap items-center gap-1.5">
                        <Badge tone={POST_STATE[p.state].tone}>{POST_STATE[p.state].label}</Badge>
                        {p.pinned && <PinnedBadge />}
                        <Badge>{p.categoryLabel}</Badge>
                        <PriorityBadge priority={p.priority} />
                        {p.ackRequired && <Badge tone="warn">Acknowledgement needed</Badge>}
                      </span>
                      <b className="break-words text-[14.5px]">{p.title}</b>
                      <span className="flex flex-wrap items-center gap-x-4 gap-y-0.5 text-xs text-dim">
                        <span>For {audienceText(p.audience)}</span>
                        {p.state === 'scheduled' && p.publishAt && <span>Goes out {fmtDate(p.publishAt)}</span>}
                        {p.publishedAt && <span>Published {fmtDate(p.publishedAt)}</span>}
                        {p.state === 'draft' && <span>Not published</span>}
                        {p.expiresOn && <span>Shown until {fmtDate(`${p.expiresOn}T12:00:00Z`)}</span>}
                      </span>
                      {out && (
                        <span className="flex flex-wrap items-center gap-x-4 gap-y-0.5 text-xs font-semibold text-dim">
                          <span>Opened by {p.stats.viewed} of {reach}</span>
                          {p.ackRequired && <span>Acknowledged by {p.stats.acknowledged} of {reach}</span>}
                          {p.commentsEnabled && <span className="inline-flex items-center gap-1"><MessageSquare className="h-3.5 w-3.5" aria-hidden /> {plural(p.stats.comments, 'comment')}</span>}
                        </span>
                      )}
                    </button>
                  </li>
                )
              })}
            </ul>
          </Panel>
          {pages && <Pagination page={pages.page} pages={pages.pages} total={pages.total} onPage={setPage} />}
        </>
      )}
    </div>
  )
}
