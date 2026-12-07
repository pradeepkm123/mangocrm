import { useState } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Pencil, Plus, RefreshCw, Send, Trash2 } from 'lucide-react'
import { get, post, put, del, qs } from '@/lib/api'
import { fmtDateTime } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Field, Input, Select, Textarea } from '@/components/ui/form'
import { Badge, Empty, ErrorState, PageHeader, Panel, SkeletonRows, StatTabs } from '@/components/ui/misc'
import { Dialog, useConfirm } from '@/components/ui/dialog'
import { errMsg } from '../shared'
import { TPL_LABEL, TPL_TONE, numberName, useWaStatus, type Template, type TemplateList, type TplButton, type WaNumber } from './api'
import { TemplatePreview } from './Conversation'

const FILTERS = [
  { key: 'all', label: 'All' },
  { key: 'approved', label: 'Approved', statuses: ['APPROVED'] },
  { key: 'pending', label: 'In review', statuses: ['PENDING', 'IN_APPEAL'] },
  { key: 'rejected', label: 'Rejected', statuses: ['REJECTED', 'PAUSED', 'DISABLED'] },
  { key: 'draft', label: 'Drafts', statuses: ['DRAFT'] },
] as const

export default function TemplatesPage() {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const status = useWaStatus()
  const [filter, setFilter] = useState<string>('all')
  const [numberId, setNumberId] = useState('')
  const [edit, setEdit] = useState<Template | 'new' | null>(null)
  const [submitFor, setSubmitFor] = useState<Template | null>(null)
  const params = { status: filter, numberId }
  const list = useQuery({ queryKey: ['whatsapp', 'templates', params], queryFn: () => get<TemplateList>(`/whatsapp/templates${qs(params)}`), placeholderData: keepPreviousData })
  const can = status.data?.can
  const numbers = (status.data?.numbers || []).filter((n) => !n.sample)
  const done = () => qc.invalidateQueries({ queryKey: ['whatsapp', 'templates'] })

  const sync = useMutation({
    mutationFn: () => post<{ synced: number; errors: { wabaId?: string; error: string }[] }>('/whatsapp/templates/sync', {}),
    onSuccess: (r) => {
      if (r.errors.length) toast.error(`Meta answered with an error: ${r.errors.map((e) => e.error).join('; ')}`)
      else toast.success(`${r.synced} template(s) refreshed from Meta`)
      done()
    },
    onError: errMsg,
  })
  const remove = useMutation({
    mutationFn: (id: string) => del(`/whatsapp/templates/${id}`),
    onSuccess: () => {
      toast.success('Template deleted')
      done()
    },
    onError: errMsg,
  })
  const counts = list.data?.counts || {}
  const countOf = (statuses?: readonly string[]) => (statuses ? statuses.reduce((a, s) => a + (counts[s as keyof typeof counts] || 0), 0) : Object.values(counts).reduce((a, n) => a + (n || 0), 0))

  return (
    <div className="page-in">
      <PageHeader
        kicker="WhatsApp"
        title="Message Templates"
        subtitle="Meta reviews every template before it can be sent. Approved templates can start chats and run bulk campaigns."
        actions={
          can?.templates && (
            <>
              <Button variant="secondary" size="sm" loading={sync.isPending} disabled={!status.data?.configured} onClick={() => sync.mutate()} title={status.data?.configured ? undefined : 'Connect WhatsApp first'}>
                <RefreshCw className="h-4 w-4" /> Refresh from Meta
              </Button>
              <Button size="sm" onClick={() => setEdit('new')}>
                <Plus className="h-4 w-4" /> New template
              </Button>
            </>
          )
        }
      />
      {status.data && !status.data.configured && (
        <p className="mb-3 rounded-panel border border-warn/30 bg-warn-d px-4 py-3 text-[13px] text-warn">WhatsApp is not connected. You can write drafts now and submit them to Meta once the connection is set up.</p>
      )}
      <StatTabs active={filter} onSelect={setFilter} items={FILTERS.map((f) => ({ key: f.key, label: f.label, value: countOf('statuses' in f ? f.statuses : undefined) }))} />
      {numbers.length > 1 && (
        <Field label="WhatsApp number" className="mb-3 max-w-xs">
          <Select value={numberId} onChange={(e) => setNumberId(e.target.value)}>
            <option value="">All accounts</option>
            {numbers.map((n) => (
              <option key={n.id} value={n.id}>
                {numberName(n)}
              </option>
            ))}
          </Select>
        </Field>
      )}
      {list.isLoading ? (
        <SkeletonRows rows={5} />
      ) : list.error ? (
        <ErrorState error={list.error} onRetry={() => list.refetch()} />
      ) : !list.data?.items.length ? (
        <Panel>
          <Empty title="No templates here" action={can?.templates && <Button onClick={() => setEdit('new')}>New template</Button>}>
            {status.data?.configured ? 'Create one, or refresh to load the templates already in your Meta account.' : 'Write a draft now; submit it after connecting WhatsApp.'}
          </Empty>
        </Panel>
      ) : (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {list.data.items.map((t) => (
            <Panel key={t.id} className="flex flex-col">
              <div className="mb-2 flex flex-wrap items-center gap-1.5">
                <b className="min-w-0 flex-1 truncate font-mono text-[13px]">{t.name}</b>
                <Badge tone={TPL_TONE[t.status]}>{TPL_LABEL[t.status] || t.status}</Badge>
              </div>
              <p className="mb-2 text-xs text-dim">
                {t.language} · {t.category.toLowerCase()}
                {t.sample && ' · starter draft'}
                {t.submittedAt && ` · submitted ${fmtDateTime(t.submittedAt)}`}
              </p>
              {t.reason && <p className="mb-2 rounded-lg bg-bad-d px-2 py-1 text-xs text-bad">Meta: {t.reason}</p>}
              <div className="flex-1">
                <TemplatePreview tpl={t} body={t.examples} head={t.header?.example ? [t.header.example] : []} />
              </div>
              {can?.templates && (
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {t.status === 'DRAFT' && (
                    <>
                      <Button size="sm" variant="secondary" onClick={() => setEdit(t)}>
                        <Pencil className="h-3.5 w-3.5" /> Edit
                      </Button>
                      <Button size="sm" variant="soft" disabled={!status.data?.configured || !numbers.length} onClick={() => setSubmitFor(t)}>
                        <Send className="h-3.5 w-3.5" /> Submit to Meta
                      </Button>
                    </>
                  )}
                  <span className="flex-1" />
                  <Button
                    size="icon"
                    variant="ghost"
                    className="text-bad"
                    aria-label={`Delete ${t.name}`}
                    onClick={async () =>
                      (await confirm({ title: `Delete ${t.name}?`, body: t.status === 'DRAFT' ? 'The draft is removed.' : 'It is deleted from your Meta account too, and the name cannot be reused for 30 days.', confirm: 'Delete', danger: true })).ok && remove.mutate(t.id)
                    }
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              )}
            </Panel>
          ))}
        </div>
      )}
      {edit && <TemplateEditor t={edit === 'new' ? null : edit} numbers={numbers} connected={!!status.data?.configured} onClose={() => setEdit(null)} onSaved={done} />}
      {submitFor && <SubmitDraft t={submitFor} numbers={numbers} onClose={() => setSubmitFor(null)} onSaved={done} />}
    </div>
  )
}

