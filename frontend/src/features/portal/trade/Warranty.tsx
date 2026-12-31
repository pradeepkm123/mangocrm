import { useEffect, useState } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Search, ShieldPlus } from 'lucide-react'
import { get, post, qs } from '@/lib/api'
import { fmtDate, fmtDateTime } from '@/lib/utils'
import { useAuth } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Field, Input, Segmented, Textarea } from '@/components/ui/form'
import { Dialog, useConfirm } from '@/components/ui/dialog'
import { Badge, Empty, ErrorState, PageHeader, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'
import type { ClaimV } from '@/features/partners/trade'
import { Can, ClaimBadge, WarrantyBadge, WarrantyFacts, usePage, useTab, type List, type Warranty } from '../ui'
import { DealerCustomerRequests } from './CustomerRequests'

const fail = (e: unknown) => toast.error((e as Error).message)
const TABS = ['serial', 'claims', 'to_me', 'requests'] as const

type Event = { at: string; kind: string; by: string; other: string | null; ref: string; note: string }
type PortalSerial = {
  serial: string; name: string; status: string; warranty: Warranty; customer: { name: string; phone: string } | null; soldAt: string | null
  events: Event[]; claims: { id: string; number: string; state: string; outcome: string | null; createdAt: string }[]; canClaim: boolean
}

export const EVENT: Record<string, string> = {
  sent: 'Sent', received: 'Received', sold: 'Sold', returned: 'Returned', warranty_started: 'Warranty started', warranty_auto: 'Warranty started (grace ended)',
  claim: 'Warranty claim', claim_closed: 'Claim closed', replaced: 'Replaced',
  // Reported short when a shipment was received (J3), then credited by the seller.
  missing: 'Did not arrive (reported short)', written_off: 'Written off: credited as not delivered',
  // The company's own steps at a goods receipt and a stock audit (staff only: partners are never sent these).
  found: 'Found in a stock audit', lost: 'Not found in a stock audit',
  purchased: 'Received from the vendor', inspected: 'Passed inspection', quarantined: 'Damaged: in quarantine',
  vendor_claim: 'Damage claimed from the vendor', returned_to_vendor: 'Sent back to the vendor',
  // Before the company held it (staff only, worked out from the purchase order: never stored as events).
  ordered: 'Ordered from the vendor', vendor_confirmed: 'Order confirmed by the vendor', vendor_listed: 'Listed on the vendor\'s dispatch',
}
const STATUS: Record<string, string> = {
  in_your_stock: 'In your stock', sold_by_you: 'Sold by you', sending: 'Being sent by you', with_service: 'With the service desk', coming_to_you: 'On its way to you', passed_on: 'Passed on',
  missing: 'Did not arrive: reported short',
  // Found in the seller's stock before its shortage was decided: credited to you, never delivered (K3).
  credited: 'Did not arrive: found in the seller’s stock, credited to you',
}

/** The partner's warranty desk: look up a serial number, raise a claim, follow its claims. */
export function TradeWarranty() {
  const kind = useAuth((s) => s.profile?.partner?.kind)
  const [tab, setTab] = useTab(TABS, 'serial')
  return (
    <div className="page-in">
      <PageHeader kicker="Partner portal" title="Warranty" subtitle="Two years from the sale to the customer, or from the end of the grace period after you receive a unit, whichever comes first." />
      <Segmented
        className="mb-4"
        label="Warranty"
        value={tab}
        onChange={setTab}
        options={[{ value: 'serial', label: 'Serial number' }, { value: 'claims', label: 'My claims' }, ...(kind === 'distributor' ? [{ value: 'to_me' as const, label: 'From my dealers' }] : []), ...(kind === 'dealer' ? [{ value: 'requests' as const, label: 'Customer requests' }] : [])]}
      />
      {tab === 'serial' ? <SerialLookup /> : tab === 'to_me' && kind === 'distributor' ? <Claims side="to_me" /> : tab === 'requests' && kind === 'dealer' ? <DealerCustomerRequests /> : <Claims side="mine" />}
    </div>
  )
}

export function Timeline({ events }: { events: Event[] }) {
  if (!events.length) return <p className="text-[13px] text-dim">No history yet.</p>
  return (
    <ol className="relative ml-2 border-l border-line">
      {events.map((e, i) => (
        <li key={i} className="mb-3 ml-4 text-[13px]">
          <span className="absolute -left-[5px] mt-1.5 h-2.5 w-2.5 rounded-full bg-accent" aria-hidden />
          <p>
            <b>{EVENT[e.kind] || e.kind}</b>
            {e.ref && <span className="text-dim"> · {e.ref}</span>}
          </p>
          <p className="text-xs text-dim">
            {fmtDateTime(e.at)} · {e.by}
            {e.other ? ` → ${e.other}` : ''}
          </p>
          {e.note && <p className="text-xs text-faint">{e.note}</p>}
        </li>
      ))}
    </ol>
  )
}

function SerialLookup() {
  const [text, setText] = useState('')
  const [code, setCode] = useState('')
  const [claiming, setClaiming] = useState(false)
  const q = useQuery({ queryKey: ['portal', 'trade', 'serial', code], queryFn: () => get<PortalSerial>(`/portal/trade/serials/${encodeURIComponent(code)}`), enabled: code.length >= 3, retry: false })
  const u = q.data
  return (
    <>
      <form
        className="mb-4 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          setCode(text.trim().toUpperCase())
        }}
      >
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" aria-hidden />
          <Input className="pl-9 font-mono" value={text} onChange={(e) => setText(e.target.value)} placeholder="Scan or type a serial number" aria-label="Serial number" autoFocus />
        </div>
        <Button type="submit" disabled={text.trim().length < 3}>
          Look up
        </Button>
      </form>
      {!code ? (
        <Empty title="Look up a unit">Its warranty, where it has been and its claims. You see the units you hold, sold or have coming.</Empty>
      ) : q.error ? (
        <ErrorState error={q.error} />
      ) : !u ? (
        <SkeletonRows rows={5} />
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          <Panel title={<span className="font-mono">{u.serial}</span>} className="lg:col-span-1">
            <p className="font-bold">{u.name}</p>
            <p className="mt-1 text-[13px] text-dim">{STATUS[u.status] || u.status}</p>
            <div className="mt-3 space-y-1.5 text-[13px]">
              <p className="flex items-center justify-between gap-2">
                <span className="text-dim">Warranty</span> <WarrantyBadge w={u.warranty} />
              </p>
              <WarrantyFacts w={u.warranty} />
              {u.customer && <p className="flex justify-between"><span className="text-dim">Customer</span> <span>{[u.customer.name, u.customer.phone].filter(Boolean).join(' · ')}</span></p>}
              {u.soldAt && <p className="flex justify-between"><span className="text-dim">Sold</span> <span>{fmtDate(u.soldAt)}</span></p>}
            </div>
            {u.canClaim && (
              <Can perm="warranty.manage">
                <Button className="mt-4 w-full" onClick={() => setClaiming(true)}>
                  <ShieldPlus className="h-4 w-4" /> Raise a warranty claim
                </Button>
              </Can>
            )}
            {u.claims.length > 0 && (
              <ul className="mt-4 divide-y divide-line border-t border-line">
                {u.claims.map((c) => (
                  <li key={c.id} className="flex items-center justify-between py-2 text-[13px]">
                    <span>
                      <b>{c.number}</b> <span className="text-xs text-dim">{fmtDate(c.createdAt)}</span>
                    </span>
                    <ClaimBadge s={c.state} />
                  </li>
                ))}
              </ul>
            )}
          </Panel>
          <Panel title="History" className="lg:col-span-2">
            <Timeline events={u.events} />
          </Panel>
          <ClaimDialog serial={claiming ? u : null} onOpenChange={(o) => !o && setClaiming(false)} onDone={() => q.refetch()} />
        </div>
      )}
    </>
  )
}

