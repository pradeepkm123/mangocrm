import { useEffect, useState } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { CheckCircle2, MessageSquare, Newspaper, Paperclip, Search } from 'lucide-react'
import { api, get, post, qs } from '@/lib/api'
import { cn, fmtDateTime, ymd } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input, Segmented, Select } from '@/components/ui/form'
import { Badge, Empty, ErrorState, Pagination, Skeleton, SkeletonRows } from '@/components/ui/misc'
import { Dialog } from '@/components/ui/dialog'
import { errMsg } from '../shared'
import { Comments } from './Comments'
import type { FeedList, FeedPost, Listed } from './types'
import { Attachments, PinnedBadge, PriorityBadge } from './ui'
import { isPicture, lastDayText, safeUrl, useDebounced, usePage, useReturnFocus } from './util'

type Only = 'all' | 'unread' | 'ack'

/**
 * Company Updates as an employee sees them: the posts addressed to the person, pinned first, then newest.
 * Opening a post is what counts as having read it; a post that asks for acknowledgement is acknowledged inside it.
 */
export function UpdatesFeed({ openId, onOpen, onClose }: { openId: string | null; onOpen: (id: string) => void; onClose: () => void }) {
  const [category, setCategory] = useState('')
  const [only, setOnly] = useState<Only>('all')
  const [search, setSearch] = useState('')
  const q = useDebounced(search.trim())
  const [page, setPage] = usePage(JSON.stringify([category, only, q]))
  const list = useQuery({
    queryKey: ['hrms', 'posts', 'feed', { category, only, q, page }],
    queryFn: () => api<Listed<FeedList>>(`/hrms/my/updates${qs({ category, only: only === 'all' ? '' : only, q, page })}`),
    placeholderData: keepPreviousData,
  })
  const d = list.data?.data
  const meta = list.data?.meta
  const filtered = Boolean(category || only !== 'all' || q)
  const opened = openId ? d?.items.find((p) => p.id === openId) : undefined
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Segmented
          label="Show"
          value={only}
          onChange={setOnly}
          options={[
            { value: 'all', label: 'All' },
            { value: 'unread', label: `Unread${d ? ` (${d.counts.unread})` : ''}` },
            { value: 'ack', label: `To acknowledge${d ? ` (${d.counts.needsAck})` : ''}` },
          ]}
        />
        <Select className="w-auto max-w-full" value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Category">
          <option value="">All categories</option>
          {(d?.categories || []).map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
        </Select>
        <div className="relative ml-auto w-full sm:w-64">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search the updates" aria-label="Search updates" className="pl-9" />
        </div>
      </div>
      {list.error && !d ? <ErrorState error={list.error} onRetry={list.refetch} /> : !d ? <SkeletonRows rows={4} /> : !d.items.length ? (
        filtered ? (
          <Empty title="No updates match" icon={<Search className="h-6 w-6" />}>
            {only === 'ack' ? 'Nothing is waiting for your acknowledgement.' : only === 'unread' ? 'You have opened every update.' : 'Try another word or category, or clear the filters.'}
          </Empty>
        ) : (
          <Empty title="No company updates yet" icon={<Newspaper className="h-6 w-6" />}>When HR posts news or an announcement for you, it shows up here and you get a notification.</Empty>
        )
      ) : (
        <>
          <ul className="space-y-3" aria-label="Company updates">
            {d.items.map((p) => <PostCard key={p.id} post={p} onOpen={() => onOpen(p.id)} />)}
          </ul>
          {meta && <Pagination page={meta.page} pages={meta.pages} total={meta.total} onPage={setPage} />}
        </>
      )}
      {openId && <PostReader id={openId} first={opened} onClose={onClose} />}
    </div>
  )
}

