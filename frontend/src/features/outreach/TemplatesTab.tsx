import { useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Plus, Trash2 } from 'lucide-react'
import { del, post, put } from '@/lib/api'
import { fmtDate } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Field, Input, Select, Textarea } from '@/components/ui/form'
import { Dialog, useConfirm } from '@/components/ui/dialog'
import { Badge, Empty, ErrorState, Panel, SkeletonRows } from '@/components/ui/misc'
import { errMsg } from '../shared'
import { ChannelIcon, useSettings, useTemplates } from './kit'
import { CATEGORIES, CATEGORY_LABEL, CHANNEL_LABEL, FIELD_KEYS, FIELD_LABEL, PROMO_CATEGORIES, PURPOSE_LABEL, type Category, type Purpose, type Template } from './types'

/** Ready-made starting points: the text only; the company changes it to its own words. */
const STARTERS: { name: string; category: Category; sms: string; subject: string; body: string }[] = [
  { name: 'Festival wishes', category: 'festival', sms: 'Dear {first_name}, warm festival wishes from {company}! Visit us for special offers. Call {contact}.', subject: 'Festival wishes from {company}', body: 'Dear {name},\n\nWarm festival wishes from all of us at {company}. Visit us this season for special offers.\n\nCall us on {contact}.' },
  { name: 'New product', category: 'new_product', sms: 'Hi {first_name}, new arrivals at {company}! Ask us: {link}', subject: 'New at {company}', body: 'Dear {name},\n\nWe have new products in store that may interest you. Ask us about them here: {link}\n\nCall {contact}.' },
  { name: 'Invitation', category: 'invitation', sms: 'Dear {first_name}, {company} invites you on {event_date} at {event_place}. Reply: {link}', subject: 'You are invited, {first_name}', body: 'Dear {name},\n\n{company} invites you on {event_date} at {event_place}.\n\nPlease tell us if you can come: {link}' },
  { name: 'Service follow-up', category: 'service_followup', sms: 'Dear {first_name}, is your {product} working well? For service call {company} on {contact}.', subject: 'How is your {product}?', body: 'Dear {name},\n\nWe hope your {product} is working well. If it needs service, call {company} on {contact}.' },
  { name: 'Warranty ending', category: 'warranty', sms: 'Dear {first_name}, the warranty of your {product} ({serial}) ends on {warranty_end}. Call {company}: {contact}.', subject: 'Your warranty ends on {warranty_end}', body: 'Dear {name},\n\nThe warranty of your {product} (serial {serial}) ends on {warranty_end}. Call us on {contact} to extend it or book a check-up.\n\n{company}' },
]

/** Customer CRM › Templates: one message per channel, with fields filled for each person. */
export default function TemplatesTab() {
  const can = useCan()
  const qc = useQueryClient()
  const confirm = useConfirm()
  const t = useTemplates()
  const [edit, setEdit] = useState<Template | 'new' | null>(null)
  const remove = useMutation({
    mutationFn: (id: string) => del(`/outreach/templates/${id}`),
    onSuccess: () => { toast.success('Template removed'); qc.invalidateQueries({ queryKey: ['outreach', 'templates'] }) },
    onError: (e) => errMsg(e),
  })
  if (t.error) return <ErrorState error={t.error} onRetry={() => t.refetch()} />
  if (!t.data) return <SkeletonRows />
  return (
    <div>
      <div className="mb-3 flex items-center justify-between gap-2">
        <p className="text-[13px] text-dim">Write each message once: its text for SMS and email, or an approved WhatsApp template. Fields such as {'{first_name}'} are filled for each person.</p>
        {can('outreach.send') && <Button onClick={() => setEdit('new')}><Plus className="h-4 w-4" /> New template</Button>}
      </div>
      {!t.data.length ? (
        <Empty title="No templates yet" action={can('outreach.send') ? <Button onClick={() => setEdit('new')}><Plus className="h-4 w-4" /> New template</Button> : undefined}>Start from a ready-made text (festival wishes, new product, invitation, service follow-up, warranty ending) and change it to your own words.</Empty>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {t.data.map((x) => (
            <Panel key={x.id} className="cursor-pointer transition hover:border-accent/40" pad>
              <button type="button" className="w-full text-left" onClick={() => can('outreach.send') && setEdit(x)}>
                <div className="flex flex-wrap items-center gap-2">
                  <b className="text-[14px]">{x.name}</b>
                  <Badge tone="neutral">{CATEGORY_LABEL[x.category]}</Badge>
                  <Badge tone={x.purpose === 'promo' ? 'accent' : 'info'}>{PURPOSE_LABEL[x.purpose]}</Badge>
                  <span className="ml-auto inline-flex gap-1.5 text-dim">{x.channels.map((c) => <ChannelIcon key={c} channel={c} />)}</span>
                </div>
                <p className="mt-1.5 line-clamp-2 text-[12.5px] text-dim">{x.sms?.text || x.email?.body || x.whatsapp?.body}</p>
                <p className="mt-1 text-[11.5px] text-faint">Updated {fmtDate(x.updatedAt)}{x.updatedByName ? ` by ${x.updatedByName}` : ''}</p>
              </button>
              {can('outreach.send') && (
                <div className="mt-2 flex justify-end">
                  <Button size="sm" variant="ghost" onClick={async () => { if ((await confirm({ title: `Remove “${x.name}”?`, body: 'Campaigns already sent keep their messages.', confirm: 'Remove', danger: true })).ok) remove.mutate(x.id) }}><Trash2 className="h-4 w-4" /> Remove</Button>
                </div>
              )}
            </Panel>
          ))}
        </div>
      )}
      {edit && <TemplateDialog template={edit === 'new' ? undefined : edit} onClose={() => setEdit(null)} />}
    </div>
  )
}

