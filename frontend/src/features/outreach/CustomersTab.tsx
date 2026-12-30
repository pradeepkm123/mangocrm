import { useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { CalendarPlus, Filter, RefreshCw, Save, Send, ShieldCheck, X } from 'lucide-react'
import { api, get, patch, post, put, qs } from '@/lib/api'
import { fmtDate, fmtDateTime } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input, Select, Textarea } from '@/components/ui/form'
import { Dialog, Sheet } from '@/components/ui/dialog'
import { DataTable, type Column } from '@/components/ui/data-table'
import { Badge, Empty, ErrorState, KV, Pagination, Panel } from '@/components/ui/misc'
import { errMsg } from '../shared'
import { SearchBox } from '../billing/kit'
import { ChannelIcon, PrefDots, describeFilters, filterBody, filterQuery, groupToFilters, useGroups, useOptions } from './kit'
import { NewCampaign, type Audience } from './NewCampaign'
import { AddFollowUp } from './FollowUpsTab'
import {
  CHANNELS, CHANNEL_LABEL, FOLLOWUP_LABEL, MSG_LABEL, MSG_TONE, PURPOSE_LABEL, SKIP_LABEL, showPhone,
  type Answer, type Channel, type ContactDetail, type ContactRow, type Filters, type Purpose,
} from './types'

type Page = { data: ContactRow[]; meta: { page: number; pages: number; total: number; everyone: number; syncedAt: string | null } }
const WARRANTY: Record<ContactRow['warranty'], { label: string; tone: 'ok' | 'warn' | 'neutral' | 'bad' }> = {
  active: { label: 'In warranty', tone: 'ok' }, ending: { label: 'Ends soon', tone: 'warn' }, ended: { label: 'Ended', tone: 'neutral' }, none: { label: '—', tone: 'neutral' },
}