function PostCard({ post: p, onOpen }: { post: FeedPost; onOpen: () => void }) {
  const picture = p.attachments.find(isPicture)
  return (
    <li>
      <article className={cn('overflow-hidden rounded-panel border bg-surface shadow-panel', p.viewed ? 'border-card-line' : 'border-accent/40')}>
        <button type="button" onClick={onOpen} className="block w-full p-4 text-left hover:bg-hover md:p-5" aria-label={`${p.title}: read it${p.pinned ? ', pinned' : ''}${!p.viewed ? ', new' : ''}${p.ackRequired && !p.acknowledged ? ', please acknowledge' : p.ackRequired ? ', acknowledged' : ''}`}>
          <span className="flex flex-wrap items-center gap-1.5">
            {p.pinned && <PinnedBadge />}
            <Badge>{p.categoryLabel}</Badge>
            <PriorityBadge priority={p.priority} />
            {!p.viewed && <Badge tone="accent">New</Badge>}
            {p.ackRequired && !p.acknowledged && <Badge tone="warn">Please acknowledge</Badge>}
            {p.ackRequired && p.acknowledged && <Badge tone="ok"><CheckCircle2 className="h-3 w-3" aria-hidden /> Acknowledged</Badge>}
          </span>
          <b className="mt-2 block break-words text-[16px] leading-snug">{p.title}</b>
          <span className="mt-0.5 block text-xs text-dim">
            {[p.author ? `${p.author.name}${p.author.title ? `, ${p.author.title}` : ''}` : null, fmtDateTime(p.publishedAt), p.edited ? 'edited' : null].filter(Boolean).join(' · ')}
          </span>
          {picture && <img src={safeUrl(picture.url)} alt="" loading="lazy" className="mt-3 h-40 w-full rounded-xl border border-line object-cover sm:h-52" />}
          <span className="mt-2.5 block line-clamp-3 whitespace-pre-line break-words text-[13.5px] text-dim">{p.snippet}</span>
          <span className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-faint">
            {p.attachments.length > 0 && <span className="inline-flex items-center gap-1"><Paperclip className="h-3.5 w-3.5" aria-hidden /> {p.attachments.length} attachment{p.attachments.length === 1 ? '' : 's'}</span>}
            {p.commentsEnabled && <span className="inline-flex items-center gap-1"><MessageSquare className="h-3.5 w-3.5" aria-hidden /> {p.commentCount} comment{p.commentCount === 1 ? '' : 's'}</span>}
          </span>
        </button>
      </article>
    </li>
  )
}

/** One update in full: the text, its pictures, videos and papers, the acknowledgement it asks for, and the comments. */
function PostReader({ id, first, onClose }: { id: string; first?: FeedPost; onClose: () => void }) {
  useReturnFocus()
  const qc = useQueryClient()
  const detail = useQuery({ queryKey: ['hrms', 'post', 'read', id], queryFn: () => get<FeedPost>(`/hrms/my/updates/${id}`), retry: false })
  // Opening it is what records the view: the list's unread counts follow once.
  const opened = detail.isSuccess
  useEffect(() => {
    if (opened && first && !first.viewed) {
      qc.invalidateQueries({ queryKey: ['hrms', 'posts', 'feed'] })
      qc.invalidateQueries({ queryKey: ['hrms', 'badge', 'updates'] })
    }
  }, [opened, first, qc])
  const ack = useMutation({
    mutationFn: () => post<FeedPost>(`/hrms/my/updates/${id}/acknowledge`),
    onSuccess: () => {
      toast.success('Thank you: HR can see that you have read it')
      qc.invalidateQueries({ queryKey: ['hrms'] })
    },
    onError: errMsg,
  })
  const p = detail.data
  const gone = detail.error && (detail.error as { status?: number }).status === 404
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      className="max-w-2xl"
      title={<span className="[overflow-wrap:anywhere]">{p?.title || first?.title || 'Company update'}</span>}
      description={p ? [p.author ? `${p.author.name}${p.author.title ? `, ${p.author.title}` : ''}` : null, fmtDateTime(p.publishedAt)].filter(Boolean).join(' · ') : undefined}
      footer={<Button variant="secondary" onClick={onClose}>Close</Button>}
    >
      {gone ? (
        <Empty title="This update is no longer available" icon={<Newspaper className="h-6 w-6" />}>HR may have taken it down, or its last day has passed.</Empty>
      ) : detail.error ? (
        <ErrorState error={detail.error} onRetry={detail.refetch} />
      ) : !p ? (
        <div className="space-y-2"><Skeleton className="h-5 w-2/3" /><Skeleton className="h-24" /></div>
      ) : (
        <div className="space-y-5 text-[13.5px]">
          <div className="flex flex-wrap items-center gap-1.5">
            {p.pinned && <PinnedBadge />}
            <Badge>{p.categoryLabel}</Badge>
            <PriorityBadge priority={p.priority} />
            {p.edited && <Badge>Edited</Badge>}
            {p.expiresOn && <span className="text-xs text-faint">{lastDayText(p.expiresOn, ymd())}</span>}
          </div>
          <p className="whitespace-pre-line break-words leading-relaxed">{p.body}</p>
          <Attachments files={p.attachments} />
          {p.ackRequired && (
            <div className={cn('rounded-2xl p-3.5', p.acknowledged ? 'bg-ok-d' : 'bg-tint')}>
              {p.acknowledged ? (
                <p className="flex items-center gap-2 font-bold text-ok"><CheckCircle2 className="h-4 w-4" aria-hidden /> You acknowledged this on {fmtDateTime(p.acknowledgedAt)}.</p>
              ) : (
                <div className="flex flex-wrap items-center gap-3">
                  <p className="min-w-0 flex-1 text-dim">HR asks every employee to acknowledge this once they have read it. HR can see who has.</p>
                  <Button onClick={() => ack.mutate()} loading={ack.isPending}>I have read and understood</Button>
                </div>
              )}
            </div>
          )}
          {p.commentsEnabled ? <Comments base={`/hrms/my/updates/${id}`} canPost /> : <p className="text-xs text-faint">Comments are switched off for this announcement.</p>}
        </div>
      )}
    </Dialog>
  )
}
