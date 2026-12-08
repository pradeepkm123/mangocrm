import { useEffect, useRef } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, Printer } from 'lucide-react'
import { get } from '@/lib/api'
import { fmtDateTime } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { ErrorState, SkeletonRows } from '@/components/ui/misc'
import type { PrintRes, SlipView } from './types'
import { SlipBody } from './payroll-slip'

/**
 * Printable salary slips (browser Print / Save as PDF): every slip of a month for payroll managers,
 * or one person's slip with ?user=. The API decides what the viewer may see.
 */
export default function PayrollPrint() {
  const { month = '' } = useParams()
  const [sp] = useSearchParams()
  const can = useCan()
  const me = useAuth((s) => s.profile?.user.id)
  const all = !sp.get('user') && can('payroll.manage')
  // Without ?user= someone who does not manage payroll prints their own slip.
  const user = sp.get('user') || me
  const q = useQuery({
    queryKey: ['payroll-print', month, all ? 'all' : user],
    queryFn: async (): Promise<PrintRes> => {
      if (all) return get<PrintRes>(`/payroll/months/${month}/slips`)
      const s = await get<SlipView>(`/payroll/months/${month}/people/${user}`)
      return { month: s.month, label: s.label, inProgress: s.inProgress, final: s.status === 'finalised', company: s.company || {}, slips: [s] }
    },
    enabled: !!month && (all || !!user),
    // Fresh on every visit; no refetch while the print dialog is open.
    gcTime: 0,
    refetchOnWindowFocus: false,
  })
  const printed = useRef(false)
  useEffect(() => {
    if (!q.data?.slips.length || printed.current) return
    printed.current = true
    const t = window.setTimeout(() => window.print(), 300)
    return () => window.clearTimeout(t)
  }, [q.data])
  const back = all || can('payroll.manage') ? `/payroll?month=${month}` : `/payroll?tab=mine&month=${month}`
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />
  if (!q.data) return <SkeletonRows rows={10} />
  const d = q.data
  return (
    <div className="page-in">
      <div className="no-print mb-4 mt-2 flex flex-wrap items-center gap-2">
        <Link to={back} className="inline-flex items-center gap-1.5 text-[13px] font-bold text-dim hover:text-accent">
          <ArrowLeft className="h-4 w-4" /> Back to payroll
        </Link>
        <span className="flex-1" />
        <Button variant="secondary" onClick={() => window.print()}><Printer className="h-4 w-4" /> Print / PDF</Button>
      </div>
      <article className="mx-auto max-w-3xl rounded-panel border border-line bg-white p-5 text-[13px] text-[#15141f] shadow-panel sm:p-8 print:border-0 print:p-0 print:shadow-none">
        <header className="mb-4 border-b border-[#e7e5f1] pb-3">
          <h2 className="text-xl font-extrabold">{[d.company.name, 'Salary slips', d.label].filter(Boolean).join(' · ')}</h2>
          {d.company.address && <p className="max-w-md whitespace-pre-line text-[#5f5d73]">{d.company.address}</p>}
          <p className="text-[12px] text-[#5f5d73]">
            {d.final ? 'Finalised' : d.inProgress ? 'Month in progress — figures so far' : 'Not finalised'} · {d.slips.length} {d.slips.length === 1 ? 'slip' : 'slips'} · printed {fmtDateTime(new Date())}
          </p>
        </header>
        {!d.slips.length ? <p className="text-[#5f5d73]">No salary slips for {d.label}.</p> : (
          <div className="space-y-5">
            {d.slips.map((s) => (
              <div key={s.userId} className="break-inside-avoid-page">
                <SlipBody s={s} />
              </div>
            ))}
          </div>
        )}
      </article>
    </div>
  )
}