type Form = { name: string; language: string; category: Template['category']; headerText: string; headerExample: string; body: string; examples: string[]; footer: string; buttons: TplButton[]; numberId: string }

const blanks = (s: string) => new Set((s.match(/\{\{(\d+)\}\}/g) || []).map((m) => m)).size

function TemplateEditor({ t, numbers, connected, onClose, onSaved }: { t: Template | null; numbers: WaNumber[]; connected: boolean; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<Form>({
    name: t?.name || '',
    language: t?.language || 'en',
    category: t?.category || 'UTILITY',
    headerText: t?.header?.text || '',
    headerExample: t?.header?.example || '',
    body: t?.body || '',
    examples: t?.examples || [],
    footer: t?.footer || '',
    buttons: t?.buttons || [],
    numberId: numbers[0]?.id || '',
  })
  const n = blanks(f.body)
  const examples = Array.from({ length: n }, (_, i) => f.examples[i] || '')
  const payload = (submit: boolean) => ({
    name: f.name,
    language: f.language,
    category: f.category,
    headerText: f.headerText || undefined,
    headerExample: f.headerText && blanks(f.headerText) ? f.headerExample : undefined,
    body: f.body,
    examples,
    footer: f.footer || undefined,
    buttons: f.buttons,
    ...(t ? {} : { submit, numberId: submit ? f.numberId : undefined }),
  })
  const save = useMutation({
    mutationFn: (submit: boolean) => (t ? put(`/whatsapp/templates/${t.id}`, payload(false)) : post<Template>('/whatsapp/templates', payload(submit))),
    onSuccess: (_r, submit) => {
      toast.success(submit ? 'Submitted to Meta for review' : 'Draft saved')
      onSaved()
      onClose()
    },
    onError: errMsg,
  })
  const addBlank = () => setF({ ...f, body: `${f.body}{{${n + 1}}}` })
  const setBtn = (i: number, b: Partial<TplButton>) => setF({ ...f, buttons: f.buttons.map((x, j) => (j === i ? ({ ...x, ...b } as TplButton) : x)) })
  const valid = /^[a-z0-9_]+$/.test(f.name) && f.body.trim() && examples.every((e) => e.trim())

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={t ? `Edit draft ${t.name}` : 'New template'}
      className="max-w-3xl"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button variant={t ? 'primary' : 'secondary'} disabled={!valid} loading={save.isPending && save.variables === false} onClick={() => save.mutate(false)}>
            Save draft
          </Button>
          {!t && (
            <Button disabled={!valid || !connected || !f.numberId} loading={save.isPending && save.variables === true} onClick={() => save.mutate(true)} title={connected ? undefined : 'Connect WhatsApp first'}>
              <Send className="h-4 w-4" /> Submit for review
            </Button>
          )}
        </>
      }
    >
      <div className="grid gap-5 md:grid-cols-[1fr_280px]">
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Name" hint="a-z, 0-9 and _" className="sm:col-span-3">
              <Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_') })} maxLength={512} placeholder="order_update" disabled={!!t && t.status !== 'DRAFT'} />
            </Field>
            <Field label="Language">
              <Select value={f.language} onChange={(e) => setF({ ...f, language: e.target.value })}>
                {['en', 'en_US', 'en_GB', 'hi', 'ta', 'te', 'kn', 'ml', 'mr', 'gu', 'bn', 'pa'].map((l) => (
                  <option key={l}>{l}</option>
                ))}
              </Select>
            </Field>
            <Field label="Category" className="sm:col-span-2">
              <Select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value as Form['category'] })}>
                <option value="UTILITY">Utility — updates about an order, booking or service</option>
                <option value="MARKETING">Marketing — offers, news, invitations</option>
                <option value="AUTHENTICATION">Authentication — one-time codes</option>
              </Select>
            </Field>
          </div>
          <Field label="Header (optional)" hint="Text only. One blank {{1}} allowed.">
            <Input value={f.headerText} onChange={(e) => setF({ ...f, headerText: e.target.value })} maxLength={60} />
          </Field>
          {blanks(f.headerText) > 0 && (
            <Field label="Header example">
              <Input value={f.headerExample} onChange={(e) => setF({ ...f, headerExample: e.target.value })} maxLength={60} />
            </Field>
          )}
          <Field label="Message" hint="Blanks {{1}}, {{2}}… are filled per customer. They cannot be at the very start or end.">
            <Textarea value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} maxLength={1024} className="min-h-32" />
          </Field>
          <Button size="sm" variant="secondary" onClick={addBlank}>
            <Plus className="h-4 w-4" /> Add blank {`{{${n + 1}}}`}
          </Button>
          {examples.map((v, i) => (
            <Field key={i} label={`Example for {{${i + 1}}}`} hint="Meta needs a realistic example for every blank">
              <Input value={v} maxLength={200} onChange={(e) => setF({ ...f, examples: examples.map((x, j) => (j === i ? e.target.value : x)) })} />
            </Field>
          ))}
          <Field label="Footer (optional)">
            <Input value={f.footer} onChange={(e) => setF({ ...f, footer: e.target.value })} maxLength={60} />
          </Field>
          <div className="space-y-2">
            <p className="text-xs font-bold text-dim">Buttons (optional, up to 3)</p>
            {f.buttons.map((b, i) => (
              <div key={i} className="grid gap-2 rounded-xl bg-s2 p-2 sm:grid-cols-[130px_1fr_1fr_auto]">
                <Field label="Type">
                  <Select value={b.type} onChange={(e) => setBtn(i, { type: e.target.value as TplButton['type'] })}>
                    <option value="QUICK_REPLY">Quick reply</option>
                    <option value="URL">Website</option>
                    <option value="PHONE_NUMBER">Call</option>
                  </Select>
                </Field>
                <Field label="Button text">
                  <Input value={b.text} maxLength={25} onChange={(e) => setBtn(i, { text: e.target.value })} />
                </Field>
                {b.type === 'URL' ? (
                  <Field label="Link (https://)">
                    <Input value={b.url || ''} onChange={(e) => setBtn(i, { url: e.target.value })} placeholder="https://" />
                  </Field>
                ) : b.type === 'PHONE_NUMBER' ? (
                  <Field label="Phone (+country code)">
                    <Input value={b.phone || ''} onChange={(e) => setBtn(i, { phone: e.target.value })} placeholder="+919840000000" />
                  </Field>
                ) : (
                  <span />
                )}
                <Button variant="ghost" size="icon" className="self-end text-bad" onClick={() => setF({ ...f, buttons: f.buttons.filter((_, j) => j !== i) })} aria-label={`Remove button ${i + 1}`}>
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
            ))}
            <Button size="sm" variant="secondary" disabled={f.buttons.length >= 3} onClick={() => setF({ ...f, buttons: [...f.buttons, { type: 'QUICK_REPLY', text: '' }] })}>
              <Plus className="h-4 w-4" /> Add button
            </Button>
          </div>
          {!t && numbers.length > 0 && (
            <Field label="Submit to the account of" hint="Templates belong to a WhatsApp Business Account; numbers of that account can use them.">
              <Select value={f.numberId} onChange={(e) => setF({ ...f, numberId: e.target.value })}>
                {numbers.map((x) => (
                  <option key={x.id} value={x.id}>
                    {numberName(x)}
                  </option>
                ))}
              </Select>
            </Field>
          )}
        </div>
        <div className="md:sticky md:top-0 md:self-start">
          <TemplatePreview tpl={{ header: f.headerText ? { format: 'TEXT', text: f.headerText } : undefined, body: f.body || 'Your message…', footer: f.footer, buttons: f.buttons }} head={[f.headerExample]} body={examples} />
        </div>
      </div>
    </Dialog>
  )
}

function SubmitDraft({ t, numbers, onClose, onSaved }: { t: Template; numbers: WaNumber[]; onClose: () => void; onSaved: () => void }) {
  const [numberId, setNumberId] = useState(numbers[0]?.id || '')
  const submit = useMutation({
    mutationFn: () => post<Template>(`/whatsapp/templates/${t.id}/submit`, { numberId }),
    onSuccess: (r) => {
      toast.success(`Submitted — Meta status: ${TPL_LABEL[r.status] || r.status}`)
      onSaved()
      onClose()
    },
    onError: errMsg,
  })
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Submit ${t.name} to Meta`}
      description="Meta usually reviews templates within minutes to a day. The status updates here automatically."
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!numberId} loading={submit.isPending} onClick={() => submit.mutate()}>
            Submit
          </Button>
        </>
      }
    >
      <Field label="WhatsApp account (via number)">
        <Select value={numberId} onChange={(e) => setNumberId(e.target.value)}>
          {numbers.map((x) => (
            <option key={x.id} value={x.id}>
              {numberName(x)}
            </option>
          ))}
        </Select>
      </Field>
    </Dialog>
  )
}
