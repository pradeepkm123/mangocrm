import { useState } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Pencil, Plus, Square } from 'lucide-react'
import { get, patch, post, qs } from '@/lib/api'
import { fmtDate } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Field, Input, Segmented, Select, Textarea } from '@/components/ui/form'
import { Dialog, useConfirm } from '@/components/ui/dialog'
import { Badge, Empty, ErrorState, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'
import { errMsg } from '../shared'
import { PartnerPick, ScopeFields, scopeBody, scopeForm, scopeLine, scopeReady, todayIst, type ScopeForm } from './kit'
import { STATE_TONE, WHO_LABEL, pts, type Campaign, type Who } from './types'

const LIMIT = 20
type Filter = 'active' | 'upcoming' | 'ended' | 'all'
const STATE_LABEL = { active: 'Running', upcoming: 'Upcoming', ended: 'Ended', stopped: 'Stopped' } as const

const whoText = (c: Campaign) =>
  c.who === 'distributor' ? `Distributor ${c.partner?.name || '—'}` : c.who === 'dealers_of' ? `Dealers of ${c.partner?.name || '—'}` : c.who === 'partners' ? c.partners.map((p) => p.name).join(', ') : WHO_LABEL[c.who]

/**
 * Campaigns for a period: a multiplier on the base points (festival double points) or bonus points
 * a unit, for everyone, one kind, one distributor, a distributor's dealers or chosen partners.
 * Before it starts everything can change; once running, only its name, description and end date.
 */
export default function CampaignsTab() {
  const can = useCan()
  const qc = useQueryClient()
  const confirm = useConfirm()
  const [state, setState] = useState<Filter>('active')
  const [page, setPage] = useState(1)
  const [edit, setEdit] = useState<Campaign | 'new' | null>(null)
  const list = useQuery({
    queryKey: ['rewards', 'campaigns', state, page],
    queryFn: () => get<{ items: Campaign[]; total: number }>(`/rewards/campaigns${qs({ state, page, limit: LIMIT })}`),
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
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <b className="text-[14px]">{c.name}</b>
                    <Badge tone={STATE_TONE[c.state]}>{STATE_LABEL[c.state]}</Badge>
                    <Badge tone="accent">{c.kind === 'multiplier' ? `×${c.multiplier} points` : `+${pts(c.points)} a unit`}</Badge>
                  </div>
                  {c.description && <p className="mt-0.5 text-[13px] text-dim">{c.description}</p>}
                  <p className="mt-0.5 text-xs text-dim">{scopeLine(c)} · {whoText(c)}</p>
                  <p className="text-xs text-faint">
                    {fmtDate(c.from)} to {fmtDate(c.to)}
                    {c.stoppedAt ? ` · stopped ${fmtDate(c.stoppedAt)}${c.stoppedByName ? ` by ${c.stoppedByName}` : ''}` : ''}
                    {` · ${c.kind === 'multiplier' ? 'multiplied' : 'gave'} ${pts(c.earned.points)} points on ${c.earned.units.toLocaleString('en-IN')} units to ${c.earned.partners} partner${c.earned.partners === 1 ? '' : 's'}`}
                  </p>
                </div>
                {manage && (c.state === 'active' || c.state === 'upcoming') && (
                  <div className="flex gap-1">
                    <Button size="sm" variant="ghost" onClick={() => setEdit(c)}><Pencil className="h-4 w-4" /> Edit</Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      loading={stop.isPending && stop.variables === c.id}
                      onClick={async () => { if ((await confirm({ title: `Stop ${c.name}?`, body: 'Sales dispatched from now on get none of its points. Points it already gave stay.', confirm: 'Stop campaign', danger: true })).ok) stop.mutate(c.id) }}
                    >
                      <Square className="h-4 w-4" /> Stop
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
          <Pagination page={page} pages={Math.max(1, Math.ceil(list.data.total / LIMIT))} total={list.data.total} onPage={setPage} />
        </>
      )}
      {edit && <CampaignForm c={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
    </Panel>
  )
}

function CampaignForm({ c, onClose }: { c: Campaign | null; onClose: () => void }) {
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
    partner: c?.partner ? [c.partner] : ([] as { id: string; name: string }[]),
    partners: c?.partners || ([] as { id: string; name: string }[]),
    from: c?.from || today,
    to: c?.to || '',
  }))
  const [sc, setSc] = useState<ScopeForm>(() => scopeForm(c || undefined))
  const set = (p: Partial<typeof f>) => setF((x) => ({ ...x, ...p }))
  const needsOne = f.who === 'distributor' || f.who === 'dealers_of'
  const amountOk = f.kind === 'multiplier' ? Number(f.multiplier) >= 1.1 && Number(f.multiplier) <= 10 : Number(f.points) >= 1
  const datesOk = !!f.from && !!f.to && f.from <= f.to && (!locked || f.to >= today)
  const ok = f.name.trim().length >= 2 && datesOk && (locked || (amountOk && scopeReady(sc) && (!needsOne || f.partner.length === 1) && (f.who !== 'partners' || f.partners.length > 0)))
  const m = useMutation({
    mutationFn: () => {
      const body = locked
        ? { name: f.name.trim(), description: f.description.trim(), to: f.to }
        : {
            name: f.name.trim(), description: f.description.trim(), kind: f.kind,
            ...(f.kind === 'multiplier' ? { multiplier: Number(f.multiplier) } : { points: Math.floor(Number(f.points)) }),
            who: f.who, partnerId: needsOne ? f.partner[0]?.id : null, partnerIds: f.who === 'partners' ? f.partners.map((p) => p.id) : [],
            from: f.from, to: f.to, ...scopeBody(sc),
          }
      return c ? patch<Campaign>(`/rewards/campaigns/${c.id}`, body) : post<Campaign>('/rewards/campaigns', body)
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
        <ScopeFields f={sc} set={(p) => setSc((x) => ({ ...x, ...p }))} disabled={locked} />
        <div className="flex flex-wrap items-end gap-3">
          <Field label="From" className="w-44"><Input type="date" value={f.from} onChange={(e) => set({ from: e.target.value })} disabled={locked} /></Field>
          <Field label="To" className="w-44" error={f.from && f.to && f.from > f.to ? 'Before the start' : locked && f.to && f.to < today ? 'In the past: stop it instead' : undefined}>
            <Input type="date" value={f.to} min={locked ? today : f.from} onChange={(e) => set({ to: e.target.value })} />
          </Field>
        </div>
      </div>
    </Dialog>
  )
}
