import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { api } from '@/lib/api'
import { useCan } from '@/store/auth'
import { Segmented } from '@/components/ui/form'
import { PageHeader } from '@/components/ui/misc'
import { ArchiveTab } from './ArchiveTab'
import { InboxTab } from './InboxTab'
import { MineTab } from './MineTab'
import { RecordsTab } from './RecordsTab'
import { UploadTab } from './UploadTab'
import { useKey } from './util'
import type { HandledUpload, Listed, OwnUpload } from './types'

/**
 * Old Data. Every staff login has two tabs: "Upload" (send in old papers and spreadsheets) and "My uploads" (what they sent, where each
 * stands, why one was returned). Finance and the Super Admin (`olddata.manage`) have three more: the Inbox of everything sent in, the Archive
 * of filed papers and the register of Old records. Those tabs are not drawn for anyone else, and nothing is asked of the server for them.
 */
type TabKey = 'upload' | 'mine' | 'inbox' | 'archive' | 'records'

export default function OldDataPage() {
  const can = useCan()
  const key = useKey()
  const handle = can('olddata.manage')
  const [sp, setSp] = useSearchParams()
  const [batch, setBatch] = useState<string | null>(null)

  const allowed: TabKey[] = handle ? ['inbox', 'archive', 'records', 'upload', 'mine'] : ['upload', 'mine']
  const asked = sp.get('tab') as TabKey | null
  const tab = asked && allowed.includes(asked) ? asked : allowed[0]
  const go = (t: TabKey) => setSp(new URLSearchParams({ tab: t }), { replace: true })

  // Small counts on the tabs, worked out by the server: what waits for Finance, and what was returned to the sender.
  const waiting = useQuery({
    queryKey: key('waiting'),
    queryFn: () => api<Listed<HandledUpload>>('/old-data?status=received&limit=1'),
    enabled: handle,
    select: (r) => r.meta.total,
  })
  const returned = useQuery({
    queryKey: key('returned'),
    queryFn: () => api<Listed<OwnUpload>>('/old-data/mine?status=returned&limit=1'),
    select: (r) => r.meta.total,
  })

  const labels: Record<TabKey, string> = {
    upload: 'Upload',
    mine: returned.data ? `My uploads (${returned.data} returned)` : 'My uploads',
    inbox: waiting.data ? `Inbox (${waiting.data} waiting)` : 'Inbox',
    archive: 'Archive',
    records: 'Old records',
  }

  return (
    <div className="page-in">
      <PageHeader
        kicker="Accounts"
        title="Old Data"
        subtitle={
          handle
            ? 'What your staff send in arrives in the Inbox. File papers in the archive with their details, and read spreadsheets into the system.'
            : 'Send in the company’s old papers and spreadsheets: payment receipts, invoices, customer and vendor details, ledgers. Finance and the Super Admin receive them; you see only what you sent.'
        }
      />
      <div className="space-y-5">
        <Segmented<TabKey> tabs label="Old Data" value={tab} onChange={go} options={allowed.map((t) => ({ value: t, label: labels[t] }))} />
        <UploadTab active={tab === 'upload'} onSeeMine={() => go('mine')} />
        {tab === 'mine' && <MineTab onSend={() => go('upload')} />}
        {handle && tab === 'inbox' && (
          <InboxTab
            onSeeRecords={(id) => {
              setBatch(id)
              go('records')
            }}
          />
        )}
        {handle && tab === 'archive' && <ArchiveTab />}
        {handle && tab === 'records' && <RecordsTab batchId={batch} onBatch={setBatch} />}
      </div>
    </div>
  )
}