function ClaimDialog({ serial, onOpenChange, onDone }: { serial: PortalSerial | null; onOpenChange: (o: boolean) => void; onDone: () => void }) {
  const qc = useQueryClient()
  const [problem, setProblem] = useState('')
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  useEffect(() => {
    if (!serial) return
    setProblem('')
    setName(serial.customer?.name || '')
    setPhone(serial.customer?.phone || '')
  }, [serial])
  const m = useMutation({
    mutationFn: () => post<ClaimV>('/portal/trade/claims', { serial: serial!.serial, problem, customerName: name || undefined, customerPhone: phone || undefined }),
    onSuccess: (c) => {
      toast.success(`Claim ${c.number} sent to ${c.with.name}`)
      qc.invalidateQueries({ queryKey: ['portal', 'trade'] })
      onOpenChange(false)
      onDone()
    },
    onError: fail,
  })
  return (
    <Dialog
      open={!!serial}
      onOpenChange={onOpenChange}
      title={`Warranty claim for ${serial?.serial || ''}`}
      description="It goes to whoever supplied you this unit. You are told at each step."
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={problem.trim().length < 5} loading={m.isPending} onClick={() => m.mutate()}>
            Raise claim
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="What is wrong?" className="sm:col-span-2">
          <Textarea value={problem} onChange={(e) => setProblem(e.target.value)} maxLength={1000} autoFocus />
        </Field>
        <Field label="Customer name">
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
        </Field>
        <Field label="Customer phone">
          <Input value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" maxLength={20} />
        </Field>
      </div>
    </Dialog>
  )
}

/** Staff: whether the vendor's warranty covers a unit the partner is claiming on, so it can go back to the vendor. */
function VendorWarrantyLine({ w }: { w: NonNullable<ClaimV['vendorWarranty']> }) {
  const who = w.vendor || 'the vendor'
  const text =
    w.state === 'covered' ? `${who}'s warranty covers it until ${fmtDate(w.endsAt!)}`
    : w.state === 'ended' ? `${who}'s warranty ended on ${fmtDate(w.endsAt!)}${w.coveredWhenRaised ? ', after this claim was raised' : ''}`
    : `Bought from ${who}, with no vendor warranty set`
  return (
    <p className="mt-1 flex flex-wrap items-center gap-2 text-xs">
      <Badge tone={w.state === 'covered' || w.coveredWhenRaised ? 'ok' : 'neutral'}>{w.state === 'covered' || w.coveredWhenRaised ? 'Vendor warranty' : 'No vendor warranty'}</Badge>
      <span className="text-dim">{text}</span>
    </p>
  )
}

