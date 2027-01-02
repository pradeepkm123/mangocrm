import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { patch, post } from '@/lib/api'
import type { FileRef } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Field, Input, Segmented, Select, Switch, Textarea } from '@/components/ui/form'
import { Dialog } from '@/components/ui/dialog'
import { useServerErrors } from '../hr/ui'
import { AudiencePicker } from './AudiencePicker'
import { FilePicker } from './FilePicker'
import type { AudienceInput, Category, ManagePost, Priority } from './types'
import { NEWS_FILES, EVERYONE, audienceInputOf, fromInput, nowInput, toldText, useReturnFocus } from './util'

type When = 'draft' | 'now' | 'later'

/**
 * Write or edit an announcement (HR and the Super Admin). A new one is saved as a draft, published now or scheduled;
 * a draft or scheduled one is published from its own page. Everything the plan lists is here: category, priority,
 * audience, files, pin, last day, comments on or off, acknowledgement.
 */
export function PostForm({ post: edit, categories, today, onClose, onSaved }: { post: ManagePost | null; categories: Category[]; today: string; onClose: () => void; onSaved: (p: ManagePost) => void }) {
  const qc = useQueryClient()
  useReturnFocus()
  const { errors, onError, clear } = useServerErrors()
  const [f, setF] = useState({
    title: edit?.title || '',
    body: edit?.body || '',
    category: edit?.category || categories[0]?.key || 'company_news',
    priority: (edit?.priority || 'normal') as Priority,
    pinned: edit?.pinned || false,
    expiresOn: edit?.expiresOn || '',
    commentsEnabled: edit?.commentsEnabled ?? true,
    ackRequired: edit?.ackRequired || false,
  })
  const [audience, setAudience] = useState<AudienceInput>(() => (edit ? audienceInputOf(edit.audience) : EVERYONE))
  const [files, setFiles] = useState<FileRef[]>(edit?.attachments || [])
  const [when, setWhen] = useState<When>('draft')
  const [at, setAt] = useState('')
  const [uploading, setUploading] = useState(false)
  const [local, setLocal] = useState<Record<string, string>>({})
  const dropLocal = (k: string) => setLocal((l) => { if (!l[k]) return l; const n = { ...l }; delete n[k]; return n })
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => {
    setF((x) => ({ ...x, [k]: v }))
    dropLocal(k)
  }

  const save = useMutation({
    mutationFn: () => {
      const body = {
        title: f.title.trim(),
        body: f.body.trim(),
        category: f.category,
        priority: f.priority,
        audience,
        fileIds: files.map((x) => x.id),
        pinned: f.pinned,
        expiresOn: f.expiresOn || null,
        commentsEnabled: f.commentsEnabled,
        ackRequired: f.ackRequired,
      }
      return edit
        ? patch<ManagePost>(`/hrms/announcements/${edit.id}`, body)
        : post<ManagePost>('/hrms/announcements', { ...body, publish: when, ...(when === 'later' ? { publishAt: fromInput(at) } : {}) })
    },
    onSuccess: (saved) => {
      const said = edit ? 'Saved your changes' : when === 'now' ? 'Published' : when === 'later' ? 'Scheduled' : 'Saved as a draft'
      toast.success(edit?.state === 'published' ? toldText(said, saved.told) : when === 'now' ? toldText(said, saved.told) : said)
      qc.invalidateQueries({ queryKey: ['hrms'] })
      onSaved(saved)
    },
    onError,
  })

  const submit = () => {
    const bad: Record<string, string> = {}
    if (f.title.trim().length < 3) bad.title = 'Give the announcement a title'
    if (f.body.trim().length < 5) bad.body = 'Write the announcement'
    if (!edit && when === 'later') {
      const t = fromInput(at)
      if (!t) bad.publishAt = 'Choose the time to publish'
      else if (new Date(t).getTime() <= Date.now()) bad.publishAt = 'Choose a time in the future, or publish it now'
    }
    clear()
    setLocal(bad)
    if (!Object.keys(bad).length) save.mutate()
  }
  const err = (k: string) => local[k] || errors[k]
  const label = edit ? 'Save changes' : when === 'now' ? 'Publish' : when === 'later' ? 'Schedule' : 'Save draft'

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      className="max-w-2xl"
      title={edit ? 'Edit announcement' : 'New announcement'}
      description={edit ? (edit.state === 'published' ? 'It is live: employees see your changes at once, marked as edited.' : undefined) : 'Write it once; choose who sees it and when.'}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button form="post-form" type="submit" loading={save.isPending} disabled={uploading}>{uploading ? 'Uploading files…' : label}</Button>
        </>
      }
    >
      <form id="post-form" className="space-y-4" noValidate onSubmit={(e) => { e.preventDefault(); submit() }}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Category" error={err('category')}>
            <Select value={f.category} onChange={(e) => set('category', e.target.value)}>
              {categories.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
            </Select>
          </Field>
          <Field label="Priority" error={err('priority')}>
            <Segmented
              label="Priority"
              value={f.priority}
              onChange={(v) => set('priority', v)}
              options={[{ value: 'normal', label: 'Normal' }, { value: 'important', label: 'Important' }, { value: 'urgent', label: 'Urgent' }]}
            />
          </Field>
        </div>
        <Field label="Title" error={err('title')}>
          <Input value={f.title} onChange={(e) => set('title', e.target.value)} maxLength={150} placeholder="e.g. Deepavali holidays and shop timings" autoFocus />
        </Field>
        <Field label="Description" error={err('body')} hint={`${f.body.length}/8000. A new line starts a new paragraph.`}>
          <Textarea rows={6} value={f.body} onChange={(e) => set('body', e.target.value)} maxLength={8000} />
        </Field>
        <Field label="Attachments" error={err('fileIds')}>
          <FilePicker label="Attach files to the announcement" purpose="news.post" value={files} onChange={setFiles} kinds={NEWS_FILES} max={10} onBusy={setUploading} />
        </Field>
        <AudiencePicker value={audience} onChange={setAudience} error={err('audience')} />
        <div className="space-y-3 rounded-2xl border border-line p-3.5">
          <Switch label="Pin to the top" hint="A pinned post stays above the newer ones in everyone's feed." checked={f.pinned} onChange={(v) => set('pinned', v)} />
          <Switch label="Let employees comment" hint="You can read and delete every comment." checked={f.commentsEnabled} onChange={(v) => set('commentsEnabled', v)} />
          <Switch label="Ask employees to acknowledge it" hint="For notices that must be read. You see who has, and can remind the rest." checked={f.ackRequired} onChange={(v) => set('ackRequired', v)} />
          <Field label="Last day to show it" error={err('expiresOn')} hint="Optional. After this day employees no longer see it; you still do.">
            <Input type="date" value={f.expiresOn} min={today} onChange={(e) => set('expiresOn', e.target.value)} className="sm:max-w-48" />
          </Field>
        </div>
        {!edit && (
          <Field label="When should it go out?" error={err('publish')}>
            <Segmented
              label="When it goes out"
              value={when}
              onChange={(v) => { setWhen(v); if (v === 'later' && !at) setAt(nowInput()) }}
              options={[{ value: 'draft', label: 'Save as a draft' }, { value: 'now', label: 'Publish now' }, { value: 'later', label: 'Schedule' }]}
            />
            {when === 'now' && <p className="mt-1.5 text-xs text-faint">Everyone in the audience is told in the app straight away.</p>}
            {when === 'draft' && <p className="mt-1.5 text-xs text-faint">Nobody sees a draft. Publish it from its page when it is ready.</p>}
            {when === 'later' && (
              <div className="mt-2">
                <Field label="Publish at (India time)" error={err('publishAt')}>
                  <Input type="datetime-local" value={at} min={nowInput()} onChange={(e) => { setAt(e.target.value); dropLocal('publishAt') }} className="sm:max-w-64" />
                </Field>
              </div>
            )}
          </Field>
        )}
      </form>
    </Dialog>
  )
}
