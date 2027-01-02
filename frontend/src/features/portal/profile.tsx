import { useQuery } from '@tanstack/react-query'
import { FileText } from 'lucide-react'
import { get } from '@/lib/api'
import { fmtDate } from '@/lib/utils'
import { useAuth } from '@/store/auth'
import { Badge, Empty, ErrorState, KV, PageHeader, Panel, SkeletonRows } from '@/components/ui/misc'
import { DOC_STATE, STATUS_LABEL, STATUS_TONE, type DocState, type VendorStatus } from '../billing/vendor/types'
import { money } from './ui'
import { InvoiceDetails } from './invoice/InvoiceDetails'

/**
 * The vendor's own record as the company keeps it (backend partners/vendor-profile.js), read only: no
 * page, button or route changes any of it, the company does. The one exception is the section "Your invoice details" below it
 * (./invoice/InvoiceDetails.tsx, backend modules/vendor-identity): what the vendor's tax invoices print about it, which its business
 * administrator changes itself. The credit terms and the bank details come
 * back null for a role without "Money: see" (the page says they are not shown to it); the bank account number only ever as its last four digits;
 * documents without their files, and a cancelled cheque without its number. The reason staff wrote when
 * they held or blocked the vendor is a note for staff and is not sent: the page says to ask the company.
 */
type PortalDoc = { id: string; kind: string; label: string; number: string; guarded: boolean; expiresOn: string | null; state: DocState; daysLeft: number | null }
type Profile = {
  id: string; name: string; company: string; contactPerson: string; phone: string; email: string; address: string; city: string; state: string
  gstin: string; pan: string; brands: string[]; status: VendorStatus
  credit: { days: number; limit: number; isDefault?: boolean } | null
  bank: { holder: string; accountMasked: string; ifsc: string; bankName: string; branch: string; upiId: string } | null
  documents: PortalDoc[]
}

export function PortalProfile() {
  const company = useAuth((s) => s.profile?.tenant.name) || 'the company'
  const q = useQuery({ queryKey: ['portal', 'profile'], queryFn: () => get<Profile>('/portal/vendor/profile') })
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />
  if (!q.data) return <SkeletonRows rows={8} />
  const p = q.data
  const place = [p.address, p.city, p.state].filter(Boolean).join(', ')
  return (
    <div className="page-in">
      <PageHeader kicker="Partner portal" title="Your profile" subtitle={`Your details as ${company} keeps them. They are shown here to read; to correct one, tell ${company}. The details printed on your invoices are in their own section below: your business administrator can change those here.`} />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Panel title="Your business" actions={<Badge tone={STATUS_TONE[p.status]}>{STATUS_LABEL[p.status]}</Badge>}>
          <dl className="grid gap-x-4 gap-y-3 sm:grid-cols-2">
            <KV k="Name" v={p.name} />
            {p.company && p.company !== p.name && <KV k="Company" v={p.company} />}
            <KV k="Contact person" v={p.contactPerson} />
            <KV k="Phone" v={p.phone} />
            <KV k="Email" v={p.email} />
            <KV k="GSTIN" v={p.gstin} />
            <KV k="PAN" v={p.pan} />
          </dl>
          {place && <p className="mt-3 text-[13.5px]"><span className="block text-[11px] font-bold uppercase tracking-wider text-faint">Address</span>{place}</p>}
          {p.brands.length > 0 && (
            <div className="mt-3">
              <p className="text-[11px] font-bold uppercase tracking-wider text-faint">Brands you supply</p>
              <p className="mt-1 flex flex-wrap gap-1.5">{p.brands.map((b) => <Badge key={b}>{b}</Badge>)}</p>
            </div>
          )}
          {p.status !== 'active' && (
            <p className="mt-4 rounded-xl border border-line px-3 py-2 text-[13px]">
              <b>{p.status === 'blocked' ? 'We have blocked new orders to you' : 'We have put new orders to you on hold'}</b>
              . Ask {company} about this. What is open still finishes, and your bills are still paid.
            </p>
          )}
        </Panel>

        {p.credit ? (
          <div className="grid content-start gap-4">
            <Panel title="Credit you give us">
              <dl className="grid gap-x-4 gap-y-3 sm:grid-cols-2">
                <KV k="Days to pay" v={p.credit.days ? `${p.credit.days} days` : 'Not set'} />
                <KV k="Credit limit" v={p.credit.limit ? `${money(p.credit.limit)}${p.credit.isDefault ? ' (the starting limit)' : ''}` : 'No limit set'} />
              </dl>
            </Panel>
            <Panel title="Bank details">
              {p.bank ? (
                <dl className="grid gap-x-4 gap-y-3 sm:grid-cols-2">
                  <KV k="Account holder" v={p.bank.holder} />
                  <KV k="Account number" v={p.bank.accountMasked} />
                  <KV k="IFSC" v={p.bank.ifsc} />
                  <KV k="Bank" v={[p.bank.bankName, p.bank.branch].filter(Boolean).join(', ')} />
                  <KV k="UPI ID" v={p.bank.upiId} />
                </dl>
              ) : (
                <p className="text-[13px] text-dim">We have no bank details of yours on record.</p>
              )}
              {p.bank && <p className="mt-3 text-xs text-faint">The account number is shown by its last four digits only.</p>}
            </Panel>
          </div>
        ) : (
          <p className="rounded-xl border border-line px-3 py-2 text-[13px] text-dim lg:self-start">Credit and bank details are not shown to your role. They are shown to roles with money access.</p>
        )}
      </div>

      <InvoiceDetails company={company} />

      <h2 className="mb-2 mt-6 text-sm font-extrabold">Your documents</h2>
      {!p.documents.length ? (
        <Empty title="No documents on record" icon={<FileText className="h-6 w-6" />}>Your GST certificate, PAN card, agreement and the like show here once {company} has them.</Empty>
      ) : (
        <ul className="divide-y divide-line rounded-xl border border-line bg-surface" aria-label="Your documents">
          {p.documents.map((d) => (
            <li key={d.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3">
              <div className="min-w-0 flex-1">
                <b className="block text-[13.5px]">{d.label}</b>
                <span className="block text-[12.5px] text-dim">
                  {[
                    d.guarded ? 'Number kept by us' : d.number,
                    d.expiresOn && `${d.state === 'expired' ? 'Expired' : 'Expires'} ${fmtDate(`${d.expiresOn}T12:00:00+05:30`)}${d.daysLeft != null && d.daysLeft >= 0 ? ` (${d.daysLeft === 0 ? 'today' : `in ${d.daysLeft} day${d.daysLeft === 1 ? '' : 's'}`})` : ''}`,
                  ].filter(Boolean).join(' · ') || 'No number or expiry'}
                </span>
              </div>
              <Badge tone={DOC_STATE[d.state][1]}>{DOC_STATE[d.state][0]}</Badge>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
