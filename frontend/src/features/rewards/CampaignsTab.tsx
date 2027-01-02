import { useState } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Pencil, Plus, Square, Users } from 'lucide-react'
import { get, patch, post, qs } from '@/lib/api'
import { fmtDate } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input, Segmented, Select, Textarea } from '@/components/ui/form'
import { Dialog, useConfirm } from '@/components/ui/dialog'
import { Badge, Empty, ErrorState, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'
import { errMsg } from '../shared'
import { PartnerPick, ProductsPick, ScopeFields, scopeBody, scopeForm, scopeLine, scopeReady, todayIst, useDebounced, type ScopeForm } from './kit'
import { STATE_TONE, WHO_LABEL, pts, type Campaign, type Stage, type Who } from './types'

const LIMIT = 20
type Filter = 'active' | 'upcoming' | 'ended' | 'all'
const STATE_LABEL = { active: 'Running', upcoming: 'Upcoming', ended: 'Ended', stopped: 'Stopped' } as const

// What narrows a campaign's partners, and what they were told (rewards/audience.js and announce.js on the server). Money is paise.
type Named = { id: string; name: string }
type Narrowed = { states: string[]; cities: string[]; tiers: { key: string; name: string }[]; boughtMin: number | null; boughtDays: number | null; soldMin: number | null; soldDays: number | null; products: Named[]; brands: string[]; productDays: number | null }
type Audience = { reaches: number | null; fixedAt: string | null; announcedAt: string | null; told: number; noLogin: number; email: { sent: number; failed: number; notSetUp: number; waiting: number } | null }
type Row = Campaign & { filters: Narrowed | null; alsoEmail: boolean; audience: Audience }
type Preview = { count: number; distributors: number; dealers: number; partners: { id: string; name: string; kind: Stage }[]; mail: { ready: boolean; reason: string | null } }
type Options = { states: string[]; cities: string[]; brands: string[]; tiers: { key: string; name: string }[] }
type EmailState = 'pending' | 'sending' | 'sent' | 'failed' | 'not_set_up'
type Recipients = { preview: boolean; fixedAt: string | null; alsoEmail: boolean; total: number; items: { id: string; name: string; kind: Stage; told: number | null; email: EmailState | null; emailNote: string }[] }

const EMAIL: Record<EmailState, { label: string; tone: 'ok' | 'bad' | 'warn' | 'info' }> = {
  sent: { label: 'Email sent', tone: 'ok' }, failed: { label: 'Email failed', tone: 'bad' }, not_set_up: { label: 'Email not set up', tone: 'warn' },
  pending: { label: 'Email sending', tone: 'info' }, sending: { label: 'Email sending', tone: 'info' },
}
const rupees = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN')}`
const partnersText = (n: number) => `${n.toLocaleString('en-IN')} partner${n === 1 ? '' : 's'}`

const whoText = (c: Campaign) =>
  c.who === 'distributor' ? `Distributor ${c.partner?.name || '—'}` : c.who === 'dealers_of' ? `Dealers of ${c.partner?.name || '—'}` : c.who === 'partners' ? c.partners.map((p) => p.name).join(', ') : WHO_LABEL[c.who]

const narrowedText = (f: Narrowed) => [
  f.states.join(', '),
  f.cities.join(', '),
  f.tiers.length ? `${f.tiers.map((t) => t.name).join(' or ')} members` : '',
  f.boughtMin ? `bought ${rupees(f.boughtMin)} or more in ${f.boughtDays} days` : '',
  f.soldMin ? `sold ${rupees(f.soldMin)} or more in ${f.soldDays} days` : '',
  f.products.length || f.brands.length ? `bought ${[...f.brands, ...f.products.map((p) => p.name)].join(' or ')} in ${f.productDays} days` : '',
].filter(Boolean).join(' · ')

function audienceText(c: Row) {
  const a = c.audience
  if (a.reaches === null) return c.state === 'upcoming' ? `Its partners are chosen on ${fmtDate(c.from)}` : c.state === 'active' ? 'Its partners are being chosen' : 'It never started, so no partners were chosen'
  const parts = [`Reaches ${partnersText(a.reaches)}`]
  if (a.announcedAt) parts.push(`told ${a.told} in the app${a.noLogin ? ` (${a.noLogin} without a login)` : ''}`)
  if (a.announcedAt && a.email) parts.push(`email: ${a.email.sent} sent, ${a.email.failed} failed, ${a.email.notSetUp} not set up${a.email.waiting ? `, ${a.email.waiting} sending` : ''}`)
  return parts.join(' · ')
}

/**
 * Campaigns for a period: a multiplier on the base points (festival double points) or bonus points
 * a unit, for everyone, one kind, one distributor, a distributor's dealers or chosen partners, and
 * narrowed (if wished) by place, tier, what they bought or sold. Partners are told in the app when it
 * starts, and by email if asked. Before it starts everything can change; once running, only its name,
 * description and end date.
 */
export default function CampaignsTab() {
  const can = useCan()
  const qc = useQueryClient()
  const confirm = useConfirm()
  const [state, setState] = useState<Filter>('active')
  const [page, setPage] = useState(1)
  const [edit, setEdit] = useState<Row | 'new' | null>(null)
  const [show, setShow] = useState<Row | null>(null)
  const list = useQuery({
    queryKey: ['rewards', 'campaigns', state, page],
    queryFn: () => get<{ items: Row[]; total: number }>(`/rewards/campaigns${qs({ state, page, limit: LIMIT })}`),
    placeholderData: keepPreviousData,
  })
  const stop = useMutation({
    mutationFn: (id: string) => post<Campaign>(`/rewards/campaigns/${id}/stop`),
    onSuccess: (c) => { toast.success(`${c.name} stopped`); qc.invalidateQueries({ queryKey: ['rewards', 'campaigns'] }) },
    onError: (e) => errMsg(e),
  })
  const manage = can('rewards.manage')
  return (
    <Panel title="Campaigns" actions={manage && <Button size="sm" onClick={() => setEdit('new')}><Plus className="h-4 w-4" /> New campaign</Button>}>
      <Segmented label="Campaigns" className="mb-3" value={state} onChange={(s) => { setState(s); setPage(1) }} options={[{ value: 'active', label: 'Running' }, { value: 'upcoming', label: 'Upcoming' }, { value: 'ended', label: 'Ended' }, { value: 'all', label: 'All' }]} />
      {list.error ? <ErrorState error={list.error} onRetry={() => list.refetch()} /> : !list.data ? <SkeletonRows /> : !list.data.items.length ? (
        <Empty title={state === 'all' ? 'No campaigns yet' : `No ${STATE_LABEL[state].toLowerCase()} campaigns`}>Festival double points or bonus points on a new product, for a period.</Empty>
      ) : (
        <>
          <ul className="divide-y divide-line rounded-xl border border-line">
            {list.data.items.map((c) => (
              <li key={c.id} className="flex flex-wrap items-start gap-3 px-3 py-3">
                {/* A basis, so the buttons drop under the words on a phone instead of squeezing them to a letter a line. */}
                <div className="min-w-0 flex-1 basis-56">
                  <div className="flex flex-wrap items-center gap-2">
                    <b className="text-[14px]">{c.name}</b>
                    <Badge tone={STATE_TONE[c.state]}>{STATE_LABEL[c.state]}</Badge>
                    <Badge tone="accent">{c.kind === 'multiplier' ? `×${c.multiplier} points` : `+${pts(c.points)} a unit`}</Badge>
                  </div>
                  {c.description && <p className="mt-0.5 text-[13px] text-dim">{c.description}</p>}
                  <p className="mt-0.5 text-xs text-dim">{scopeLine(c)} · {whoText(c)}</p>
                  {c.filters && <p className="text-xs text-dim">Only: {narrowedText(c.filters)}</p>}
                  <p className="text-xs text-faint">
                    {fmtDate(c.from)} to {fmtDate(c.to)}
                    {c.stoppedAt ? ` · stopped ${fmtDate(c.stoppedAt)}${c.stoppedByName ? ` by ${c.stoppedByName}` : ''}` : ''}
                    {` · ${c.kind === 'multiplier' ? 'multiplied' : 'gave'} ${pts(c.earned.points)} points on ${c.earned.units.toLocaleString('en-IN')} units to ${c.earned.partners} partner${c.earned.partners === 1 ? '' : 's'}`}
                  </p>
                  <p className="text-xs text-faint">{audienceText(c)}</p>
                </div>
                <div className="flex flex-wrap gap-1">
                  <Button size="sm" variant="ghost" onClick={() => setShow(c)}><Users className="h-4 w-4" /> Partners</Button>
                  {manage && (c.state === 'active' || c.state === 'upcoming') && (
                    <>
                      <Button size="sm" variant="ghost" onClick={() => setEdit(c)}><Pencil className="h-4 w-4" /> Edit</Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        loading={stop.isPending && stop.variables === c.id}
                        onClick={async () => { if ((await confirm({ title: `Stop ${c.name}?`, body: 'Sales dispatched from now on get none of its points. Points it already gave stay.', confirm: 'Stop campaign', danger: true })).ok) stop.mutate(c.id) }}
                      >
                        <Square className="h-4 w-4" /> Stop
                      </Button>
                    </>
                  )}
                </div>
              </li>
            ))}
          </ul>
          <Pagination page={page} pages={Math.max(1, Math.ceil(list.data.total / LIMIT))} total={list.data.total} onPage={setPage} />
        </>
      )}
      {edit && <CampaignForm c={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
      {show && <RecipientsDialog c={show} onClose={() => setShow(null)} />}
    </Panel>
  )
}

/** Who a campaign reaches, and what each was told in the app and by email. */
function RecipientsDialog({ c, onClose }: { c: Row; onClose: () => void }) {
  const q = useQuery({
    queryKey: ['rewards', 'campaigns', 'recipients', c.id],
    queryFn: () => get<Recipients>(`/rewards/campaigns/${c.id}/recipients`),
    // While emails are going out, look again.
    refetchInterval: (x) => (x.state.data?.items.some((p) => p.email === 'pending' || p.email === 'sending') ? 3000 : false),
  })
  const d = q.data
  // A narrowed campaign has no list until it starts; one stopped or over before then never gets one.
  const noList = c.state === 'upcoming' ? `Its list is chosen on ${fmtDate(c.from)}.` : c.state === 'active' ? 'Its list is being chosen.' : 'It never started, so no list was chosen.'
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Partners of ${c.name}`}
      description={d?.preview ? `The partners it would reach today. ${noList}` : d ? partnersText(d.total) : undefined}
      className="max-w-2xl"
      footer={<Button variant="secondary" onClick={onClose}>Close</Button>}
    >
      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : !d ? <SkeletonRows /> : !d.items.length ? <Empty title="No partners">No distributor or dealer matches this campaign.</Empty> : (
        <ul className="divide-y divide-line rounded-xl border border-line">
          {d.items.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
              <div className="min-w-0 flex-1">
                <p className="truncate text-[13px] font-semibold">{p.name}</p>
                <p className="text-xs capitalize text-faint">{p.kind}</p>
                {p.email && p.email !== 'sent' && p.emailNote && <p className="text-xs text-dim">{p.emailNote}</p>}
              </div>
              {!d.preview && <Badge tone={p.told ? 'ok' : 'neutral'}>{p.told ? 'Told in the app' : p.told === 0 ? 'No login to tell' : 'Not told'}</Badge>}
              {p.email && <Badge tone={EMAIL[p.email].tone}>{EMAIL[p.email].label}</Badge>}
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  )
}

type NarrowForm = { states: string[]; cities: string[]; tiers: string[]; brands: string[]; products: Named[]; boughtMin: string; boughtDays: string; soldMin: string; soldDays: string; productDays: string }
const narrowForm = (f?: Narrowed | null): NarrowForm => ({
  states: f?.states || [], cities: f?.cities || [], tiers: (f?.tiers || []).map((t) => t.key), brands: f?.brands || [], products: f?.products || [],
  boughtMin: f?.boughtMin ? String(f.boughtMin / 100) : '', boughtDays: String(f?.boughtDays || 90),
  soldMin: f?.soldMin ? String(f.soldMin / 100) : '', soldDays: String(f?.soldDays || 90), productDays: String(f?.productDays || 365),
})
const days = (v: string, normal: number) => Math.min(3650, Math.max(1, Math.floor(Number(v)) || normal))
/** The filters to send (rupees); null when nothing narrows. */
function narrowBody(f: NarrowForm) {
  const boughtMin = Number(f.boughtMin) > 0 ? Number(f.boughtMin) : null
  const soldMin = Number(f.soldMin) > 0 ? Number(f.soldMin) : null
  if (!f.states.length && !f.cities.length && !f.tiers.length && !f.brands.length && !f.products.length && !boughtMin && !soldMin) return null
  return {
    states: f.states, cities: f.cities, tiers: f.tiers, brands: f.brands, productIds: f.products.map((p) => p.id),
    boughtMin, boughtDays: days(f.boughtDays, 90), soldMin, soldDays: days(f.soldDays, 90), productDays: days(f.productDays, 365),
  }
}

/** Several of a short list, as buttons that stay pressed. */
function Chips({ label, options, value, onChange, empty }: { label: string; options: { value: string; label: string }[]; value: string[]; onChange: (v: string[]) => void; empty: string }) {
  return (
    <Field label={label}>
      {!options.length ? <p className="text-xs text-faint">{empty}</p> : (
        <div className="flex max-h-28 flex-wrap gap-1.5 overflow-y-auto" role="group" aria-label={label}>
          {options.map((o) => {
            const on = value.includes(o.value)
            return (
              <button
                key={o.value}
                type="button"
                aria-pressed={on}
                onClick={() => onChange(on ? value.filter((x) => x !== o.value) : [...value, o.value])}
                className="min-h-9 rounded-lg border border-line px-2.5 py-1 text-xs font-bold text-dim transition sm:min-h-0 hover:border-accent hover:text-accent aria-pressed:border-accent aria-pressed:bg-tint aria-pressed:text-accent"
              >
                {o.label}
              </button>
            )
          })}
        </div>
      )}
    </Field>
  )
}

/** "Only partners who…": place, tier, what they bought or sold, and the products or brands they bought. */
function NarrowFields({ f, set }: { f: NarrowForm; set: (p: Partial<NarrowForm>) => void }) {
  const o = useQuery({ queryKey: ['rewards', 'campaigns', 'audience-options'], queryFn: () => get<Options>('/rewards/campaigns/audience/options') })
  if (o.error) return <ErrorState error={o.error} onRetry={() => o.refetch()} />
  if (!o.data) return <SkeletonRows />
  // A choice already made stays on screen, to be unpicked, even when no partner or product has it any more.
  const choices = (have: string[], chosen: string[]) => [...new Set([...have, ...chosen])].map((x) => ({ value: x, label: x }))
  const amount =(label: string, min: 'boughtMin' | 'soldMin', d: 'boughtDays' | 'soldDays') => (
    <div className="flex flex-wrap items-end gap-3">
      <Field label={`${label} at least (₹, before GST)`} className="w-56"><Input type="number" min={0} value={f[min]} onChange={(e) => set({ [min]: e.target.value })} placeholder="Any amount" /></Field>
      <Field label={`${label}: in the last (days)`} className="w-48"><Input type="number" min={1} max={3650} value={f[d]} onChange={(e) => set({ [d]: e.target.value })} /></Field>
    </div>
  )
  return (
    <div className="grid gap-3 rounded-xl border border-line p-3">
      <p className="text-xs text-faint">Only partners who match every line you fill in. State and city come from the partner’s customer record.</p>
      <Chips label="State" options={choices(o.data.states, f.states)} value={f.states} onChange={(states) => set({ states })} empty="No partner’s record has a state yet." />
      <Chips label="City" options={choices(o.data.cities, f.cities)} value={f.cities} onChange={(cities) => set({ cities })} empty="No partner’s record has a city yet." />
      <Chips label="Membership tier" options={o.data.tiers.map((t) => ({ value: t.key, label: t.name }))} value={f.tiers} onChange={(tiers) => set({ tiers })} empty="No tiers set up." />
      {amount('Bought', 'boughtMin', 'boughtDays')}
      {amount('Sold', 'soldMin', 'soldDays')}
      <Chips label="Bought these brands" options={choices(o.data.brands, f.brands)} value={f.brands} onChange={(brands) => set({ brands })} empty="No product has a brand yet." />
      <ProductsPick label="Bought these products" value={f.products} onChange={(products) => set({ products })} />
      {(f.brands.length > 0 || f.products.length > 0) && (
        <Field label="Brands and products: in the last (days)" className="w-56"><Input type="number" min={1} max={3650} value={f.productDays} onChange={(e) => set({ productDays: e.target.value })} /></Field>
      )}
    </div>
  )
}

function CampaignForm({ c, onClose }: { c: Row | null; onClose: () => void }) {
  const qc = useQueryClient()
  const today = todayIst()
  // A running campaign changes only its name, description and end date.
  const locked = c?.state === 'active'
  const [f, setF] = useState(() => ({
    name: c?.name || '',
    description: c?.description || '',
    kind: c?.kind || ('multiplier' as 'multiplier' | 'bonus'),
    multiplier: String(c?.multiplier || 2),
    points: String(c?.points || ''),
    who: c?.who || ('all' as Who),
    partner: c?.partner ? [c.partner] : ([] as Named[]),
    partners: c?.partners || ([] as Named[]),
    from: c?.from || today,
    to: c?.to || '',
    alsoEmail: c?.alsoEmail || false,
  }))
  const [sc, setSc] = useState<ScopeForm>(() => scopeForm(c || undefined))
  const [nf, setNf] = useState<NarrowForm>(() => narrowForm(c?.filters))
  const [narrow, setNarrow] = useState(!!c?.filters)
  const set = (p: Partial<typeof f>) => setF((x) => ({ ...x, ...p }))
  const needsOne = f.who === 'distributor' || f.who === 'dealers_of'
  const whoReady = (!needsOne || f.partner.length === 1) && (f.who !== 'partners' || f.partners.length > 0)
  const amountOk = f.kind === 'multiplier' ? Number(f.multiplier) >= 1.1 && Number(f.multiplier) <= 10 : Number(f.points) >= 1
  const datesOk = !!f.from && !!f.to && f.from <= f.to && (!locked || f.to >= today)
  const ok = f.name.trim().length >= 2 && datesOk && (locked || (amountOk && scopeReady(sc) && whoReady))
  const filters = narrowBody(nf)
  const draft = { who: f.who, partnerId: needsOne ? f.partner[0]?.id || null : null, partnerIds: f.who === 'partners' ? f.partners.map((p) => p.id) : [], filters }
  // The count follows the form a moment after it stops changing.
  const asked = useDebounced(JSON.stringify(draft), 400)
  const preview = useQuery({
    queryKey: ['rewards', 'campaigns', 'audience', asked],
    queryFn: () => post<Preview>('/rewards/campaigns/audience', JSON.parse(asked)),
    enabled: !locked && whoReady,
    placeholderData: keepPreviousData,
  })
  const p = preview.data
  const m = useMutation({
    mutationFn: () => {
      const body = locked
        ? { name: f.name.trim(), description: f.description.trim(), to: f.to }
        : {
            name: f.name.trim(), description: f.description.trim(), kind: f.kind,
            ...(f.kind === 'multiplier' ? { multiplier: Number(f.multiplier) } : { points: Math.floor(Number(f.points)) }),
            ...draft, alsoEmail: f.alsoEmail,
            from: f.from, to: f.to, ...scopeBody(sc),
          }
      return c ? patch<Row>(`/rewards/campaigns/${c.id}`, body) : post<Row>('/rewards/campaigns', body)
    },
    onSuccess: () => {
      toast.success(c ? 'Campaign saved' : 'Campaign added')
      qc.invalidateQueries({ queryKey: ['rewards', 'campaigns'] })
      onClose()
    },
    onError: (e) => errMsg(e),
  })
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={c ? `Edit ${c.name}` : 'New campaign'}
      description={locked ? 'It is running: only its name, description and end date can change.' : 'Points are worked out when a sale is dispatched, by the campaigns running that day.'}
      className="max-w-2xl"
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button onClick={() => m.mutate()} loading={m.isPending} disabled={!ok}>{c ? 'Save' : 'Add campaign'}</Button></>}
    >
      <div className="grid gap-3">
        <Field label="Name"><Input value={f.name} onChange={(e) => set({ name: e.target.value })} maxLength={120} placeholder="Diwali double points" /></Field>
        <Field label="Description (partners see it)"><Textarea value={f.description} onChange={(e) => set({ description: e.target.value })} maxLength={1000} rows={2} /></Field>
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Gives">
            <Segmented label="Gives" value={f.kind} onChange={(kind) => !locked && set({ kind })} options={[{ value: 'multiplier', label: 'Multiplied points', disabled: locked }, { value: 'bonus', label: 'Bonus a unit', disabled: locked }]} />
          </Field>
          {f.kind === 'multiplier'
            ? <Field label="Multiplier" className="w-32" hint="1.1 to 10"><Input type="number" step="0.1" min={1.1} max={10} value={f.multiplier} onChange={(e) => set({ multiplier: e.target.value })} disabled={locked} /></Field>
            : <Field label="Points a unit" className="w-32"><Input type="number" min={1} value={f.points} onChange={(e) => set({ points: e.target.value })} disabled={locked} /></Field>}
        </div>
        <Field label="For">
          <Select value={f.who} onChange={(e) => set({ who: e.target.value as Who })} disabled={locked}>
            {(Object.keys(WHO_LABEL) as Who[]).map((w) => <option key={w} value={w}>{WHO_LABEL[w]}</option>)}
          </Select>
        </Field>
        {needsOne && !locked && <PartnerPick label="Distributor" kind="distributor" value={f.partner} onChange={(partner) => set({ partner })} />}
        {f.who === 'partners' && !locked && <PartnerPick label="Partners" multi value={f.partners} onChange={(partners) => set({ partners })} />}
        {!locked && (
          <>
            <Checkbox checked={narrow} onChange={(on) => { setNarrow(on); if (!on) setNf(narrowForm()) }} label="Narrow it: by place, tier, or what they bought or sold" />
            {narrow && <NarrowFields f={nf} set={(x) => setNf((old) => ({ ...old, ...x }))} />}
            <div role="status" aria-live="polite" className="rounded-xl bg-s2 px-3 py-2">
              {!whoReady ? <p className="text-[13px] text-dim">Choose {needsOne ? 'the distributor' : 'the partners'} to see who it reaches.</p>
                : preview.error ? <p className="text-[13px] font-semibold text-bad">{(preview.error as Error).message}</p>
                : !p ? <p className="text-[13px] text-dim">Counting…</p> : (
                  <>
                    <p className="text-[13px] font-bold">This reaches {partnersText(p.count)} ({p.distributors} distributor{p.distributors === 1 ? '' : 's'}, {p.dealers} dealer{p.dealers === 1 ? '' : 's'})</p>
                    {p.count > 0 && <p className="text-xs text-dim">{p.partners.slice(0, 5).map((x) => x.name).join(', ')}{p.count > 5 ? ` and ${p.count - 5} more` : ''}</p>}
                    {filters && <p className="text-xs text-faint">{f.from > today ? `Worked out again on ${fmtDate(f.from)}, when it starts.` : 'This list is kept as it is once the campaign is added.'}</p>}
                  </>
                )}
            </div>
          </>
        )}
        {locked && c?.filters && <p className="text-xs text-dim">Only: {narrowedText(c.filters)}</p>}
        <ScopeFields f={sc} set={(x) => setSc((old) => ({ ...old, ...x }))} disabled={locked} />
        <div className="flex flex-wrap items-end gap-3">
          <Field label="From" className="w-44"><Input type="date" value={f.from} onChange={(e) => set({ from: e.target.value })} disabled={locked} /></Field>
          <Field label="To" className="w-44" error={f.from && f.to && f.from > f.to ? 'Before the start' : locked && f.to && f.to < today ? 'In the past: stop it instead' : undefined}>
            <Input type="date" value={f.to} min={locked ? today : f.from} onChange={(e) => set({ to: e.target.value })} />
          </Field>
        </div>
        {!locked && (
          <div>
            <Checkbox checked={f.alsoEmail} onChange={(alsoEmail) => set({ alsoEmail })} label="Also email them when it starts" />
            <p className="mt-1 text-xs text-faint">
              {f.alsoEmail && p && !p.mail.ready ? `${p.mail.reason}: they are still told in the app, and each email shows as not set up.` : 'They are always told in the app. Email goes through your organisation mail.'}
            </p>
          </div>
        )}
      </div>
    </Dialog>
  )
}