/** Customer CRM › Customers: the list, its filters and groups; pick people and send them a message. */
export default function CustomersTab() {
  const can = useCan()
  const qc = useQueryClient()
  const [params, setParams] = useSearchParams()
  const [f, setF] = useState<Filters>({ q: params.get('q') || '' })
  const [page, setPage] = useState(1)
  const [more, setMore] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [open, setOpen] = useState<string | null>(params.get('contact'))
  const [send, setSend] = useState<Audience | null>(null)
  const [consent, setConsent] = useState<Audience | null>(null)
  const [saveGroup, setSaveGroup] = useState(false)
  const options = useOptions()
  const groups = useGroups()
  const set = (patch: Partial<Filters>) => { setF((x) => ({ ...x, ...patch })); setPage(1); setSelected(new Set()) }
  const list = useQuery({
    queryKey: ['outreach', 'contacts', f, page],
    // The list answers { data, meta } at the top level.
    queryFn: () => api<Page>(`/outreach/contacts${qs({ ...filterQuery(f), page, limit: 50 })}`),
    placeholderData: keepPreviousData,
  })
  const rows = list.data
  const refresh = useMutation({
    mutationFn: () => post<{ contacts: number }>('/outreach/contacts/refresh'),
    onSuccess: (r) => { toast.success(`Customer list rebuilt: ${r.contacts.toLocaleString('en-IN')} people`); qc.invalidateQueries({ queryKey: ['outreach'] }) },
    onError: (e) => errMsg(e),
  })
  const extra = Object.keys(filterQuery({ ...f, q: undefined, groupId: undefined })).length
  const audience = (): Audience => (selected.size
    ? { contactIds: [...selected], label: `${selected.size} picked by hand` }
    : { groupId: f.groupId, filters: filterBody(f), label: f.groupId ? `Group: ${groups.data?.find((g) => g.id === f.groupId)?.name}` : describeFilters(f, options.data) })

  const columns: Column<ContactRow>[] = useMemo(() => [
    {
      key: 'name', header: 'Customer', fixed: true,
      cell: (c) => (
        <div className="min-w-0">
          <div className="truncate font-semibold">{c.name}</div>
          <div className="truncate text-xs text-faint">{[showPhone(c.phone), c.email].filter(Boolean).join(' · ') || 'No number or email'}</div>
        </div>
      ),
    },
    { key: 'place', header: 'Place', cell: (c) => [c.city, c.district, c.state].filter(Boolean).join(', ') || '—' },
    {
      key: 'dealer', header: 'Dealer · distributor',
      cell: (c) => (c.dealers.length ? c.dealers.map((d) => `${d.name || 'Dealer'}${d.distributor ? ` · ${d.distributor.name}` : ''}`).join('; ') : <span className="text-faint">Company customer</span>),
    },
    { key: 'product', header: 'Product', cell: (c) => (c.product ? <span>{c.product.name}{c.product.serial && <span className="block text-xs text-faint">{c.product.serial}</span>}</span> : '—') },
    { key: 'warranty', header: 'Warranty', cell: (c) => (c.warranty === 'none' ? '—' : <Badge tone={WARRANTY[c.warranty].tone}>{WARRANTY[c.warranty].label}{c.warrantyEndsAt ? ` · ${fmtDate(c.warrantyEndsAt)}` : ''}</Badge>) },
    { key: 'service', header: 'Service', cell: (c) => (c.openServices ? <Badge tone="info">{c.openServices} open</Badge> : c.lastServiceAt ? fmtDate(c.lastServiceAt) : '—'), hidden: false },
    { key: 'kind', header: 'Type', cell: (c) => (c.kind ? (c.kind === 'residential' ? 'Residential' : 'Commercial') : '—'), hidden: true },
    { key: 'consent', header: 'Promotions', cell: (c) => <PrefDots prefs={c.prefs} /> },
    { key: 'msg', header: 'Last message', cell: (c) => (c.lastMessageAt ? fmtDate(c.lastMessageAt) : '—'), hidden: true },
  ], [])

  if (list.error) return <ErrorState error={list.error} onRetry={() => list.refetch()} />
  const o = options.data
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <SearchBox value={f.q || ''} onChange={(q) => set({ q })} placeholder="Search name, phone or email…" />
        <Select aria-label="Saved group" className="w-52" value={f.groupId || ''} onChange={(e) => {
          const g = groups.data?.find((x) => x.id === e.target.value)
          setF(g ? { q: f.q, ...groupToFilters(g.filters), groupId: g.id } : { q: f.q }); setPage(1); setSelected(new Set())
        }}>
          <option value="">All customers</option>
          {groups.data?.map((g) => <option key={g.id} value={g.id}>{g.name} ({g.people})</option>)}
        </Select>
        <Button variant={more || extra ? 'secondary' : 'ghost'} onClick={() => setMore((m) => !m)}><Filter className="h-4 w-4" /> Filters{extra ? ` (${extra})` : ''}</Button>
        {extra > 0 && <Button variant="ghost" size="sm" onClick={() => { setF({ q: f.q }); setPage(1) }}><X className="h-4 w-4" /> Clear</Button>}
        <div className="ml-auto flex flex-wrap gap-2">
          <Button variant="ghost" onClick={() => refresh.mutate()} loading={refresh.isPending} title="Rebuild the list from customers, dealers’ sales and service jobs now"><RefreshCw className="h-4 w-4" /> Refresh</Button>
          {can('outreach.send') && <Button variant="secondary" onClick={() => setConsent(audience())}><ShieldCheck className="h-4 w-4" /> Record consent</Button>}
          {can('outreach.send') && extra > 0 && !selected.size && <Button variant="secondary" onClick={() => setSaveGroup(true)}><Save className="h-4 w-4" /> Save as group</Button>}
          {can('outreach.send') && <Button onClick={() => setSend(audience())}><Send className="h-4 w-4" /> {selected.size ? `Message ${selected.size}` : 'Message these'}</Button>}
        </div>
      </div>

      {more && (
        <Panel className="mb-3">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="Distributor"><Select value={f.distributorId || ''} onChange={(e) => set({ distributorId: e.target.value || undefined })}><option value="">Any</option>{o?.distributors.map((d) => <option key={d.id} value={d.id}>{d.name}{d.code ? ` (${d.code})` : ''}</option>)}</Select></Field>
            <Field label="Dealer"><Select value={f.dealerId || ''} onChange={(e) => set({ dealerId: e.target.value || undefined })}><option value="">Any</option>{o?.dealers.map((d) => <option key={d.id} value={d.id}>{d.name}{d.code ? ` (${d.code})` : ''}</option>)}</Select></Field>
            <Field label="Customers of"><Select value={f.source || ''} onChange={(e) => set({ source: (e.target.value || undefined) as Filters['source'] })}><option value="">The company and dealers</option><option value="customer">The company</option><option value="retail">Dealers</option></Select></Field>
            <Field label="Type"><Select value={f.kind || ''} onChange={(e) => set({ kind: (e.target.value || undefined) as Filters['kind'] })}><option value="">Any</option><option value="residential">Residential</option><option value="commercial">Commercial</option><option value="unset">Not set</option></Select></Field>
            <ListField label="City" value={f.city} list={o?.cities} onChange={(city) => set({ city })} />
            <ListField label="District" value={f.district} list={o?.districts} onChange={(district) => set({ district })} />
            <ListField label="State" value={f.state} list={o?.states} onChange={(state) => set({ state })} />
            <ListField label="Brand" value={f.brand} list={o?.brands} onChange={(brand) => set({ brand })} />
            <Field label="Model"><Input value={f.model || ''} placeholder="Part of the product name" onChange={(e) => set({ model: e.target.value || undefined })} /></Field>
            <Field label="Bought from"><Input type="date" value={f.boughtFrom || ''} onChange={(e) => set({ boughtFrom: e.target.value || undefined })} /></Field>
            <Field label="Bought to"><Input type="date" value={f.boughtTo || ''} onChange={(e) => set({ boughtTo: e.target.value || undefined })} /></Field>
            <Field label="Warranty"><Select value={f.warranty || ''} onChange={(e) => set({ warranty: (e.target.value || undefined) as Filters['warranty'] })}><option value="">Any</option><option value="active">In warranty</option><option value="ending">Ending in 30 days</option><option value="ended">Ended</option><option value="none">No warranty known</option></Select></Field>
            <Field label="Inactive for"><Select value={String(f.inactiveMonths || '')} onChange={(e) => set({ inactiveMonths: Number(e.target.value) || undefined })}><option value="">Any</option>{[3, 6, 12, 24].map((m) => <option key={m} value={m}>{m}+ months (no purchase or service)</option>)}</Select></Field>
            <Field label="Consent">
              <Select value={f.consent || ''} onChange={(e) => set({ consent: e.target.value || undefined })}>
                <option value="">Any</option>
                {CHANNELS.flatMap((ch) => (['promo', 'service'] as Purpose[]).flatMap((p) => (['yes', 'no', 'unknown'] as const).map((v) => (
                  <option key={`${ch}.${p}.${v}`} value={`${ch}.${p}.${v}`}>{CHANNEL_LABEL[ch]} {PURPOSE_LABEL[p].toLowerCase()}: {v === 'yes' ? 'agreed' : v === 'no' ? 'said no' : 'not asked'}</option>
                ))))}
              </Select>
            </Field>
            <Field label="Past campaign">
              <Select value={f.campaign || ''} onChange={(e) => set({ campaign: e.target.value || undefined })}>
                <option value="">Any</option>
                {o?.campaigns.flatMap((c) => [['got', 'got it'], ['replied', 'replied'], ['no_reply', 'did not reply']].map(([w, l]) => <option key={`${c.id}.${w}`} value={`${c.id}.${w}`}>{c.name}: {l}</option>))}
              </Select>
            </Field>
            <div className="flex items-end"><Checkbox checked={!!f.openService} onChange={(v) => set({ openService: v || undefined })} label="Has an open service job" /></div>
          </div>
        </Panel>
      )}

      <DataTable
        id="outreach-contacts"
        rows={rows?.data}
        loading={list.isLoading}
        columns={columns}
        selectable={can('outreach.send')}
        selected={selected}
        onSelectedChange={setSelected}
        onRowClick={(c) => { setOpen(c.id); setParams((p) => { p.set('contact', c.id); return p }) }}
        empty={<Empty title={rows?.meta.everyone ? 'Nobody matches these filters' : 'The customer list is empty'}>{rows?.meta.everyone ? 'Clear a filter to see more people.' : 'It fills from your customers, your dealers’ sales and service jobs. Press Refresh to build it now.'}</Empty>}
        toolbar={rows && <span className="text-xs text-faint">{rows.meta.total.toLocaleString('en-IN')} of {rows.meta.everyone.toLocaleString('en-IN')} customers{rows.meta.syncedAt ? ` · list rebuilt ${fmtDateTime(rows.meta.syncedAt)}` : ''}{selected.size ? ` · ${selected.size} picked` : ''}</span>}
      />
      {rows && rows.meta.pages > 1 && <Pagination page={rows.meta.page} pages={rows.meta.pages} total={rows.meta.total} onPage={setPage} />}

      {open && <ContactSheet id={open} onClose={() => { setOpen(null); setParams((p) => { p.delete('contact'); return p }) }} onMessage={(c) => setSend({ contactIds: [c.id], label: c.name })} />}
      {send && <NewCampaign audience={send} onClose={() => setSend(null)} />}
      {consent && <ConsentDialog audience={consent} onClose={() => setConsent(null)} />}
      {saveGroup && <SaveGroup filters={filterBody(f)} label={describeFilters(f, o)} onClose={() => setSaveGroup(false)} onSaved={(id) => set({ groupId: id })} />}
    </div>
  )
}

