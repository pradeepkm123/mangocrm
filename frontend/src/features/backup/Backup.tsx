import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Download, HardDriveDownload, Images } from 'lucide-react'
import { download, get } from '@/lib/api'
import { fmtDateTime, ymd } from '@/lib/utils'
import { useAuth } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Panel } from '@/components/ui/misc'
import { errMsg } from '../shared'

type Status = { allowed?: boolean; refusal?: string | null; last: { at: string; by: string; rows: number; files: number; withFiles: boolean } | null; due: boolean; month: string | null; tables: string[] }

const monthName = (m?: string | null) => (m ? new Date(`${m}-15T12:00:00`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' }) : '')

function useBackup() {
  const qc = useQueryClient()
  const [busy, setBusy] = useState<null | 'data' | 'files'>(null)
  const run = async (files: boolean) => {
    setBusy(files ? 'files' : 'data')
    toast.info(files ? 'Preparing backup with photos & files — this can take a minute…' : 'Preparing backup…')
    try {
      await download(`/backup/download${files ? '?files=1' : ''}`, `backup-${ymd()}${files ? '-with-files' : ''}.zip`)
      toast.success('Backup downloaded. Keep it somewhere safe and private.')
    } catch (e) {
      errMsg(e)
    } finally {
      setBusy(null)
      qc.invalidateQueries({ queryKey: ['backup'] })
    }
  }
  return { busy, run }
}

/** Settings → Backup: download everything as one ZIP (Excel + exact JSON copy, optionally files). */
export function BackupPanel() {
  const { data } = useQuery({ queryKey: ['backup'], queryFn: () => get<Status>('/backup/status') })
  const { busy, run } = useBackup()
  return (
    <Panel title="Backup">
      <p className="text-[13px] text-dim">
        {data?.last ? <>Last backup: <b className="text-fg">{fmtDateTime(data.last.at)}</b> by {data.last.by} · {data.last.rows.toLocaleString('en-IN')} rows{data.last.withFiles ? ` · ${data.last.files} files` : ''}</> : 'No backup downloaded yet.'}
      </p>
      {data?.allowed === false && <p className="mt-2 rounded-xl bg-warn-d px-3 py-2 text-[13px]">{data.refusal}</p>}
      {data?.due && data.allowed !== false && <p className="mt-2 rounded-xl bg-warn-d px-3 py-2 text-[13px]"><b>Time for the {monthName(data.month)} backup.</b> Download it and keep it safe (a pen drive or your own cloud storage).</p>}
      {data?.allowed !== false && <div className="mt-3 flex flex-wrap gap-2">
        <Button onClick={() => run(false)} loading={busy === 'data'} disabled={!!busy}><Download className="h-4 w-4" /> Download backup</Button>
        <Button variant="secondary" onClick={() => run(true)} loading={busy === 'files'} disabled={!!busy}><Images className="h-4 w-4" /> With photos & files</Button>
      </div>}
      {/* The backup module's monthly job sends this reminder (a notification) until the month's backup is downloaded. */}
      {data?.allowed !== false && <p className="mt-3 text-[13px] text-dim">You get a reminder at the end of every month.</p>}
      <p className="mt-1 text-xs text-faint">One ZIP: an Excel file with a sheet per table ({data?.tables.length ?? '…'} tables — leads, customers, tickets, bills, payments and more) and an exact copy for restoring. Passwords are never included. Keep it private: it holds your customers’ details.</p>
    </Panel>
  )
}

/** Month-end reminder for organization admins, once per browser session, when no other dialog is open. */
export function BackupReminder() {
  const profile = useAuth((s) => s.profile)
  const admin = !!profile?.permissions.includes('settings.manage') && profile.platformRole !== 'superadmin'
  const { data } = useQuery({ queryKey: ['backup'], queryFn: () => get<Status>('/backup/status'), enabled: admin, staleTime: 30 * 60_000 })
  const [open, setOpen] = useState(false)
  const { busy, run } = useBackup()
  useEffect(() => {
    if (!data?.due || data.allowed === false) return
    try { if (sessionStorage.getItem('backup:later')) return } catch { /* private mode */ }
    const t = setTimeout(() => { if (!document.querySelector('[role="dialog"]')) setOpen(true) }, 2500)
    return () => clearTimeout(t)
  }, [data?.due, data?.allowed])
  const later = () => { try { sessionStorage.setItem('backup:later', '1') } catch { /* private mode */ } setOpen(false) }
  if (!admin || !data?.due || data.allowed === false) return null
  return (
    <Dialog open={open} onOpenChange={(o) => (o ? setOpen(true) : later())} title={`Download the ${monthName(data.month)} backup`} description="Month-end backup">
      <div className="flex gap-3">
        <HardDriveDownload className="mt-0.5 h-6 w-6 shrink-0 text-accent" />
        <p className="text-[13.5px]">{data.last ? `Last backup: ${fmtDateTime(data.last.at)}. ` : 'No backup downloaded yet. '}Keep a copy of all your data every month — leads, customers, tickets, bills, payments, attendance.</p>
      </div>
      <div className="mt-4 grid gap-2">
        <Button onClick={async () => { await run(false); setOpen(false) }} loading={busy === 'data'} disabled={!!busy}><Download className="h-4 w-4" /> Download backup now</Button>
        <Button variant="secondary" onClick={async () => { await run(true); setOpen(false) }} loading={busy === 'files'} disabled={!!busy}><Images className="h-4 w-4" /> With photos & files (bigger)</Button>
        <Button variant="ghost" onClick={later}>Remind me later</Button>
      </div>
    </Dialog>
  )
}
