import { useState } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Pencil, Plus, RefreshCw, Send, Trash2 } from 'lucide-react'
import { get, post, put, del, qs } from '@/lib/api'
import { fmtDateTime } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Field, Input, Segmented, Select, Textarea } from '@/components/ui/form'
import { Badge, ErrorState, PageHeader, Panel, SkeletonRows, StatTabs } from '@/components/ui/misc'
import { Dialog, useConfirm } from '@/components/ui/dialog'
import { errMsg } from '../shared'
import { TPL_LABEL, TPL_TONE, numberName, useWaStatus, type Template, type TemplateList, type TplButton, type WaNumber } from './api'
import { PhotoField, TemplatePreview } from './TemplateSend'
import type { FileRef } from '@/lib/types'

const FILTERS = [
  { key: 'all', label: 'All' },
  { key: 'approved', label: 'Approved', statuses: ['APPROVED'] },
  { key: 'pending', label: 'Pending', statuses: ['PENDING', 'IN_APPEAL'] },
  { key: 'rejected', label: 'Rejected', statuses: ['REJECTED', 'PAUSED', 'DISABLED'] },
  { key: 'draft', label: 'Drafts', statuses: ['DRAFT'] },
] as const

type Category = Template['category']
const SECTIONS: { category: Category; title: string; add: string }[] = [
  { category: 'MARKETING', title: 'Marketing templates', add: 'New marketing template' },
  { category: 'UTILITY', title: 'Utility templates', add: 'New utility template' },
]