function ListField({ label, value, list, onChange }: { label: string; value?: string; list?: string[]; onChange: (v: string | undefined) => void }) {
  const id = `outreach-${label.toLowerCase()}`
  return (
    <Field label={label} htmlFor={id}>
      <Input id={id} list={`${id}-list`} value={value || ''} placeholder="Any" onChange={(e) => onChange(e.target.value || undefined)} />
      <datalist id={`${id}-list`}>{list?.map((x) => <option key={x} value={x} />)}</datalist>
    </Field>
  )
}

function SaveGroup({ filters, label, onClose, onSaved }: { filters: Record<string, unknown>; label: string; onClose: () => void; onSaved: (id: string) => void }) {
  const qc = useQueryClient()
  const [name, setName] = useState('')
  const m = useMutation({
    mutationFn: () => post<{ id: string }>('/outreach/groups', { name, filters }),
    onSuccess: (g) => { toast.success('Group saved'); qc.invalidateQueries({ queryKey: ['outreach', 'groups'] }); onSaved(g.id); onClose() },
    onError: (e) => errMsg(e),
  })
  return (
    <Dialog open onOpenChange={(v) => !v && onClose()} title="Save as a group" description={label}
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button onClick={() => m.mutate()} loading={m.isPending} disabled={name.trim().length < 2}>Save group</Button></>}>
      <Field label="Group name" hint="The group keeps these filters: people who match them later are in it too."><Input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Chennai camera buyers" /></Field>
    </Dialog>
  )
}

