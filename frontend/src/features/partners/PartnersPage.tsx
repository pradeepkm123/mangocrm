import { PageHeader } from '@/components/ui/misc'
import PartnersTab from './PartnersTab'

/**
 * Partners (/partners): the vendors, distributors and dealers with portal logins, in a page of their
 * own. The same views as Billing › Partners (the partner list, stock sent, orders, returns, claims,
 * serial search and warranty rules), each shown with its own permission.
 */
export default function PartnersPage() {
  return (
    <div className="page-in">
      <PageHeader kicker="Vendors, distributors & dealers" title="Partners" subtitle="Everyone with a partner portal login: what they buy, owe and hold, their logins, orders, returns and warranty claims. Click a row for the details." />
      <PartnersTab />
    </div>
  )
}
