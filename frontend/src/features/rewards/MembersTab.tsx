import { useState } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Search } from 'lucide-react'
import { get, post, qs } from '@/lib/api'
import { fmtDate } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input, Segmented, Select, Textarea } from '@/components/ui/form'
import { Sheet } from '@/components/ui/dialog'
import { Badge, Empty, ErrorState, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'
import { errMsg } from '../shared'
import { Ledger, TierProgress } from './ledger'
import { useDebounced, useRewardSettings } from './kit'
import { pts, type Entry, type Member, type MemberDetail, type Stage } from './types'

const LIMIT = 25

/** Every distributor and dealer with its points and tier; one opens to its ledger. */
export default function MembersTab() {
  const s = useRewardSettings()
  const [q, setQ] = useState('')
  const dq = useDebounced(q)
  const [kind, setKind] = useState<'' | Stage>('')
  const [tier, setTier] = useState('')
  const [page, setPage] = useState(1)
  const [open, setOpen] = useState<string | null>(null)
  const list = useQuery({
    queryKey: ['rewards', 'members', dq, kind, tier, page],
    queryFn: () => get<{ items: Member[]; total: number }>(`/rewards/members${qs({ q: dq || undefined, kind: kind || undefined, tier: tier || undefined, page, limit: LIMIT })}`),
    placeholderData: keepPreviousData,
  })
  const pages = Math.max(1, Math.ceil((list.data?.total || 0) / LIMIT))
  return (
    <Panel>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="relative min-w-[220px] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" aria-hidden />
          <Input className="pl-9" value={q} onChange={(e) => { setQ(e.target.value); setPage(1) }} placeholder="Search by name or code" aria-label="Search members" />
        </div>
        <Segmented label="Kind" value={kind} onChange={(k) => { setKind(k); setPage(1) }} options={[{ value: '', label: 'All' }, { value: 'distributor', label: 'Distributors' }, { value: 'dealer', label: 'Dealers' }]} />
        <Select className="w-40" aria-label="Tier" value={tier} onChange={(e) => { setTier(e.target.value); setPage(1) }}>
          <option value="">Every tier</option>
          {(s.data?.tiers || []).map((t) => <option key={t.key} value={t.key}>{t.name}</option>)}
        </Select>
      </div>
      {list.error ? <ErrorState error={list.error} onRetry={() => list.refetch()} /> : !list.data ? <SkeletonRows /> : !list.data.items.length ? (
        <Empty title="No members found">Distributors and dealers of your network are members as soon as they are added.</Empty>
      ) : (
        <>
          <div className="overflow-x-auto rounded-xl border border-line">
            <table className="w-full min-w-[640px] text-[13px]">
              <thead className="bg-s2 text-left text-xs font-bold text-dim">
                <tr>
                  <th className="px-3 py-2">Partner</th>
                  <th className="px-3 py-2">Tier</th>
                  <th className="px-3 py-2 text-right">Available</th>
                  <th className="px-3 py-2 text-right">Waiting</th>
                  <th className="px-3 py-2 text-right">Earned in all</th>
                  <th className="px-3 py-2 text-right">Qualifying</th>
                </tr>
              </thead>
              <tbody>
                {list.data.items.map((m) => (
                  <tr key={m.id} className="cursor-pointer border-t border-line hover:bg-hover" onClick={() => setOpen(m.id)}>
                    <td className="px-3 py-2">
                      <button type="button" className="text-left font-bold hover:text-accent" onClick={(e) => { e.stopPropagation(); setOpen(m.id) }}>{m.name}</button>
                      <span className="block text-xs capitalize text-faint">{m.kind}{m.code ? ` · ${m.code}` : ''}{m.status !== 'active' ? ` · ${m.status}` : ''}</span>
                    </td>
                    <td className="px-3 py-2">{m.tier.name}{m.next && <span className="block text-xs text-faint">{pts(m.next.needed)} to {m.next.name}</span>}</td>
                    <td className="px-3 py-2 text-right font-bold tabular-nums">{pts(m.available)}</td>
                    <td className="px-3 py-2 text-right tabular-nums text-dim">{pts(m.waiting)}</td>
                    <td className="px-3 py-2 text-right tabular-nums text-dim">{pts(m.earned)}</td>
                    <td className="px-3 py-2 text-right tabular-nums text-dim">{pts(m.qualifying)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pagination page={page} pages={pages} total={list.data.total} onPage={setPage} />
        </>
      )}
      <MemberSheet id={open} onClose={() => setOpen(null)} />
    </Panel>
  )
}

function MemberSheet({ id, onClose }: { id: string | null; onClose: () => void }) {
  const can = useCan()
  const s = useRewardSettings()
  const [page, setPage] = useState(1)
  const m = useQuery({ queryKey: ['rewards', 'member', id], queryFn: () => get<MemberDetail>(`/rewards/members/${id}`), enabled: !!id })
  const ledger = useQuery({
    queryKey: ['rewards', 'ledger', 'member', id, page],
    queryFn: () => get<{ items: Entry[]; total: number }>(`/rewards/ledger${qs({ partnerId: id, page, limit: 20 })}`),
    enabled: !!id,
    placeholderData: keepPreviousData,
  })
  const v = m.data
  return (
    <Sheet open={!!id} onOpenChange={(o) => { if (!o) { onClose(); setPage(1) } }} title={v?.partner.name || 'Member'} description={v ? `${v.partner.kind === 'distributor' ? 'Distributor' : 'Dealer'}${v.partner.code ? ` · ${v.partner.code}` : ''}` : undefined}>
      {m.error ? <ErrorState error={m.error} onRetry={() => m.refetch()} /> : !v ? <SkeletonRows /> : (
        <div className="grid gap-4">
          <div className="grid grid-cols-3 gap-2">
            <Small label="Available" value={v.available} strong />
            <Small label="Waiting" value={v.waiting} />
            <Small label="Reserved" value={v.reserved} />
            <Small label="Earned in all" value={v.earned} />
            <Small label="Redeemed" value={v.redeemed} />
            <Small label="Taken back" value={v.takenBack} />
          </div>
          <div className="rounded-2xl border border-line p-3">
            <TierProgress s={v} basis={s.data?.tierBasis} />
            {v.tier.benefits.length > 0 && <ul className="mt-2 list-inside list-disc text-xs text-dim">{v.tier.benefits.map((b) => <li key={b}>{b}</li>)}</ul>}
          </div>
          {v.waitingSales.length > 0 && (
            <div>
              <p className="mb-1.5 text-[13px] font-bold">Waiting for payment</p>
              <ul className="divide-y divide-line rounded-xl border border-line text-[13px]">
                {v.waitingSales.map((w) => (
                  <li key={w.transferId} className="flex justify-between gap-2 px-3 py-2">
                    <span><b>{w.number}</b> <span className="text-xs text-faint">since {fmtDate(w.since)}</span></span>
                    <span className="tabular-nums">{pts(w.points)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {v.campaigns.length > 0 && (
            <div>
              <p className="mb-1.5 text-[13px] font-bold">Campaigns open to it</p>
              <ul className="grid gap-1.5 text-[13px]">
                {v.campaigns.map((c) => (
                  <li key={c.id} className="rounded-xl bg-s2/60 px-3 py-2">
                    <b>{c.name}</b> <Badge tone="accent">{c.kind === 'multiplier' ? `×${c.multiplier}` : `+${pts(c.points)} a unit`}</Badge>
                    <span className="block text-xs text-dim">On {c.on} · until {fmtDate(c.to)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {can('rewards.approve') && <Adjust id={v.partner.id} available={v.available} />}
          <div>
            <p className="mb-1.5 text-[13px] font-bold">Points history</p>
            {ledger.error ? <ErrorState error={ledger.error} onRetry={() => ledger.refetch()} /> : !ledger.data ? <SkeletonRows /> : ledger.data.items.length ? (
              <>
                <Ledger items={ledger.data.items} />
                <Pagination page={page} pages={Math.max(1, Math.ceil(ledger.data.total / 20))} total={ledger.data.total} onPage={setPage} />
              </>
            ) : <p className="text-[13px] text-dim">No points yet.</p>}
          </div>
        </div>
      )}
    </Sheet>
  )
}

function Small({ label, value, strong }: { label: string; value: number; strong?: boolean }) {
  return (
    <div className="rounded-xl bg-s2/60 px-3 py-2">
      <small className="block text-[11px] font-bold text-faint">{label}</small>
      <b className={strong ? 'text-[18px] tabular-nums' : 'text-[15px] tabular-nums'}>{pts(value)}</b>
    </div>
  )
}

/** Points by hand (rewards.approve): add or take, with the reason the partner sees. */
function Adjust({ id, available }: { id: string; available: number }) {
  const qc = useQueryClient()
  const [way, setWay] = useState<'add' | 'take'>('add')
  const [points, setPoints] = useState('')
  const [reason, setReason] = useState('')
  const [qualifying, setQualifying] = useState(false)
  const n = Math.floor(Number(points) || 0)
  const tooMany = way === 'take' && n > available
  const m = useMutation({
    mutationFn: () => post<Entry>(`/rewards/members/${id}/adjust`, { points: way === 'add' ? n : -n, reason: reason.trim(), qualifying }),
    onSuccess: () => {
      toast.success(way === 'add' ? `Added ${pts(n)} points` : `Took ${pts(n)} points`)
      setPoints(''); setReason(''); setQualifying(false)
      qc.invalidateQueries({ queryKey: ['rewards'] })
    },
    onError: (e) => errMsg(e),
  })
  return (
    <div className="rounded-2xl border border-line p-3">
      <p className="mb-2 text-[13px] font-bold">Points by hand</p>
      <div className="grid gap-2.5">
        <div className="flex flex-wrap items-end gap-2">
          <Segmented label="Add or take" value={way} onChange={setWay} options={[{ value: 'add', label: 'Add' }, { value: 'take', label: 'Take' }]} />
          <Field label="Points" className="w-32"><Input type="number" min={1} value={points} onChange={(e) => setPoints(e.target.value)} /></Field>
        </div>
        {tooMany && <p className="text-xs text-bad">Only {pts(available)} points are available to take.</p>}
        <Field label="Reason" hint="The partner sees this in its points history.">
          <Textarea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} rows={2} />
        </Field>
        <Checkbox checked={qualifying} onChange={setQualifying} label="Counts towards the tier as well" />
        <div>
          <Button onClick={() => m.mutate()} loading={m.isPending} disabled={n < 1 || reason.trim().length < 3 || tooMany}>{way === 'add' ? 'Add points' : 'Take points'}</Button>
        </div>
      </div>
    </div>
  )
}