/** Consent for many at once (or one): which channels and purposes, the answer, and how it was given. */
function ConsentDialog({ audience, onClose }: { audience: Audience; onClose: () => void }) {
  const qc = useQueryClient()
  const [channels, setChannels] = useState<Channel[]>(['whatsapp', 'sms', 'email'])
  const [purposes, setPurposes] = useState<Purpose[]>(['promo'])
  const [value, setValue] = useState<'yes' | 'no' | 'clear'>('yes')
  const [how, setHow] = useState('')
  const toggle = <T,>(list: T[], v: T, on: boolean) => (on ? [...new Set([...list, v])] : list.filter((x) => x !== v))
  const m = useMutation({
    mutationFn: () => post<{ people: number }>('/outreach/contacts/consent', { channels, purposes, value: value === 'clear' ? null : value, how: how || undefined, audience }),
    onSuccess: (r) => { toast.success(`Recorded for ${r.people.toLocaleString('en-IN')} customers`); qc.invalidateQueries({ queryKey: ['outreach'] }); onClose() },
    onError: (e) => errMsg(e),
  })
  return (
    <Dialog open onOpenChange={(v) => !v && onClose()} title="Record consent" description={`For: ${audience.label}`}
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button onClick={() => m.mutate()} loading={m.isPending} disabled={!channels.length || !purposes.length || (value === 'yes' && how.trim().length < 3)}>Record</Button></>}>
      <div className="space-y-4">
        <Field label="Channels"><div className="flex flex-wrap gap-4">{CHANNELS.map((ch) => <Checkbox key={ch} checked={channels.includes(ch)} onChange={(on) => setChannels((l) => toggle(l, ch, on))} label={CHANNEL_LABEL[ch]} />)}</div></Field>
        <Field label="Messages"><div className="flex flex-wrap gap-4">{(['promo', 'service'] as Purpose[]).map((p) => <Checkbox key={p} checked={purposes.includes(p)} onChange={(on) => setPurposes((l) => toggle(l, p, on))} label={p === 'promo' ? 'Promotional (offers, festivals, invitations, new products)' : 'Service (follow-ups, maintenance, warranty)'} />)}</div></Field>
        <Field label="Their answer">
          <Select value={value} onChange={(e) => setValue(e.target.value as typeof value)}>
            <option value="yes">Agreed</option><option value="no">Said no</option><option value="clear">Not asked (clear the answer)</option>
          </Select>
        </Field>
        <Field label="How they gave it" hint={value === 'yes' ? 'Needed for an agreement: it is kept with who recorded it and when.' : 'Optional'}>
          <Input value={how} onChange={(e) => setHow(e.target.value)} placeholder="Signed the consent box at purchase · Asked on the phone, 30 Dec" />
        </Field>
        <p className="text-xs text-faint">WhatsApp and TRAI’s rules ask for the customer’s agreement before promotional messages. Record only what the customer really said.</p>
      </div>
    </Dialog>
  )
}