function FieldChips({ onPick }: { onPick: (k: string) => void }) {
  return (
    <div className="mt-1.5 flex flex-wrap gap-1">
      {FIELD_KEYS.map((k) => <button key={k} type="button" title={FIELD_LABEL[k]} onClick={() => onPick(k)} className="rounded-md border border-line px-1.5 py-0.5 text-[11px] text-dim hover:border-accent/50 hover:text-fg">{`{${k}}`}</button>)}
    </div>
  )
}

/** Insert a field where the cursor is. */
function useInsert<T extends HTMLInputElement | HTMLTextAreaElement>(value: string, set: (v: string) => void) {
  const ref = useRef<T>(null)
  const insert = (k: string) => {
    const el = ref.current
    const at = el?.selectionStart ?? value.length
    const end = el?.selectionEnd ?? at
    set(`${value.slice(0, at)}{${k}}${value.slice(end)}`)
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(at + k.length + 2, at + k.length + 2) })
  }
  return { ref, insert }
}

export function TemplateDialog({ template, onClose, onSaved }: { template?: Template; onClose: () => void; onSaved?: (t: Template) => void }) {
  const qc = useQueryClient()
  const s = useSettings()
  const [name, setName] = useState(template?.name || '')
  const [category, setCategory] = useState<Category>(template?.category || 'festival')
  const [purpose, setPurpose] = useState<Purpose>(template?.purpose || 'promo')
  const [sms, setSms] = useState(template?.sms?.text || '')
  const [dlt, setDlt] = useState(template?.sms?.dltTemplateId || '')
  const [subject, setSubject] = useState(template?.email?.subject || '')
  const [body, setBody] = useState(template?.email?.body || '')
  const [numberId, setNumberId] = useState(template?.whatsapp?.numberId || '')
  const [waId, setWaId] = useState(template?.whatsapp?.templateId || '')
  const [waFields, setWaFields] = useState<string[]>(template?.whatsapp?.fields || [])
  const smsIns = useInsert<HTMLTextAreaElement>(sms, setSms)
  const subIns = useInsert<HTMLInputElement>(subject, setSubject)
  const bodyIns = useInsert<HTMLTextAreaElement>(body, setBody)
  const wa = s.data?.whatsapp
  const number = wa?.numbers.find((n) => n.id === numberId)
  const waTemplates = wa?.templates.filter((t) => t.wabaId === number?.wabaId) || []
  const waTpl = waTemplates.find((t) => t.id === waId)
  const save = useMutation({
    mutationFn: () => {
      const b = { name, category, purpose, sms: { text: sms, dltTemplateId: dlt }, email: { subject, body }, whatsapp: waId ? { numberId, templateId: waId, fields: waFields } : null }
      return template ? put<Template>(`/outreach/templates/${template.id}`, b) : post<Template>('/outreach/templates', b)
    },
    onSuccess: (t) => { toast.success('Template saved'); qc.invalidateQueries({ queryKey: ['outreach', 'templates'] }); onSaved?.(t); onClose() },
    onError: (e) => errMsg(e),
  })
  const smsLen = sms.replace(/\{[a-z_]+\}/g, 'xxxxxxxxxx').length
  return (
    <Dialog open onOpenChange={(v) => !v && onClose()} title={template ? `Edit “${template.name}”` : 'New template'} className="max-w-3xl"
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button onClick={() => save.mutate()} loading={save.isPending} disabled={name.trim().length < 2}>Save template</Button></>}>
      <div className="space-y-4">
        {!template && (
          <Field label="Start from">
            <div className="flex flex-wrap gap-1.5">
              {STARTERS.map((x) => (
                <Button key={x.name} size="sm" variant="secondary" onClick={() => { setName(x.name); setCategory(x.category); setPurpose(PROMO_CATEGORIES.includes(x.category) ? 'promo' : 'service'); setSms(x.sms); setSubject(x.subject); setBody(x.body) }}>{x.name}</Button>
              ))}
            </div>
          </Field>
        )}
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Name"><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <Field label="Category"><Select value={category} onChange={(e) => { const c = e.target.value as Category; setCategory(c); setPurpose(PROMO_CATEGORIES.includes(c) ? 'promo' : 'service') }}>{CATEGORIES.map((c) => <option key={c} value={c}>{CATEGORY_LABEL[c]}</option>)}</Select></Field>
          <Field label="Purpose" hint={purpose === 'promo' ? 'Goes only to people who agreed' : 'Goes unless they said no'}><Select value={purpose} onChange={(e) => setPurpose(e.target.value as Purpose)}><option value="service">Service</option><option value="promo">Promotional</option></Select></Field>
        </div>

        <Panel title={<span className="inline-flex items-center gap-1.5"><ChannelIcon channel="sms" /> SMS</span>} pad>
          <Field label="Text" hint={`About ${smsLen} characters${smsLen > 160 ? ` (${Math.ceil(smsLen / 153)} SMS parts)` : ''}. In India it must match the template registered on DLT.`}>
            <Textarea ref={smsIns.ref} rows={3} value={sms} onChange={(e) => setSms(e.target.value)} placeholder="Leave empty for no SMS" />
          </Field>
          <FieldChips onPick={smsIns.insert} />
          <Field className="mt-3" label="DLT template ID"><Input value={dlt} onChange={(e) => setDlt(e.target.value)} placeholder="1107…" /></Field>
        </Panel>

        <Panel title={<span className="inline-flex items-center gap-1.5"><ChannelIcon channel="email" /> Email</span>} pad>
          <Field label="Subject"><Input ref={subIns.ref} value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Leave empty for no email" /></Field>
          <FieldChips onPick={subIns.insert} />
          <Field className="mt-3" label="Text" hint="An unsubscribe line is added at the end of every email."><Textarea ref={bodyIns.ref} rows={6} value={body} onChange={(e) => setBody(e.target.value)} /></Field>
          <FieldChips onPick={bodyIns.insert} />
        </Panel>

        <Panel title={<span className="inline-flex items-center gap-1.5"><ChannelIcon channel="whatsapp" /> WhatsApp</span>} pad>
          {!wa?.connected ? <p className="text-[13px] text-dim">WhatsApp is not connected. Connect it in WhatsApp › Settings to use an approved template here.</p> : (
            <>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Number"><Select value={numberId} onChange={(e) => { setNumberId(e.target.value); setWaId(''); setWaFields([]) }}><option value="">No WhatsApp</option>{wa.numbers.filter((n) => n.sendable).map((n) => <option key={n.id} value={n.id}>{n.label}{n.display ? ` (${n.display})` : ''}</option>)}</Select></Field>
                <Field label="Approved template" hint="Templates with a photo or blanks in the header are not offered.">
                  <Select value={waId} disabled={!numberId} onChange={(e) => { const t = waTemplates.find((x) => x.id === e.target.value); setWaId(e.target.value); setWaFields(Array.from({ length: t?.paramCount || 0 }, (_, i) => (i === 0 ? 'first_name' : ''))) }}>
                    <option value="">Choose…</option>{waTemplates.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.language})</option>)}
                  </Select>
                </Field>
              </div>
              {waTpl && (
                <div className="mt-3 space-y-2">
                  <p className="whitespace-pre-line rounded-xl bg-s2 px-3 py-2 text-[12.5px]">{waTpl.body}</p>
                  {waFields.map((v, i) => (
                    <Field key={i} label={`Blank {{${i + 1}}}`}>
                      <Select value={v} onChange={(e) => setWaFields((l) => l.map((x, j) => (j === i ? e.target.value : x)))}><option value="">Choose a field…</option>{FIELD_KEYS.map((k) => <option key={k} value={k}>{FIELD_LABEL[k]}</option>)}</Select>
                    </Field>
                  ))}
                </div>
              )}
            </>
          )}
        </Panel>
        <p className="text-xs text-faint">Channels without a message are not offered when sending. {CHANNEL_LABEL.whatsapp} templates are approved by Meta in WhatsApp › Templates.</p>
      </div>
    </Dialog>
  )
}