export function ClaimCard({ c, actions }: { c: ClaimV; actions?: React.ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <li className="py-3">
      <div className="flex flex-wrap items-center gap-2">
        <b>{c.number}</b>
        <ClaimBadge s={c.state} />
        {c.outcome === 'replaced' && <Badge tone="ok">Replaced with {c.replacementSerial}</Badge>}
        {c.outcome === 'repaired' && <Badge tone="ok">Repaired</Badge>}
        <span className="text-xs text-dim">{fmtDate(c.createdAt)}</span>
        <span className="flex-1" />
        {actions}
      </div>
      <p className="mt-1 text-[13px]">
        <span className="font-mono text-[12.5px] font-bold">{c.serial}</span> <span className="text-dim">{c.name}</span>
      </p>
      <p className="text-[13px] text-dim">{c.problem}</p>
      <p className="text-xs text-faint">
        Raised by {c.raisedBy.name}
        {c.customer?.name ? ` for ${c.customer.name}${c.customer.phone ? ` (${c.customer.phone})` : ''}` : ''} · now with {c.with.name}
        {c.case?.no ? ` · service case #${c.case.no}${c.case.status ? ` (${c.case.status})` : ''}` : ''}
      </p>
      {c.vendorWarranty && <VendorWarrantyLine w={c.vendorWarranty} />}
      {c.history.length > 0 && (
        <button type="button" className="mt-1 text-xs font-bold text-accent" onClick={() => setOpen(!open)}>
          {open ? 'Hide steps' : `${c.history.length} step${c.history.length === 1 ? '' : 's'}`}
        </button>
      )}
      {open && (
        <ol className="mt-1 space-y-1 border-l border-line pl-3">
          {c.history.map((h, i) => (
            <li key={i} className="text-xs">
              <span className="text-dim">{fmtDateTime(h.at)}</span> · {h.text} <span className="text-faint">({h.byName})</span>
            </li>
          ))}
        </ol>
      )}
    </li>
  )
}

function Claims({ side }: { side: 'mine' | 'to_me' }) {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const { page, setPage } = usePage()
  const [state, setState] = useState<'open' | 'all'>('open')
  const q = useQuery({ queryKey: ['portal', 'trade', 'claims', side, state, page], queryFn: () => get<List<ClaimV>>(`/portal/trade/claims${qs({ side, state: state === 'open' ? 'open' : undefined, page, limit: 25 })}`), placeholderData: keepPreviousData })
  const act = useMutation({
    mutationFn: ({ c, how, note }: { c: ClaimV; how: 'forward' | 'reject'; note?: string }) => post(`/portal/trade/claims/${c.id}/${how}`, { note }),
    onSuccess: (_x, v) => { toast.success(v.how === 'forward' ? 'Passed to the company for service' : 'Claim rejected; the dealer is told'); qc.invalidateQueries({ queryKey: ['portal', 'trade'] }) },
    onError: fail,
  })
  return (
    <>
      <Segmented className="mb-3" label="Claims" value={state} onChange={(v) => { setState(v); setPage(1) }} options={[{ value: 'open', label: 'Open' }, { value: 'all', label: 'All' }]} />
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !q.data ? <SkeletonRows /> : !q.data.items.length ? <Empty title="No claims here">{side === 'mine' ? 'Look up a serial number to raise one.' : 'Claims your dealers raise come to you first.'}</Empty> : (
        <Panel>
          <ul className="divide-y divide-line">
            {q.data.items.map((c) => (
              <ClaimCard
                key={c.id}
                c={c}
                actions={
                  side === 'to_me' && c.state === 'raised' ? (
                    <div className="flex gap-1">
                      <Button size="sm" variant="ghost" onClick={async () => { const r = await confirm({ title: `Reject claim ${c.number}?`, reason: { label: 'Reason (the dealer sees it)', required: true }, confirm: 'Reject', danger: true }); if (r.ok && r.reason) act.mutate({ c, how: 'reject', note: r.reason }) }}>
                        Reject
                      </Button>
                      <Button size="sm" onClick={async () => { const r = await confirm({ title: `Pass claim ${c.number} to the company?`, body: 'The company takes it into its service desk and you and the dealer are told.', reason: { label: 'Note (optional)' }, confirm: 'Pass it on' }); if (r.ok) act.mutate({ c, how: 'forward', note: r.reason }) }}>
                        Pass to the company
                      </Button>
                    </div>
                  ) : null
                }
              />
            ))}
          </ul>
          <Pagination page={page} pages={Math.ceil(q.data.total / q.data.limit)} total={q.data.total} onPage={setPage} />
        </Panel>
      )}
    </>
  )
}
