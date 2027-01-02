import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { MessageSquare, Trash2 } from 'lucide-react'
import { api, del, post, qs } from '@/lib/api'
import { ago } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/form'
import { Avatar, ErrorState, Skeleton } from '@/components/ui/misc'
import { useConfirm } from '@/components/ui/dialog'
import { errMsg } from '../shared'
import type { CommentList, Listed, PostComment } from './types'

const SHOWN = 100

/**
 * The comments on one announcement. `base` is the route that holds them: `/hrms/my/updates/<id>` for an employee (who
 * comments, and deletes their own) or `/hrms/announcements/<id>` for HR (who reads every comment and deletes any).
 */
export function Comments({ base, canPost, moderate }: { base: string; canPost: boolean; moderate?: boolean }) {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const [text, setText] = useState('')
  const key = ['hrms', 'comments', base]
  const list = useQuery({ queryKey: key, queryFn: () => api<Listed<CommentList>>(`${base}/comments${qs({ limit: SHOWN })}`) })
  const add = useMutation({
    mutationFn: () => post<PostComment>(`${base}/comments`, { text: text.trim() }),
    onSuccess: () => {
      setText('')
      qc.invalidateQueries({ queryKey: ['hrms'] })
    },
    onError: errMsg,
  })
  const remove = useMutation({
    mutationFn: (id: string) => del(`${base}/comments/${id}`),
    onSuccess: () => {
      toast.success('Comment deleted')
      qc.invalidateQueries({ queryKey: ['hrms'] })
    },
    onError: errMsg,
  })
  const data = list.data?.data
  const total = list.data?.meta.total || 0
  return (
    <section aria-label="Comments" className="space-y-3">
      <h3 className="flex items-center gap-2 text-sm font-extrabold">
        <MessageSquare className="h-4 w-4 text-accent" aria-hidden /> Comments{list.data ? ` (${total})` : ''}
      </h3>
      {list.error ? <ErrorState error={list.error} onRetry={list.refetch} /> : !data ? <Skeleton className="h-16" /> : (
        <>
          {!data.items.length && <p className="rounded-xl bg-s2 px-3 py-4 text-center text-[13px] text-dim">{moderate ? 'Nobody has commented on this announcement.' : 'No comments yet.'}</p>}
          {data.items.length > 0 && (
            <ul className="space-y-2.5">
              {data.items.map((c) => (
                <li key={c.id} className="flex gap-2.5">
                  <Avatar name={c.author.name} size="sm" />
                  <div className="min-w-0 flex-1 rounded-2xl bg-s2 px-3 py-2">
                    <div className="flex flex-wrap items-baseline gap-x-2">
                      <b className="text-[13px]">{c.author.name}</b>
                      {c.author.title && <span className="text-xs text-faint">{c.author.title}</span>}
                      <span className="ml-auto text-[11px] text-faint">{ago(c.createdAt)}</span>
                    </div>
                    <p className="mt-0.5 whitespace-pre-line break-words text-[13.5px]">{c.text}</p>
                  </div>
                  {(moderate || c.mine) && (
                    <button
                      type="button"
                      className="grid h-10 w-10 shrink-0 place-items-center self-center rounded-full text-faint hover:bg-hover hover:text-bad sm:h-8 sm:w-8"
                      aria-label={`Delete the comment by ${c.author.name}`}
                      disabled={remove.isPending}
                      onClick={async () => (await confirm({ title: 'Delete this comment?', body: moderate && !c.mine ? `${c.author.name} will no longer see it. It stays in the audit history.` : 'It is removed for everyone.', confirm: 'Delete', danger: true })).ok && remove.mutate(c.id)}
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {total > SHOWN && <p className="text-xs text-faint">Showing the first {SHOWN} of {total} comments.</p>}
          {!data.enabled && <p className="text-xs text-faint">Comments are switched off for this announcement{moderate ? '; the ones already written stay readable here.' : '.'}</p>}
        </>
      )}
      {canPost && data?.enabled && (
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault()
            if (text.trim()) add.mutate()
          }}
        >
          <Textarea rows={2} value={text} onChange={(e) => setText(e.target.value)} maxLength={1000} placeholder="Write a comment" aria-label="Write a comment" />
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-faint">{text.length}/1000</span>
            <Button type="submit" size="sm" loading={add.isPending} disabled={!text.trim()}>Post comment</Button>
          </div>
        </form>
      )}
    </section>
  )
}
