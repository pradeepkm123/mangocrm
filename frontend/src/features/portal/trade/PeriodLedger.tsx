import { useState } from 'react'
import { LedgerSheet } from '@/features/billing/ledger/LedgerSheet'
import { LedgerToolbar } from '@/features/billing/ledger/LedgerToolbar'
import { ledgerPdfPath, periodReady, useLedgerSheet, type LedgerPeriod } from '@/features/billing/ledger/useLedgerSheet'

/** Which ledger a partner's Ledger buttons open: the route prefix of its ledger, and (a distributor or a dealer) the one account it looks at. */
export type LedgerOf = {
  /** '/portal/trade/ledger' or '/portal/vendor/statement'. */
  base: string
  /** `with` of the trade ledger: 'company' or the id of a partner whose link is active. Never a vendor's. */
  withId?: string
  fileName?: string
}

/**
 * The ledger of the days a month's button or a financial year's button names, as the server made it, with the period chooser (so the days can be
 * changed from there), Print and Download. It is the page's own ledger opened on other days: `LedgerPanel` itself always starts on this financial year.
 */
export default function PeriodLedger({ ledger, start }: { ledger: LedgerOf; start: LedgerPeriod }) {
  const [period, setPeriod] = useState<LedgerPeriod>(start)
  const route = { base: ledger.base, period, extra: ledger.withId ? { with: ledger.withId } : undefined }
  const q = useLedgerSheet(route)
  const ready = periodReady(period)
  return (
    <div className="space-y-4">
      <LedgerToolbar
        period={period}
        onPeriod={setPeriod}
        printUrl={ready ? ledgerPdfPath(route) : undefined}
        downloadUrl={ready ? ledgerPdfPath(route, true) : undefined}
        fileName={ledger.fileName}
        busy={q.isFetching}
      />
      <LedgerSheet sheet={q.data} loading={q.isLoading} error={q.error} onRetry={() => void q.refetch()} refreshing={q.isFetching && !!q.data} />
    </div>
  )
}