export default function TemplatesPage() {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const status = useWaStatus()
  const [filter, setFilter] = useState<string>('all')
  const numbers = (status.data?.numbers || []).filter((n) => !n.sample)
  // The first number is shown by default; '' = all accounts (only offered with several numbers).
  const [picked, setPicked] = useState<string | null>(null)
  const numberId = picked ?? numbers[0]?.id ?? ''
  const [edit, setEdit] = useState<{ t: Template | null; category?: Category } | null>(null)
  const can = status.data?.can
  // `library` adds the ready-made drafts for this number's account the first time (server side, once).
  const params = { status: filter, numberId, library: can?.templates ? '1' : undefined }
  const list = useQuery({
    queryKey: ['whatsapp', 'templates', params],
    queryFn: () => get<TemplateList>(`/whatsapp/templates${qs(params)}`),
    placeholderData: keepPreviousData,
    enabled: !!status.data,
  })
  const done = () => qc.invalidateQueries({ queryKey: ['whatsapp', 'templates'] })

  const sync = useMutation({
    mutationFn: () => post<{ synced: number; errors: { wabaId?: string; error: string }[] }>('/whatsapp/templates/sync', {}),
    onSuccess: (r) => {
      if (r.errors.length) toast.error(`Meta answered with an error: ${r.errors.map((e) => e.error).join('; ')}`)
      else toast.success(`${r.synced} template(s) checked with Meta`)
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
  const items = list.data?.items || []
  const auth = items.filter((t) => t.category === 'AUTHENTICATION')
  const askDelete = async (t: Template) =>
    (await confirm({ title: `Delete ${t.name}?`, body: t.status === 'DRAFT' ? 'The draft is removed.' : 'It is deleted from your Meta account too, and the name cannot be reused for 30 days.', confirm: 'Delete', danger: true })).ok && remove.mutate(t.id)
  const section = (title: string, rows: Template[], add?: { label: string; category: Category }) => (
    <CategorySection
      key={title}
      title={title}
      items={rows}
      filtered={filter !== 'all'}
      canEdit={!!can?.templates}
      onAdd={add && (() => setEdit({ t: null, category: add.category }))}
      addLabel={add?.label}
      onEdit={(t) => setEdit({ t })}
      onDelete={askDelete}
    />
  )

  return (
    <div className="page-in">
      <PageHeader
        kicker="WhatsApp"
        title="Message Templates"
        subtitle="Meta reviews every template before it can be sent. Approved templates can start chats and run bulk campaigns."
        actions={
          can?.templates && (
            <Button variant="secondary" size="sm" loading={sync.isPending} disabled={!status.data?.configured} onClick={() => sync.mutate()} title={status.data?.configured ? undefined : 'Connect WhatsApp first'}>
              <RefreshCw className="h-4 w-4" /> Check Meta
            </Button>
          )
        }
      />
      {status.data && !status.data.configured && (
        <p className="mb-3 rounded-panel border border-warn/30 bg-warn-d px-4 py-3 text-[13px] text-warn">WhatsApp is not connected. You can write drafts now and send them to Meta for approval once the connection is set up.</p>
      )}
      <p className="mb-4 text-[12.5px] leading-6 text-dim">
        <Badge tone={TPL_TONE.DRAFT}>Draft</Badge> not sent to Meta yet · <Badge tone={TPL_TONE.PENDING}>Pending</Badge> Meta is checking (minutes to a few hours, you get a
        notification) · <Badge tone={TPL_TONE.APPROVED}>Approved</Badge> can be sent. Every template message is paid by Meta; Marketing costs more than Utility.
      </p>
      <StatTabs active={filter} onSelect={setFilter} items={FILTERS.map((f) => ({ key: f.key, label: f.label, value: countOf('statuses' in f ? f.statuses : undefined) }))} />
      {numbers.length > 1 && (
        <Field label="WhatsApp number" className="mb-3 max-w-xs">
          <Select value={numberId} onChange={(e) => setPicked(e.target.value)}>
            {numbers.map((n) => (
              <option key={n.id} value={n.id}>
                {numberName(n)}
              </option>
            ))}
            <option value="">All accounts</option>
          </Select>
        </Field>
      )}
      {list.isLoading || !status.data ? (
        <SkeletonRows rows={5} />
      ) : list.error ? (
        <ErrorState error={list.error} onRetry={() => list.refetch()} />
      ) : (
        <>
          <div className="grid items-start gap-4 lg:grid-cols-2">
            {SECTIONS.map((s) => section(s.title, items.filter((t) => t.category === s.category), { label: s.add, category: s.category }))}
          </div>
          {auth.length > 0 && <div className="mt-4">{section('Authentication templates', auth)}</div>}
        </>
      )}
      {edit && (
        <TemplateEditor
          t={edit.t}
          initialCategory={edit.category}
          numbers={numbers}
          defaultNumberId={numberId}
          connected={!!status.data?.configured}
          readyMade={items.filter((t) => t.readyMade)}
          takenNames={items.map((t) => t.name)}
          onClose={() => setEdit(null)}
          onSaved={done}
        />
      )}
    </div>
  )
}

const SubLabel = ({ children }: { children: string }) => <p className="mb-2 mt-1 text-[11px] font-bold uppercase tracking-wider text-faint">{children}</p>

/** One category: ready-made drafts first, then the organisation's own templates. */
function CategorySection({
  title, items, filtered, canEdit, onAdd, addLabel, onEdit, onDelete,
}: {
  title: string
  items: Template[]
  filtered: boolean
  canEdit: boolean
  onAdd?: () => void
  addLabel?: string
  onEdit: (t: Template) => void
  onDelete: (t: Template) => void
}) {
  const ready = items.filter((t) => t.readyMade)
  const own = items.filter((t) => !t.readyMade)
  const card = (t: Template) => <TemplateCard key={t.id} t={t} canEdit={canEdit} onEdit={() => onEdit(t)} onDelete={() => onDelete(t)} />
  return (
    <Panel
      title={title}
      actions={
        canEdit && onAdd && (
          <Button size="sm" variant="soft" onClick={onAdd}>
            <Plus className="h-4 w-4" /> {addLabel}
          </Button>
        )
      }
    >
      {ready.length > 0 && (
        <div className="mb-4">
          <SubLabel>{`Ready-made (${ready.length})`}</SubLabel>
          <div className="space-y-3">{ready.map(card)}</div>
        </div>
      )}
      <SubLabel>{`Your own (${own.length})`}</SubLabel>
      {own.length ? (
        <div className="space-y-3">{own.map(card)}</div>
      ) : (
        <p className="rounded-xl border border-dashed border-line px-3 py-4 text-center text-xs text-faint">{filtered ? 'None with this status.' : canEdit && onAdd ? 'None yet — tap + New to make one' : 'None yet.'}</p>
      )}
    </Panel>
  )
}

function TemplateCard({ t, canEdit, onEdit, onDelete }: { t: Template; canEdit: boolean; onEdit: () => void; onDelete: () => void }) {
  const draft = t.status === 'DRAFT'
  return (
    <div className="rounded-2xl border border-line p-3">
      <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
        <b className="min-w-0 flex-1 truncate font-mono text-[13px]">{t.name}</b>
        {!draft && (
          <Badge tone="accent">
            {t.sent ?? 0} sent
          </Badge>
        )}
        <Badge tone={TPL_TONE[t.status]}>{TPL_LABEL[t.status] || t.status}</Badge>
      </div>
      <p className="mb-2 text-xs text-dim">
        {t.language}
        {t.submittedAt && ` · sent for approval ${fmtDateTime(t.submittedAt)}`}
      </p>
      {t.reason && <p className="mb-2 rounded-lg bg-bad-d px-2 py-1 text-xs text-bad">Meta: {t.reason}</p>}
      <TemplatePreview tpl={t} body={t.examples} head={t.header?.example ? [t.header.example] : []} photoUrl={t.headerFile?.url} />
      {canEdit && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {draft && (
            <Button size="sm" variant="soft" onClick={onEdit}>
              <Pencil className="h-3.5 w-3.5" /> Edit & send for approval
            </Button>
          )}
          <span className="flex-1" />
          <Button size="icon" variant="ghost" className="text-bad" aria-label={`Delete ${t.name}`} onClick={onDelete}>
            <Trash2 className="h-4 w-4" />
          </Button>
        </div>
      )}
    </div>
  )
}

type Top = 'NONE' | 'TEXT' | 'IMAGE'
type Form = {
  name: string; language: string; category: Template['category']; top: Top; headerText: string; headerExample: string; photo: FileRef | null
  body: string; examples: string[]; footer: string; buttons: TplButton[]; numberId: string
}
const TOP_OPTIONS: { value: Top; label: string }[] = [
  { value: 'NONE', label: 'None' },
  { value: 'TEXT', label: 'Heading' },
  { value: 'IMAGE', label: 'Photo' },
]
const topOf = (t: Template | null): Top => (t?.header?.format === 'IMAGE' ? 'IMAGE' : t?.header?.text ? 'TEXT' : 'NONE')
/** base, base_2, base_3… — the first name not used yet. */
const freeName = (base: string, taken: string[]) => {
  for (let i = 1; ; i++) {
    const n = i === 1 ? base : `${base}_${i}`
    if (!taken.includes(n)) return n
  }
}

const blanks = (s: string) => new Set((s.match(/\{\{(\d+)\}\}/g) || []).map((m) => m)).size

/**
 * New template or a draft. A new one is saved as a draft or submitted at once; a draft can be
 * saved, or saved and sent to Meta for approval ("Edit & send for approval").
 */
export function TemplateEditor({
  t, numbers, connected, onClose, onSaved, initialCategory, defaultNumberId, readyMade = [], takenNames = [],
}: {
  t: Template | null
  numbers: WaNumber[]
  connected: boolean
  onClose: () => void
  onSaved: () => void
  initialCategory?: Category
  defaultNumberId?: string
  /** Ready-made templates a new one can start from. */
  readyMade?: Template[]
  /** Names already used, so a copy of a ready-made one gets a free name. */
  takenNames?: string[]
}) {
  const [f, setF] = useState<Form>({
    name: t?.name || '',
    language: t?.language || 'en',
    category: t?.category || initialCategory || 'UTILITY',
    top: topOf(t),
    photo: t?.headerFile || null,
    headerText: t?.header?.text || '',
    headerExample: t?.header?.example || '',
    body: t?.body || '',
    examples: t?.examples || [],
    footer: t?.footer || '',
    buttons: t?.buttons || [],
    numberId: (defaultNumberId && numbers.some((n) => n.id === defaultNumberId) ? defaultNumberId : numbers[0]?.id) || '',
  })
  const n = blanks(f.body)
  const examples = Array.from({ length: n }, (_, i) => f.examples[i] || '')
  const heading = f.top === 'TEXT' ? f.headerText : ''
  const fields = {
    name: f.name,
    language: f.language,
    category: f.category,
    headerFormat: f.top,
    headerText: heading || undefined,
    headerExample: heading && blanks(heading) ? f.headerExample : undefined,
    headerFileId: f.top === 'IMAGE' ? f.photo?.id : undefined,
    body: f.body,
    examples,
    footer: f.footer || undefined,
    buttons: f.buttons,
  }
  const save = useMutation({
    mutationFn: async (submit: boolean) => {
      if (!t) return post<Template>('/whatsapp/templates', { ...fields, submit, numberId: submit ? f.numberId : undefined })
      const saved = await put<Template>(`/whatsapp/templates/${t.id}`, fields)
      return submit ? post<Template>(`/whatsapp/templates/${t.id}/submit`, { numberId: f.numberId }) : saved
    },
    onSuccess: (r, submit) => {
      toast.success(submit ? `Sent to Meta for approval — status: ${TPL_LABEL[r.status] || r.status}` : 'Draft saved')
      onSaved()
      onClose()
    },
    onError: (e) => {
      errMsg(e)
      onSaved() // a draft saved before a refused submit is kept
    },
  })
  const addBlank = () => setF({ ...f, body: `${f.body}{{${n + 1}}}` })
  const setBtn = (i: number, b: Partial<TplButton>) => setF({ ...f, buttons: f.buttons.map((x, j) => (j === i ? ({ ...x, ...b } as TplButton) : x)) })
  const valid = /^[a-z0-9_]+$/.test(f.name) && f.body.trim() && examples.every((e) => e.trim()) && (f.top !== 'IMAGE' || !!f.photo) && (f.top !== 'TEXT' || !!f.headerText.trim())
  // A new template can start from a ready-made one of the same type: its wording, blanks and buttons.
  const starters = t ? [] : readyMade.filter((r) => r.category === f.category)
  const startFrom = (r: Template) =>
    setF({
      ...f,
      name: freeName(r.name, takenNames),
      language: r.language,
      top: topOf(r),
      photo: r.headerFile || null,
      headerText: r.header?.text || '',
      headerExample: r.header?.example || '',
      body: r.body,
      examples: r.examples,
      footer: r.footer || '',
      buttons: r.buttons,
    })
  const draft = !t || t.status === 'DRAFT'

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={t ? `Edit draft ${t.name}` : 'New template'}
      description={t?.readyMade ? 'A ready-made template. Adjust the wording if you like, then send it to Meta for approval.' : undefined}
      className="max-w-3xl"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="secondary" disabled={!valid} loading={save.isPending && save.variables === false} onClick={() => save.mutate(false)}>
            Save draft
          </Button>
          {draft && (
            <Button disabled={!valid || !connected || !f.numberId} loading={save.isPending && save.variables === true} onClick={() => save.mutate(true)} title={connected ? undefined : 'Connect WhatsApp first'}>
              <Send className="h-4 w-4" /> Send for approval
            </Button>
          )}
        </>
      }
    >
      <div className="grid gap-5 md:grid-cols-[1fr_280px]">
        <div className="space-y-3">
          {starters.length > 0 && (
            <div>
              <p className="mb-1.5 text-xs font-bold text-dim">Start from a ready-made one</p>
              <div className="flex flex-wrap gap-1.5" aria-label="Ready-made templates">
                {starters.map((r) => (
                  <button key={r.id} type="button" onClick={() => startFrom(r)} className="rounded-full border border-line px-3 py-1 font-mono text-[12px] font-semibold text-dim hover:border-accent hover:bg-tint hover:text-accent">
                    {r.name}
                  </button>
                ))}
              </div>
            </div>
          )}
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
          <Field label="Top of the message">
            <Segmented value={f.top} onChange={(top) => setF({ ...f, top })} options={TOP_OPTIONS} label="Top of the message" />
          </Field>
          {f.top === 'TEXT' && (
            <Field label="Heading" hint="Up to 60 letters. One blank {{1}} allowed.">
              <Input value={f.headerText} onChange={(e) => setF({ ...f, headerText: e.target.value })} maxLength={60} />
            </Field>
          )}
          {f.top === 'IMAGE' && <PhotoField value={f.photo} onChange={(photo) => setF({ ...f, photo })} label="Photo" hint="JPG or PNG, up to 5 MB. Meta reviews it with the text; the same photo is sent with each message." />}
          {f.top === 'TEXT' && blanks(f.headerText) > 0 && (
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
          {draft && numbers.length > 0 && (
            <Field label="Send for approval to the account of" hint="Templates belong to a WhatsApp Business Account; numbers of that account can use them.">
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
          <TemplatePreview
            tpl={{ header: f.top === 'IMAGE' ? { format: 'IMAGE' } : heading ? { format: 'TEXT', text: heading } : undefined, body: f.body || 'Your message…', footer: f.footer, buttons: f.buttons }}
            head={[f.headerExample]}
            body={examples}
            photoUrl={f.photo?.url}
          />
        </div>
      </div>
    </Dialog>
  )
}
