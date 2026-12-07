import { useQuery } from '@tanstack/react-query'
import { Printer } from 'lucide-react'
import { get } from '@/lib/api'
import { rupeesInWords } from '@/lib/money'
import { fmtYmd, inr } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Badge, ErrorState, KV, SkeletonRows } from '@/components/ui/misc'
import { Dialog } from '@/components/ui/dialog'
import type { Slip } from './types'

const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
const money = (p: number) => inr(p, { decimals: true })
const days = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1))

/** Printable slip in a hidden frame, so only the slip is printed. All values are escaped. */
function printSlip(s: Slip) {
  const rows = (lines: { label: string; amount: number }[]) => lines.map((l) => `<tr><td>${esc(l.label)}</td><td class="r">${esc(money(l.amount))}</td></tr>`).join('')
  const a = s.attendance
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(`Salary slip ${s.label} - ${s.employee.name}`)}</title>
<style>
body{font:13px/1.45 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#111;margin:28px}
h1{font-size:18px;margin:0}h2{font-size:14px;margin:18px 0 6px}.muted{color:#555}
table{width:100%;border-collapse:collapse}td,th{padding:5px 8px;border-bottom:1px solid #ddd;text-align:left}.r{text-align:right}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:4px 24px}.cols{display:grid;grid-template-columns:1fr 1fr;gap:24px}
.net{margin-top:16px;padding:10px 12px;border:2px solid #111;display:flex;justify-content:space-between;font-size:15px;font-weight:700}
.foot{margin-top:28px;font-size:11px;color:#666}
</style></head><body>
<h1>${esc(s.company?.name)}</h1>${s.company?.address ? `<div class="muted">${esc(s.company.address)}</div>` : ''}
<h2>Salary slip — ${esc(s.label)}${s.status === 'draft' ? ' (draft)' : ''}</h2>
<div class="grid">
<div>Employee: <b>${esc(s.employee.name)}</b></div><div>Employee code: ${esc(s.employee.employeeCode || '—')}</div>
<div>Designation: ${esc(s.employee.title || '—')}</div><div>Joined: ${esc(s.employee.joinDate ? fmtYmd(s.employee.joinDate) + ' ' + s.employee.joinDate.slice(0, 4) : '—')}</div>
<div>Days in month: ${esc(a.daysInMonth)}</div><div>Paid days: <b>${esc(days(a.paidDays))}</b></div>
<div>Loss of pay days: ${esc(days(a.lopDays))}</div><div>Present: ${esc(days(a.present))} · Leave (paid): ${esc(days(a.paidLeave))}</div>
<div>Bank: ${esc([s.bank?.bankName, s.bank?.accountMasked].filter(Boolean).join(' · ') || '—')}</div><div>IFSC: ${esc(s.bank?.ifsc || '—')}</div>
</div>
<div class="cols">
<div><h2>Earnings</h2><table>${rows(s.earnings)}<tr><th>Total earnings</th><th class="r">${esc(money(s.earned + s.additions))}</th></tr></table></div>
<div><h2>Deductions</h2><table>${rows(s.deductions) || '<tr><td class="muted">None</td><td></td></tr>'}<tr><th>Total deductions</th><th class="r">${esc(money(s.totalDeductions))}</th></tr></table></div>
</div>
<div class="net"><span>Net pay</span><span>${esc(money(s.net))}</span></div>
<div class="muted" style="margin-top:6px">${esc(rupeesInWords(s.net))}</div>
<div class="foot">Monthly structure: gross ${esc(money(s.structure.gross))} (basic ${esc(money(s.structure.basic))}, HRA ${esc(money(s.structure.hra))}, allowances ${esc(money(s.structure.allowances))}). This is a computer-generated slip.</div>
</body></html>`
  const frame = document.createElement('iframe')
  frame.setAttribute('aria-hidden', 'true')
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0'
  document.body.appendChild(frame)
  const doc = frame.contentDocument!
  doc.open()
  doc.write(html)
  doc.close()
  setTimeout(() => {
    frame.contentWindow?.focus()
    frame.contentWindow?.print()
    setTimeout(() => frame.remove(), 1000)
  }, 150)
}

function Lines({ title, lines, total }: { title: string; lines: { key: string; label: string; amount: number }[]; total: number }) {
  return (
    <div className="min-w-0">
      <b className="mb-1 block text-xs font-bold uppercase tracking-wider text-faint">{title}</b>
      <ul className="divide-y divide-line text-[13px]">
        {lines.length ? lines.map((l, i) => (
          <li key={`${l.key}${i}`} className="flex gap-2 py-1.5">
            <span className="min-w-0 flex-1 break-words">{l.label}</span>
            <span className="font-semibold tabular-nums">{money(l.amount)}</span>
          </li>
        )) : <li className="py-1.5 text-faint">None</li>}
        <li className="flex gap-2 py-1.5 font-extrabold">
          <span className="flex-1">Total</span>
          <span className="tabular-nums">{money(total)}</span>
        </li>
      </ul>
    </div>
  )
}

export function SlipDialog({ id, onClose }: { id: string | null; onClose: () => void }) {
  const q = useQuery({ queryKey: ['payroll', 'slip', id], queryFn: () => get<Slip>(`/payroll/slips/${id}`), enabled: !!id })
  if (!id) return null
  const s = q.data
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={s ? `Salary slip · ${s.label}` : 'Salary slip'}
      description={s ? `${s.employee.name}${s.employee.title ? ` · ${s.employee.title}` : ''}` : undefined}
      className="max-w-2xl"
      footer={s && <Button variant="secondary" onClick={() => printSlip(s)}><Printer className="h-4 w-4" /> Print or save as PDF</Button>}
    >
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !s ? <SkeletonRows rows={6} /> : (
        <div className="space-y-5">
          {s.status === 'draft' && <Badge tone="warn">Draft — figures can change until payroll is finalised</Badge>}
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <KV k="Days in month" v={s.attendance.daysInMonth} />
            <KV k="Paid days" v={days(s.attendance.paidDays)} />
            <KV k="Loss of pay" v={`${days(s.attendance.lopDays)} days`} />
            <KV k="Late marks" v={s.attendance.late} />
            <KV k="Present" v={days(s.attendance.present)} />
            <KV k="Paid leave" v={days(s.attendance.paidLeave)} />
            <KV k="Holidays" v={s.attendance.holidays} />
            <KV k="Employee code" v={s.employee.employeeCode} />
          </dl>
          <div className="grid gap-5 sm:grid-cols-2">
            <Lines title="Earnings" lines={s.earnings} total={s.earned + s.additions} />
            <Lines title="Deductions" lines={s.deductions} total={s.totalDeductions} />
          </div>
          <div className="flex items-center justify-between rounded-2xl bg-tint px-4 py-3">
            <span className="font-bold text-accent">Net pay</span>
            <b className="text-[22px] font-extrabold tabular-nums">{money(s.net)}</b>
          </div>
          <p className="text-xs text-dim">{rupeesInWords(s.net)}</p>
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <KV k="Bank" v={s.bank?.bankName} />
            <KV k="Account" v={s.bank?.accountMasked} />
            <KV k="IFSC" v={s.bank?.ifsc} />
          </dl>
        </div>
      )}
    </Dialog>
  )
}
