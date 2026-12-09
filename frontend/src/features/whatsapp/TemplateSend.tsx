import { useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ChevronLeft, ChevronRight, ImageIcon, Plus, RefreshCw, Send } from 'lucide-react'
import { get, post, qs } from '@/lib/api'
import { uploadPhoto } from '@/lib/files'
import type { FileRef } from '@/lib/types'
import { cn } from '@/lib/utils'
import { Button, buttonClass } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Field, Input } from '@/components/ui/form'
import { Badge, Empty, ErrorState, SkeletonRows } from '@/components/ui/misc'
import { errMsg } from '../shared'
import { contactName, fillTemplate, firstNameOf, useLimits, useWaStatus, type Template, type TemplateList, type Thread } from './api'

const PHOTO_MAX = 5 * 1024 * 1024
const fmtN = (n: number) => n.toLocaleString('en-IN')

/** A message as the customer sees it: photo or heading, text with blanks filled, footer and buttons. */
export function TemplatePreview({
  tpl, head = [], body = [], label = 'Preview', photoUrl,
}: {
  tpl: Pick<Template, 'header' | 'body' | 'footer' | 'buttons'>
  head?: string[]
  body?: string[]
  label?: string
  /** The header photo (photo templates); without one a placeholder shows where it goes. */
  photoUrl?: string | null
}) {
  const format = tpl.header?.format
  return (
    <div className="rounded-2xl bg-s2 p-3">
      <div className="mb-1 text-[11px] font-bold uppercase tracking-wider text-faint">{label}</div>
      <div className="max-w-sm rounded-2xl rounded-bl-md border border-line bg-surface px-3 py-2 text-[13.5px] shadow-panel">
        {format === 'IMAGE' &&
          (photoUrl ? (
            <img src={photoUrl} alt="Photo at the top of the message" className="-mx-1 mb-2 aspect-[1.91/1] w-[calc(100%+0.5rem)] max-w-none rounded-xl object-cover" />
          ) : (
            <div className="-mx-1 mb-2 grid aspect-[1.91/1] place-items-center rounded-xl bg-s2 text-xs text-faint">
              <span className="flex items-center gap-1.5"><ImageIcon className="h-4 w-4" /> Photo</span>
            </div>
          ))}
        {tpl.header?.text && <b className="mb-1 block">{fillTemplate(tpl.header.text, head)}</b>}
        {format && !['TEXT', 'IMAGE'].includes(format) && <p className="mb-1 text-xs text-faint">[{format.toLowerCase()} header]</p>}
        <p className="whitespace-pre-wrap break-words">{fillTemplate(tpl.body, body)}</p>
        {tpl.footer && <p className="mt-1 text-[11.5px] text-faint">{tpl.footer}</p>}
        {!!tpl.buttons?.length && (
          <div className="mt-2 space-y-1 border-t border-line pt-2">
            {tpl.buttons.map((b, i) => (
              <div key={i} className="text-center text-xs font-bold text-info">
                {b.text}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

/** Pick a JPG or PNG of up to 5 MB for the top of a message; shows the current one. */
export function PhotoField({ value, onChange, label = 'Photo at the top', hint }: { value: FileRef | null; onChange: (f: FileRef) => void; label?: string; hint?: string }) {
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const pick = async (f?: File) => {
    if (!f) return
    if (!/^image\/(jpeg|png)$/.test(f.type)) return toast.error('Choose a JPG or PNG photo')
    if (f.size > PHOTO_MAX * 4) return toast.error('The photo is too big. Choose one under 20 MB; it is made smaller before upload.')
    setBusy(true)
    try {
      const up = await uploadPhoto(f, 'whatsapp.media')
      if (up.size > PHOTO_MAX) toast.error('The photo is still over 5 MB. Choose a smaller one.')
      else onChange(up)
    } catch (e) {
      errMsg(e)
    } finally {
      setBusy(false)
      if (input.current) input.current.value = ''
    }
  }
  return (
    <Field label={label} hint={hint ?? 'JPG or PNG, up to 5 MB. WhatsApp shows it above the text.'}>
      <div className="flex items-center gap-3">
        {value ? (
          <img src={value.url} alt={value.name} className="h-14 w-24 shrink-0 rounded-lg border border-line object-cover" />
        ) : (
          <div className="grid h-14 w-24 shrink-0 place-items-center rounded-lg border border-dashed border-line text-faint">
            <ImageIcon className="h-5 w-5" />
          </div>
        )}
        <Button size="sm" variant="secondary" loading={busy} onClick={() => input.current?.click()}>
          {value ? 'Change photo' : 'Choose photo'}
        </Button>
        <input ref={input} type="file" hidden accept="image/jpeg,image/png" onChange={(e) => pick(e.target.files?.[0])} aria-label={label} />
      </div>
    </Field>
  )
}

const CATEGORY_TONE = { MARKETING: 'accent', UTILITY: 'info', AUTHENTICATION: 'neutral' } as const

/**
 * "Send a template": the approved templates of this number's account with this month's CRM limit
 * for template messages; pick one, fill its blanks (and photo) with a live preview, and send.
 */
export function TemplateSend({ thread, onClose, onSent }: { thread: Thread; onClose: () => void; onSent: () => void }) {
  const qc = useQueryClient()
  const status = useWaStatus()
  const limits = useLimits()
  const list = useQuery({
    queryKey: ['whatsapp', 'templates', { numberId: thread.numberId, status: 'approved' }],
    queryFn: () => get<TemplateList>(`/whatsapp/templates${qs({ numberId: thread.numberId, status: 'approved' })}`),
  })
  const [tid, setTid] = useState('')
  const [head, setHead] = useState<string[]>([])
  const [body, setBody] = useState<string[]>([])
  const [photo, setPhoto] = useState<FileRef | null>(null)
  const tpl: Template | undefined = list.data?.items.find((t) => t.id === tid)
  const choose = (t: Template) => {
    setTid(t.id)
    setHead(Array.from({ length: t.headerParamCount || 0 }, () => ''))
    // {{1}} is usually the name: start it with the contact's first name (without Mr./Mrs.).
    setBody(Array.from({ length: t.paramCount || 0 }, (_, i) => (i === 0 ? firstNameOf(contactName(thread)) : '')))
    setPhoto(t.headerFile || null)
  }
  const isPhoto = tpl?.header?.format === 'IMAGE'
  const unsupported = !!tpl?.header?.format && !['TEXT', 'IMAGE'].includes(tpl.header.format)
  const left = limits.data?.template.left
  const ready = tpl && !unsupported && (!isPhoto || photo) && head.every((v) => v.trim()) && body.every((v) => v.trim()) && left !== 0
  const send = useMutation({
    mutationFn: () =>
      post(`/whatsapp/threads/${thread.id}/messages`, {
        template: { templateId: tid, params: body, headerParams: head, ...(isPhoto && photo && photo.id !== tpl?.headerFile?.id ? { headerFileId: photo.id } : {}) },
      }),
    onSuccess: () => {
      toast.success('Template sent')
      qc.invalidateQueries({ queryKey: ['whatsapp', 'limits'] })
      onClose()
    },
    onError: errMsg,
    onSettled: onSent,
  })
  const sync = useMutation({
    mutationFn: () => post<{ synced: number; errors: { wabaId?: string; error: string }[] }>('/whatsapp/templates/sync', {}),
    onSuccess: (r) => {
      if (r.errors.length) toast.error(`Meta answered with an error: ${r.errors.map((e) => e.error).join('; ')}`)
      else toast.success(`${r.synced} template(s) checked with Meta`)
      qc.invalidateQueries({ queryKey: ['whatsapp', 'templates'] })
    },
    onError: errMsg,
  })
  const canTemplates = !!status.data?.can.templates
  const actions = canTemplates && (
    <div className="flex flex-wrap gap-2">
      <Button size="sm" variant="secondary" loading={sync.isPending} disabled={!status.data?.configured} title={status.data?.configured ? undefined : 'Connect WhatsApp first'} onClick={() => sync.mutate()}>
        <RefreshCw className="h-3.5 w-3.5" /> Check Meta for new approvals
      </Button>
      <Link to="/whatsapp/templates" className={buttonClass({ size: 'sm', variant: 'soft' })} onClick={onClose}>
        <Plus className="h-3.5 w-3.5" /> New template
      </Link>
    </div>
  )

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={tpl ? tpl.name : 'Send a template'}
      description={tpl ? 'Fill in the blanks. The preview shows what the customer gets.' : 'Approved templates can be sent at any time, also outside the 24-hour window.'}
      className="max-w-xl"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          {tpl && (
            <Button disabled={!ready} loading={send.isPending} onClick={() => send.mutate()}>
              <Send className="h-4 w-4" /> Send template
            </Button>
          )}
        </>
      }
    >
      {!tpl ? (
        <div className="space-y-3">
          <p className={cn('rounded-xl px-3 py-2 text-[13px]', left === 0 ? 'bg-bad-d text-bad' : 'bg-s2 text-dim')} data-testid="template-left">
            {limits.data ? (
              <>
                <b className={left === 0 ? undefined : 'text-fg'}>{fmtN(limits.data.template.left)}</b> template message{limits.data.template.left === 1 ? '' : 's'} left in this month’s CRM limit
                <span className="text-faint"> (of {fmtN(limits.data.template.limit)})</span>
              </>
            ) : (
              'Checking this month’s limit…'
            )}
          </p>
          {actions}
          {list.isLoading ? (
            <SkeletonRows rows={3} />
          ) : list.error ? (
            <ErrorState error={list.error} onRetry={() => list.refetch()} />
          ) : !list.data?.items.length ? (
            <Empty title="No approved templates">
              {canTemplates ? 'Make one with New template, send it to Meta and check back once it is approved.' : 'Ask someone who manages templates to add one and get it approved by Meta.'}
            </Empty>
          ) : (
            <ul className="space-y-2" aria-label="Approved templates">
              {list.data.items.map((t) => (
                <li key={t.id}>
                  <button type="button" onClick={() => choose(t)} className="flex w-full items-start gap-3 rounded-2xl border border-line px-3.5 py-3 text-left hover:border-accent hover:bg-hover">
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-1.5">
                        <b className="truncate font-mono text-[13px]">{t.name}</b>
                        <Badge tone={CATEGORY_TONE[t.category]}>{t.category.toLowerCase()}</Badge>
                        <span className="text-xs text-faint">{t.language}</span>
                        {t.header?.format === 'IMAGE' && (
                          <span className="inline-flex items-center gap-1 text-xs text-faint">
                            <ImageIcon className="h-3.5 w-3.5" /> photo
                          </span>
                        )}
                      </span>
                      <span className="mt-1 line-clamp-2 block text-[13px] text-dim">{fillTemplate(t.body, t.examples)}</span>
                    </span>
                    <ChevronRight className="mt-0.5 h-4 w-4 shrink-0 text-faint" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          <Button size="sm" variant="ghost" className="-ml-2" onClick={() => setTid('')}>
            <ChevronLeft className="h-4 w-4" /> All templates
          </Button>
          {unsupported && <p className="rounded-xl bg-warn-d px-3 py-2 text-xs text-warn">This template has a video, document or location header. Sending those from the CRM is not supported yet.</p>}
          {!unsupported && (
            <>
              {isPhoto && <PhotoField value={photo} onChange={setPhoto} hint={tpl.headerFile ? 'The template’s own photo is used unless you change it.' : 'This template’s photo is not stored in the CRM. Choose the photo to send.'} />}
              {head.map((v, i) => (
                <Field key={`h${i}`} label={`Heading blank {{${i + 1}}}`} hint={tpl.header?.example ? `Example: ${tpl.header.example}` : undefined}>
                  <Input value={v} maxLength={60} onChange={(e) => setHead((a) => a.map((x, j) => (j === i ? e.target.value : x)))} />
                </Field>
              ))}
              {body.map((v, i) => (
                <Field key={`b${i}`} label={`Blank {{${i + 1}}}`} hint={tpl.examples?.[i] ? `Example: ${tpl.examples[i]}` : undefined}>
                  <Input value={v} maxLength={1000} onChange={(e) => setBody((a) => a.map((x, j) => (j === i ? e.target.value : x)))} />
                </Field>
              ))}
              <TemplatePreview tpl={tpl} head={head} body={body} photoUrl={photo?.url} />
              {left === 0 && <p className="rounded-xl bg-bad-d px-3 py-2 text-xs text-bad">This month’s CRM limit for template messages is used up. An administrator can raise it on the Bulk WhatsApp page.</p>}
            </>
          )}
        </div>
      )}
    </Dialog>
  )
}
