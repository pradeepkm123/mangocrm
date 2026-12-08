import { useState, type ChangeEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { AlertTriangle, Building2, RotateCcw, Trash2 } from 'lucide-react'
import { api, get, post } from '@/lib/api'
import { disconnectSocket } from '@/lib/socket'
import { cn, fmtDate } from '@/lib/utils'
import { useAuth } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Checkbox, Field, Input } from '@/components/ui/form'
import { Badge, Panel } from '@/components/ui/misc'
import { errMsg } from '../shared'

/** The server has already revoked every session; clear this browser and go to sign-in. */
function useEndSession() {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const clear = useAuth((s) => s.clear)
  return (message: string) => {
    disconnectSocket()
    clear()
    qc.clear()
    toast.success(message)
    navigate('/login', { replace: true })
  }
}

// ---------- Profile: delete my account ----------

export function DeleteAccountPanel() {
  const profile = useAuth((s) => s.profile)
  const [open, setOpen] = useState(false)
  const [password, setPassword] = useState('')
  const end = useEndSession()
  const m = useMutation({ mutationFn: () => post('/account/delete', { password }), onSuccess: () => end('Your account is deleted'), onError: errMsg })
  if (!profile || profile.platformRole === 'superadmin') return null
  const admin = profile.role.key === 'tenant_admin'
  return (
    <Panel title={admin ? 'Delete my login only' : 'Delete my account'} actions={<Button size="sm" variant="danger" onClick={() => setOpen(true)}><Trash2 className="h-4 w-4" /> Delete…</Button>}>
      <p className="text-[13px] text-dim">Removes your login and erases your name, phone, email and photo. Work records stay with {profile.tenant.name} as “Deleted user”.{admin ? ' Another Tenant Admin must remain. To delete the whole company account instead, use Settings → Delete my account.' : ''}</p>
      <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) setPassword('') }} title="Delete my account" description="This cannot be undone."
        footer={<><Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button><Button variant="danger" loading={m.isPending} disabled={!password} onClick={() => m.mutate()}>Delete my account</Button></>}>
        <p className="mb-3 text-[13.5px]">Your login is removed now. Your name, phone, email and photo are erased. Work records stay with your organization as “Deleted user”.</p>
        <Field label="Your password"><Input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
      </Dialog>
    </Panel>
  )
}

// ---------- Settings: delete old data, delete the company account (Tenant Admin only) ----------

type WipeCat = { key: string; label: string; count: number }

/** Matches PURGE_AFTER_DAYS in the backend data module. */
const PURGE_DAYS = 30

/** Only a Tenant Admin may wipe data or delete the company; the API checks the role and the password again. */
function useTenantAdmin() {
  const profile = useAuth((s) => s.profile)
  return profile?.role.key === 'tenant_admin' && profile.platformRole !== 'superadmin' ? profile : null
}

export function DeleteOldDataPanel({ className }: { className?: string }) {
  const admin = useTenantAdmin()
  const [open, setOpen] = useState(false)
  if (!admin) return null
  return (
    <Panel title="Delete old data" className={className} actions={<Button size="sm" variant="secondary" onClick={() => setOpen(true)}><Trash2 className="h-4 w-4" /> Delete old data…</Button>}>
      <p className="text-[13px] text-dim">Erase the records you choose — leads, tickets, bills, to-dos, staff logins and more — to start fresh. The company, its settings and roles, and your own login stay.</p>
      {open && <WipeDialog onClose={() => setOpen(false)} />}
    </Panel>
  )
}

