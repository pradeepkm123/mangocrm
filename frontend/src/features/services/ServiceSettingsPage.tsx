import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ArrowLeft, Plus, X } from 'lucide-react'
import { get, put } from '@/lib/api'
import { inr } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Field, Input } from '@/components/ui/form'
import { ErrorState, PageHeader, Panel, SkeletonRows } from '@/components/ui/misc'
import { errMsg } from '../shared'
import { ProductPicker } from './JobWorkflow'
import { qty, type PickProduct, type ServiceConfig } from './ops'

type Item = { id: string; name: string; unit?: string; stock?: number; trackStock?: boolean; rate?: number }

export default function ServiceSettingsPage() {
  const qc = useQueryClient()
  const { data, error, refetch } = useQuery({ queryKey: ['service-config'], queryFn: () => get<ServiceConfig>('/service-config') })
  const [types, setTypes] = useState<string[]>([])
  const [products, setProducts] = useState<Item[]>([])
  const [days, setDays] = useState('15')
  const [newType, setNewType] = useState('')
  const [pick, setPick] = useState<PickProduct | null>(null)
  useEffect(() => {
    if (!data) return
    setTypes(data.jobTypes)
    setProducts(data.products)
    setDays(String(data.overdueDays || 15))
  }, [data])
  useEffect(() => {
    if (pick) {
      setProducts((p) => (p.some((x) => x.id === pick.id) ? p : [...p, pick]))
      setPick(null)
    }
  }, [pick])
  const save = useMutation({
    mutationFn: () => put<ServiceConfig>('/service-config', { jobTypes: types, productIds: products.map((p) => p.id), overdueDays: Number(days) }),
    onSuccess: () => { toast.success('Service settings saved'); qc.invalidateQueries({ queryKey: ['service-config'] }) },
    onError: errMsg,
  })
  const addType = () => {
    const t = newType.trim()
    if (t && !types.some((x) => x.toLowerCase() === t.toLowerCase())) setTypes([...types, t])
    setNewType('')
  }
  if (error) return <ErrorState error={error} onRetry={refetch} />
  if (!data) return <SkeletonRows rows={6} />
  const daysOk = /^\d{1,3}$/.test(days) && Number(days) >= 1 && Number(days) <= 180
  return (
    <div className="page-in">
      <Link to="/services" className="mb-3 mt-2 inline-flex items-center gap-1.5 text-[13px] font-bold text-dim hover:text-accent"><ArrowLeft className="h-4 w-4" /> Service flow</Link>
      <PageHeader kicker="Service desk" title="Service settings" subtitle="Job types for installation work, the materials technicians pick from first, and warranty follow-up." actions={<Button loading={save.isPending} disabled={!daysOk} onClick={() => save.mutate()}>Save changes</Button>} />
      <div className="grid gap-4 lg:grid-cols-2 [&>*]:min-w-0">
        <Panel title="Job types">
          <p className="mb-3 text-[13px] text-dim">Offered when creating a Job (installation / project work). Service complaints use the issue types from Settings{data.issueTypes.length ? `: ${data.issueTypes.join(', ')}` : ''}.</p>
          <div className="mb-3 flex flex-wrap gap-2">
            {types.map((t) => (
              <span key={t} className="inline-flex items-center gap-1 rounded-lg bg-s2 py-1 pl-3 pr-1 text-[13px] font-semibold">
                {t}
                <button type="button" className="rounded p-0.5 text-faint hover:bg-hover hover:text-bad" aria-label={`Remove ${t}`} onClick={() => setTypes(types.filter((x) => x !== t))}><X className="h-3.5 w-3.5" /></button>
              </span>
            ))}
            {!types.length && <span className="text-[13px] text-faint">No job types yet.</span>}
          </div>
          <div className="flex gap-2">
            <Field className="flex-1"><Input value={newType} onChange={(e) => setNewType(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && addType()} placeholder="e.g. Installation" maxLength={60} aria-label="New job type" /></Field>
            <Button variant="secondary" onClick={addType} disabled={!newType.trim()}><Plus className="h-4 w-4" /> Add</Button>
          </div>
          <p className="mt-2 text-xs text-faint">Existing tickets keep their type when one is removed.</p>
        </Panel>
        <Panel title="Service products shortlist">
          <p className="mb-3 text-[13px] text-dim">Shown first when technicians request material and when the store issues it.</p>
          <ul className="mb-3 divide-y divide-line">
            {products.map((p) => (
              <li key={p.id} className="flex items-center justify-between gap-2 py-2 text-[13px]">
                <span className="min-w-0 truncate"><b>{p.name}</b>{p.trackStock ? <span className="text-dim"> · {qty(p.stock || 0)} {p.unit} in stock</span> : <span className="text-faint"> · stock not tracked</span>}{p.rate ? <span className="text-dim"> · {inr(p.rate)}</span> : null}</span>
                <button type="button" className="rounded p-1 text-faint hover:bg-hover hover:text-bad" aria-label={`Remove ${p.name} from the shortlist`} onClick={() => setProducts(products.filter((x) => x.id !== p.id))}><X className="h-4 w-4" /></button>
              </li>
            ))}
            {!products.length && <li className="py-2 text-[13px] text-faint">No products shortlisted.</li>}
          </ul>
          <Field label="Add a product"><ProductPicker value={pick} onChange={setPick} /></Field>
        </Panel>
        <Panel title="Warranty follow-up">
          <Field label="Days a product may stay with a service partner" hint="Used when the partner has no turnaround of its own. Later cases show as overdue and the warranty desk gets a daily alert." error={daysOk ? undefined : '1 to 180 days'}>
            <Input inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value.replace(/\D/g, ''))} className="max-w-32" />
          </Field>
        </Panel>
      </div>
    </div>
  )
}