const ANSWER: Record<string, string> = { yes: 'Agreed', no: 'Said no', null: 'Not asked' }

function ContactSheet({ id, onClose, onMessage }: { id: string; onClose: () => void; onMessage: (c: ContactDetail) => void }) {
  const can = useCan()
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['outreach', 'contact', id], queryFn: () => get<ContactDetail>(`/outreach/contacts/${id}`) })
  const [edit, setEdit] = useState<{ kind: string; district: string; notes: string } | null>(null)
  const [followUp, setFollowUp] = useState(false)
  const [how, setHow] = useState('')
  const save = useMutation({
    mutationFn: () => patch<ContactDetail>(`/outreach/contacts/${id}`, { kind: edit!.kind || null, district: edit!.district || null, notes: edit!.notes || null }),
    onSuccess: () => { toast.success('Saved'); setEdit(null); qc.invalidateQueries({ queryKey: ['outreach'] }) },
    onError: (e) => errMsg(e),
  })
  const pref = useMutation({
    mutationFn: (b: { channel: Channel; purpose: Purpose; value: Answer }) => put<ContactDetail>(`/outreach/contacts/${id}/prefs`, { channels: [b.channel], purposes: [b.purpose], value: b.value, how: how || undefined }),
    onSuccess: () => { toast.success('Consent recorded'); qc.invalidateQueries({ queryKey: ['outreach'] }) },
    onError: (e) => errMsg(e),
  })
  const c = q.data
  return (
    <Sheet open onOpenChange={(v) => !v && onClose()} title={c?.name || 'Customer'} description={c ? [showPhone(c.phone), c.email, [c.city, c.state].filter(Boolean).join(', ')].filter(Boolean).join(' · ') : undefined}
      footer={c && (
        <div className="flex flex-wrap gap-2">
          {can('outreach.followup') && <Button variant="secondary" onClick={() => setFollowUp(true)}><CalendarPlus className="h-4 w-4" /> Add follow-up</Button>}
          {can('outreach.send') && <Button onClick={() => onMessage(c)}><Send className="h-4 w-4" /> Send a message</Button>}
        </div>
      )}>
      {q.error && <ErrorState error={q.error} />}
      {c && (
        <div className="space-y-5">
          {c.gone && <p className="rounded-xl bg-warn-d px-3 py-2 text-[13px] text-warn">This person is no longer in any customer record or sale. Their history is kept.</p>}
          <section className="grid gap-2 text-[13px] sm:grid-cols-2">
            <KV k="Customer of" v={c.sources.map((s) => (s === 'customer' ? 'the company' : 'a dealer')).join(' and ')} />
            <KV k="Dealer" v={c.dealers.map((d) => `${d.name}${d.distributor ? ` (distributor ${d.distributor.name})` : ''}`).join('; ') || '—'} />
            <KV k="WhatsApp" v={showPhone(c.whatsapp || c.phone) || '—'} />
            <KV k="Address" v={c.address || '—'} />
            {!edit ? (
              <>
                <KV k="Type" v={c.kind ? (c.kind === 'residential' ? 'Residential' : 'Commercial') : 'Not set'} />
                <KV k="District" v={c.district || '—'} />
                <div className="sm:col-span-2"><KV k="Notes" v={c.notes || '—'} /></div>
                {can('outreach.send') && <div className="sm:col-span-2"><Button size="sm" variant="ghost" onClick={() => setEdit({ kind: c.kind || '', district: c.district || '', notes: c.notes || '' })}>Edit type, district and notes</Button></div>}
              </>
            ) : (
              <div className="grid gap-3 sm:col-span-2 sm:grid-cols-2">
                <Field label="Type"><Select value={edit.kind} onChange={(e) => setEdit({ ...edit, kind: e.target.value })}><option value="">Not set</option><option value="residential">Residential</option><option value="commercial">Commercial</option></Select></Field>
                <Field label="District"><Input value={edit.district} onChange={(e) => setEdit({ ...edit, district: e.target.value })} /></Field>
                <Field label="Notes" className="sm:col-span-2"><Textarea rows={2} value={edit.notes} onChange={(e) => setEdit({ ...edit, notes: e.target.value })} /></Field>
                <div className="flex gap-2 sm:col-span-2"><Button size="sm" onClick={() => save.mutate()} loading={save.isPending}>Save</Button><Button size="sm" variant="ghost" onClick={() => setEdit(null)}>Cancel</Button></div>
              </div>
            )}
          </section>

          <Panel title="Consent" pad>
            <table className="w-full text-[13px]">
              <thead><tr className="text-left text-xs text-faint"><th className="pb-1.5 font-bold">Channel</th><th className="pb-1.5 font-bold">Service messages</th><th className="pb-1.5 font-bold">Promotional messages</th></tr></thead>
              <tbody>
                {CHANNELS.map((ch) => (
                  <tr key={ch} className="border-t border-line">
                    <td className="py-1.5"><span className="inline-flex items-center gap-1.5"><ChannelIcon channel={ch} /> {CHANNEL_LABEL[ch]}</span></td>
                    {(['service', 'promo'] as Purpose[]).map((p) => (
                      <td key={p} className="py-1.5 pr-2">
                        {can('outreach.send') ? (
                          <Select aria-label={`${CHANNEL_LABEL[ch]} ${PURPOSE_LABEL[p]}`} className="h-8 text-xs" value={String(c.prefs[ch]?.[p] ?? '')} disabled={pref.isPending} onChange={(e) => pref.mutate({ channel: ch, purpose: p, value: (e.target.value || null) as Answer })}>
                            <option value="">{p === 'service' ? 'Not asked (sent)' : 'Not asked'}</option><option value="yes">Agreed</option><option value="no">Said no</option>
                          </Select>
                        ) : ANSWER[String(c.prefs[ch]?.[p] ?? null)]}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            {can('outreach.send') && <Field className="mt-3" label="How they said it (kept with the change)"><Input value={how} onChange={(e) => setHow(e.target.value)} placeholder="On the phone today" /></Field>}
            {c.consentLog.length > 0 && (
              <details className="mt-3 text-xs text-dim">
                <summary className="cursor-pointer font-bold">History ({c.consentLog.length})</summary>
                <ul className="mt-2 space-y-1">{c.consentLog.map((l, i) => <li key={i}>{fmtDateTime(l.at)} · {CHANNEL_LABEL[l.channel]} {PURPOSE_LABEL[l.purpose].toLowerCase()}: {ANSWER[String(l.value)]} · {l.source === 'page' ? 'by the customer on their page' : l.byName || 'staff'}{l.how ? ` · ${l.how}` : ''}</li>)}</ul>
              </details>
            )}
          </Panel>

          <Panel title={`Products (${c.productList.length})`} pad>
            {c.productList.length ? (
              <ul className="divide-y divide-line text-[13px]">
                {c.productList.map((p, i) => (
                  <li key={i} className="flex flex-wrap justify-between gap-2 py-1.5">
                    <span><b className="font-semibold">{p.name}</b>{p.serial && <span className="text-faint"> · {p.serial}</span>}{p.brand && <span className="text-faint"> · {p.brand}</span>}</span>
                    <span className="text-xs text-dim">{p.soldAt ? `Bought ${fmtDate(p.soldAt)}` : ''}{p.dealer ? ` from ${p.dealer}` : ''}{p.warrantyEndsAt ? ` · warranty to ${fmtDate(p.warrantyEndsAt)}` : ''}</span>
                  </li>
                ))}
              </ul>
            ) : <p className="text-[13px] text-faint">No products recorded (they come from dealers’ sales with serials).</p>}
          </Panel>

          {c.serviceJobs.length > 0 && (
            <Panel title="Service jobs" pad>
              <ul className="divide-y divide-line text-[13px]">{c.serviceJobs.map((s) => <li key={s.id} className="flex justify-between gap-2 py-1.5"><span>#{s.ticketNo} {s.product || s.issueType || ''}</span><span className="text-xs text-dim">{s.status} · {fmtDate(s.at)}</span></li>)}</ul>
            </Panel>
          )}

          <Panel title="Messages" pad>
            {c.messages.length ? (
              <ul className="divide-y divide-line text-[13px]">
                {c.messages.map((m) => (
                  <li key={m.id} className="py-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <ChannelIcon channel={m.channel} />
                      <span className="font-semibold">{m.campaign?.name || (m.followUpId ? 'Follow-up message' : 'Message')}</span>
                      <Badge tone={MSG_TONE[m.status]}>{m.delivery === 'read' ? 'Read' : m.delivery === 'delivered' ? 'Delivered' : MSG_LABEL[m.status]}</Badge>
                      <span className="ml-auto text-xs text-faint">{fmtDateTime(m.sentAt || m.createdAt)}</span>
                    </div>
                    {m.skip && <p className="text-xs text-warn">{SKIP_LABEL[m.skip] || m.skip}</p>}
                    {m.error && <p className="text-xs text-bad">{m.error}</p>}
                    {m.body && <p className="mt-1 line-clamp-2 whitespace-pre-line text-xs text-dim">{m.subject ? `${m.subject} — ` : ''}{m.body}</p>}
                  </li>
                ))}
              </ul>
            ) : <p className="text-[13px] text-faint">No messages yet.</p>}
          </Panel>

          {(c.replies.length > 0 || c.followUps.length > 0) && (
            <div className="grid gap-4 sm:grid-cols-2">
              <Panel title="Replies" pad>
                {c.replies.length ? <ul className="space-y-1 text-[13px]">{c.replies.map((r) => <li key={r.id}>{fmtDate(r.at)} · {r.kind === 'rsvp' ? `Invitation: ${r.answer?.replace('_', ' ')}${r.guests ? ` (${r.guests})` : ''}` : r.kind === 'enquiry' ? `Enquiry: ${r.text}` : `Stopped ${r.scope === 'all' ? 'all' : 'promotional'} messages on ${(r.channels || []).join(', ')}`}</li>)}</ul> : <p className="text-[13px] text-faint">None</p>}
              </Panel>
              <Panel title="Follow-ups" pad>
                {c.followUps.length ? <ul className="space-y-1 text-[13px]">{c.followUps.map((x) => <li key={x.id}>{x.dueOn} · {x.title || FOLLOWUP_LABEL[x.kind as 'custom']} · {x.status}{x.outcome ? ` (${x.outcome.replace('_', ' ')})` : ''}</li>)}</ul> : <p className="text-[13px] text-faint">None</p>}
              </Panel>
            </div>
          )}
        </div>
      )}
      {followUp && c && <AddFollowUp contact={{ id: c.id, name: c.name }} onClose={() => setFollowUp(false)} />}
    </Sheet>
  )
}