/** Settings → Delete my account: for a Tenant Admin this deletes the whole company account. */
export function DeleteCompanyPanel({ className }: { className?: string }) {
  const admin = useTenantAdmin()
  const [open, setOpen] = useState(false)
  const [how, setHow] = useState(false)
  if (!admin) return null
  return (
    <Panel
      title={<span className="inline-flex items-center gap-2 text-bad"><AlertTriangle className="h-4 w-4" /> Delete my account</span>}
      className={cn('border-bad/30', className)}
      actions={<Button size="sm" variant="danger" onClick={() => setOpen(true)}><Building2 className="h-4 w-4" /> Delete company account…</Button>}
    >
      <p className="text-[13px] text-dim">
        Deletes your login and the whole company account with all its data.{' '}
        <button type="button" onClick={() => setHow(true)} className="font-bold text-accent hover:underline">How deletion works</button>
      </p>
      {open && <CloseDialog name={admin.tenant.name} onClose={() => setOpen(false)} />}
      <Dialog open={how} onOpenChange={setHow} title="How deletion works" footer={<Button variant="secondary" onClick={() => setHow(false)}>Close</Button>}>
        <ul className="list-disc space-y-2 pl-5 text-[13.5px]">
          <li>Only a Tenant Admin can delete the company account. You confirm with your password and by typing the company name.</li>
          <li>Everyone’s login stops at once, including yours, and every device is signed out.</li>
          <li>The data is kept for {PURGE_DAYS} days in case it was a mistake. In that time the service provider can restore the company on request.</li>
          <li>After {PURGE_DAYS} days everything is erased for good: leads, customers, tickets, bills, payments, attendance, chats, files and photos, and every staff login. It cannot be recovered.</li>
          <li>Download a backup first (Settings → Backup) if you want to keep a copy.</li>
          <li>To remove only your own login and keep the company, use Profile → Delete my login only. Another Tenant Admin must remain.</li>
          <li>To clear old records but keep the company, use Delete old data instead.</li>
        </ul>
      </Dialog>
    </Panel>
  )
}

function WipeDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient()
  const { data } = useQuery({ queryKey: ['data-wipe'], queryFn: () => get<WipeCat[]>('/data/wipe') })
  const [picked, setPicked] = useState<Set<string> | null>(null)
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const chosen = picked ?? new Set((data || []).filter((c) => c.key !== 'users' && c.count > 0).map((c) => c.key))
  const toggle = (k: string, v: boolean) => { const n = new Set(chosen); if (v) n.add(k); else n.delete(k); setPicked(n) }
  const m = useMutation({
    mutationFn: () => post<{ removed: Record<string, number> }>('/data/wipe', { what: [...chosen], password, confirm }),
    onSuccess: (r) => { toast.success(`Deleted ${Object.values(r.removed).reduce((a, b) => a + b, 0)} records`); qc.invalidateQueries(); onClose() },
    onError: errMsg,
  })
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} className="max-w-xl" title="Delete old data" description="This cannot be undone. Download a backup first (Settings → Backup)."
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="danger" loading={m.isPending} disabled={!chosen.size || confirm !== 'DELETE' || !password} onClick={() => m.mutate()}>Delete for good</Button></>}>
      <div className="grid gap-2">
        {(data || []).map((c) => (
          <Checkbox key={c.key} checked={chosen.has(c.key)} onChange={(v) => toggle(c.key, v)} label={<span>{c.label} <span className="text-faint">· {c.count}</span></span>} />
        ))}
      </div>
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <Field label="Your password"><Input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
        <Field label="Type DELETE to confirm"><Input autoCapitalize="characters" value={confirm} onChange={(e) => setConfirm(e.target.value)} /></Field>
      </div>
    </Dialog>
  )
}

function CloseDialog({ name, onClose }: { name: string; onClose: () => void }) {
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const end = useEndSession()
  const m = useMutation({ mutationFn: () => post('/data/delete-organization', { password, confirm }), onSuccess: () => end(`The company account is deleted. All data will be removed after ${PURGE_DAYS} days.`), onError: errMsg })
  const match = confirm.trim().toLowerCase() === name.trim().toLowerCase()
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={`Delete ${name}?`} description="This cannot be undone."
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="danger" loading={m.isPending} disabled={!match || !password} onClick={() => m.mutate()}>Delete company account</Button></>}>
      <p className="mb-3 text-[13.5px]">Everyone’s login stops now, including yours. All of the company’s data — leads, customers, tickets, bills, files — is deleted for good after {PURGE_DAYS} days. Download a backup first if you need one.</p>
      <div className="grid gap-3">
        <Field label="Your password"><Input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
        <Field label={<>Type <b>{name}</b> to confirm</>}><Input value={confirm} onChange={(e) => setConfirm(e.target.value)} /></Field>
      </div>
    </Dialog>
  )
}

// ---------- Owner console ----------

export function NewCompanyDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient()
  const blank = { name: '', ownerName: '', email: '', phone: '', password: '' }
  const [f, setF] = useState(blank)
  const set = (k: keyof typeof blank) => (e: ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value })
  const m = useMutation({
    mutationFn: () => post('/platform/tenants', { ...f, phone: f.phone || undefined }),
    onSuccess: () => { toast.success('Company created — they can sign in now'); qc.invalidateQueries({ queryKey: ['platform'] }); setF(blank); onOpenChange(false) },
    onError: errMsg,
  })
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="New company" description="Creates a separate organization with its own data and its Tenant Admin login. It starts on the trial."
      footer={<><Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button><Button loading={m.isPending} disabled={!f.name || !f.ownerName || !f.email || !f.password} onClick={() => m.mutate()}>Create company</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Company name" className="sm:col-span-2"><Input value={f.name} onChange={set('name')} /></Field>
        <Field label="Owner name"><Input value={f.ownerName} onChange={set('ownerName')} /></Field>
        <Field label="Phone (optional)"><Input type="tel" value={f.phone} onChange={set('phone')} /></Field>
        <Field label="Login email"><Input type="email" autoComplete="off" value={f.email} onChange={set('email')} /></Field>
        <Field label="Password" hint="8+ characters with a letter and a number. Share it with them privately."><Input type="text" autoComplete="new-password" value={f.password} onChange={set('password')} /></Field>
      </div>
    </Dialog>
  )
}

/** Shown in the Companies table for an organization that asked to be deleted. */
export function DeletionActions({ tenant }: { tenant: { id: string; name: string; deletionRequestedAt?: string } }) {
  const qc = useQueryClient()
  const [purge, setPurge] = useState(false)
  const [confirm, setConfirm] = useState('')
  const done = (msg: string) => { toast.success(msg); qc.invalidateQueries({ queryKey: ['platform'] }); setPurge(false) }
  const restore = useMutation({ mutationFn: () => post(`/platform/tenants/${tenant.id}/restore`), onSuccess: () => done(`${tenant.name} restored`), onError: errMsg })
  const del = useMutation({ mutationFn: () => api(`/platform/tenants/${tenant.id}/purge`, { method: 'POST', body: { confirm } }), onSuccess: () => done(`${tenant.name} deleted for good`), onError: errMsg })
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Badge tone="bad" className="whitespace-nowrap">Asked to delete{tenant.deletionRequestedAt ? ` · ${fmtDate(tenant.deletionRequestedAt)}` : ''}</Badge>
      <Button size="sm" variant="ghost" loading={restore.isPending} onClick={() => restore.mutate()} aria-label={`Restore ${tenant.name}`}><RotateCcw className="h-3.5 w-3.5" /> Restore</Button>
      <Button size="sm" variant="ghost" className="text-bad" onClick={() => setPurge(true)} aria-label={`Delete ${tenant.name} for good`}><Trash2 className="h-3.5 w-3.5" /> Delete for good</Button>
      <Dialog open={purge} onOpenChange={setPurge} title={`Delete ${tenant.name} for good?`} description="All its data and files are removed now. This cannot be undone."
        footer={<><Button variant="ghost" onClick={() => setPurge(false)}>Cancel</Button><Button variant="danger" loading={del.isPending} disabled={confirm.trim() !== tenant.name.trim()} onClick={() => del.mutate()}>Delete for good</Button></>}>
        <Field label={<>Type <b>{tenant.name}</b> to confirm</>}><Input value={confirm} onChange={(e) => setConfirm(e.target.value)} /></Field>
      </Dialog>
    </div>
  )
}
