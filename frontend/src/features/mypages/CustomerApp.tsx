import { createContext, lazy, useContext, useEffect, useState, type ReactNode } from 'react'
import { Link, NavLink, Navigate, Route, Routes, useNavigate, useParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Bell, FileText, ImagePlus, Loader2, LogOut, MessagesSquare, Package, Receipt, Search, ShieldCheck, User, Wrench, X } from 'lucide-react'
import { ApiError, qs } from '@/lib/api'
import { cn, fmtDate, fmtDateTime, inr } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Field, Input, Segmented, Select, Textarea } from '@/components/ui/form'
import { Dialog } from '@/components/ui/dialog'
import { Badge, Empty, ErrorState, SkeletonRows } from '@/components/ui/misc'
import { CustomerHelper } from '@/features/helper/accounts'
import { useHelperChats } from '@/features/helper/store'
import { my, onSignedOut, setToken, tokenOf } from './api'
import { KIND, METHOD, RequestBadge, RequestCard, type CustomerRequest } from './kit'
import { Inbox, type Contact, type FileView, type Row, type Source, type Thread } from '@/features/messages/Inbox'

/**
 * The end customer's own pages, at /my/<company> (backend modules/mypages): sign in with a code by
 * SMS or email, then their products and warranty, registering one with its bill number, service
 * requests and how they are going, their bills as PDFs, notices and their profile. The warranty check
 * is open to anyone. Light and phone-first; nothing here shows what a shop paid or who supplied it.
 */
type Info = { company: { name: string; phone: string; email: string }; signIn: { sms: boolean; email: boolean } }
type Warranty = { state: 'active' | 'expired' | 'scheduled' | 'not_started' | 'not_sold' | 'none'; startsAt: string | null; endsAt: string | null; months: number | null; daysLeft: number | null; covered: boolean }
type Unit = {
  id: string; serial: string; name: string; brand: string; category: string; status: 'sold' | 'with_service' | 'replaced'; soldAt: string | null
  replacedBy: string | null; shop: string | null; bill: { number: string; date: string } | null; registered: boolean; warranty: Warranty
  openRequest: { id: string; number: string; state: CustomerRequest['state'] } | null; canRequest: boolean
}
type Bill = { id: string; number: string; date: string; shop: string | null; items: number; total: number; paid: number; mode: string; lines: { name: string; qty: number; total: number; serials: string[] }[] }
type Notice = { id: string; title: string; body: string; link: string | null; at: string; read: boolean }
type Me = { name: string; phone: string | null; email: string | null; contact: { phone: string; email: string }; address: string; promo: 'yes' | 'no' | null; signedInBy: 'phone' | 'email'; company: Info['company']; unread: number }
type Check = { serial: string; name: string; brand: string; category: string; sold: boolean; replacedBy: string | null; warranty: Warranty }

const Slug = createContext('')
const useSlug = () => useContext(Slug)
const fail = (e: unknown) => toast.error((e as Error).message)

const CustomerHelperPage = lazy(() => import('./CustomerHelperPage'))

export default function CustomerApp() {
  return (
    <Routes>
      {/* The Helper as a full page of its own (no header or tabs): opened by the Helper button. */}
      <Route path="/my/:slug/helper" element={<CustomerHelperPage />} />
      <Route path="/my/:slug/*" element={<Pages />} />
    </Routes>
  )
}

function Pages() {
  const { slug = '' } = useParams()
  const qc = useQueryClient()
  const [token, setTok] = useState(() => tokenOf(slug))
  useEffect(() => onSignedOut(() => { setTok(null); qc.removeQueries({ queryKey: ['my', slug] }); useHelperChats.getState().reset() }), [qc, slug])
  const info = useQuery({ queryKey: ['my', slug, 'info'], queryFn: () => my<Info>(slug, ''), retry: false })
  useEffect(() => { document.title = info.data ? info.data.company.name : 'Your pages' }, [info.data])
  if (info.isLoading) return <div className="grid min-h-screen place-items-center text-faint"><Loader2 className="h-6 w-6 animate-spin" /></div>
  if (info.error || !info.data) {
    const gone = info.error instanceof ApiError && info.error.status === 404
    return (
      <div className="grid min-h-screen place-items-center p-6 text-center">
        <div className="max-w-sm">
          <h1 className="text-lg font-extrabold">{gone ? 'These pages are not open' : 'Could not open these pages'}</h1>
          <p className="mt-2 text-[13px] text-dim">{gone ? 'Check the link you were given, or ask the shop that sold you the product.' : (info.error as Error)?.message}</p>
        </div>
      </div>
    )
  }
  const signedIn = (t: string) => { setToken(slug, t); setTok(t) }
  return (
    <Slug.Provider value={slug}>
      <Shell company={info.data.company.name} signedIn={Boolean(token)}>
        <Routes>
          <Route path="warranty" element={<WarrantyCheck />} />
          {token ? (
            <>
              <Route index element={<Products />} />
              <Route path="requests" element={<Requests />} />
              <Route path="requests/:id" element={<RequestPage />} />
              <Route path="messages" element={<Messages />} />
              <Route path="messages/:id" element={<Messages />} />
              <Route path="bills" element={<Bills />} />
              <Route path="notices" element={<Notices />} />
              <Route path="profile" element={<Profile onSignOut={() => { setToken(slug, null); setTok(null); qc.removeQueries({ queryKey: ['my', slug] }); useHelperChats.getState().reset() }} />} />
              <Route path="*" element={<Navigate to={`/my/${slug}`} replace />} />
            </>
          ) : (
            <Route path="*" element={<SignIn info={info.data} onSignedIn={signedIn} />} />
          )}
        </Routes>
      </Shell>
    </Slug.Provider>
  )
}

const NAV = [
  { to: '', label: 'Products', icon: Package, end: true },
  { to: 'requests', label: 'Service', icon: Wrench },
  { to: 'messages', label: 'Messages', icon: MessagesSquare },
  { to: 'bills', label: 'Bills', icon: Receipt },
  { to: 'notices', label: 'Notices', icon: Bell },
  { to: 'profile', label: 'Profile', icon: User },
]

function Shell({ company, signedIn, children }: { company: string; signedIn: boolean; children: ReactNode }) {
  const slug = useSlug()
  const me = useQuery({ queryKey: ['my', slug, 'me'], queryFn: () => my<Me>(slug, '/me'), enabled: signedIn })
  const base = `/my/${slug}`
  const unread = me.data?.unread || 0
  const msgs = useQuery({ queryKey: ['my', slug, 'messages', 'unread'], queryFn: () => my<{ unread: number }>(slug, '/messages/unread'), enabled: signedIn, refetchInterval: 30_000 }).data?.unread || 0
  const count = (to: string) => (to === 'notices' ? unread : to === 'messages' ? msgs : 0)
  return (
    <div className="min-h-screen bg-s2">
      <header className="sticky top-0 z-20 border-b border-line bg-surface/90 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-2xl items-center gap-2 px-4">
          <Link to={base} className="min-w-0 flex-1 truncate text-[15px] font-extrabold">{company}</Link>
          <NavLink to={`${base}/warranty`} className={({ isActive }) => cn('inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-xs font-bold', isActive ? 'bg-tint text-accent' : 'text-dim hover:text-fg')}>
            <ShieldCheck className="h-4 w-4" /> Warranty check
          </NavLink>
        </div>
        {signedIn && (
          <nav aria-label="Your pages" className="mx-auto hidden max-w-2xl gap-1 px-3 pb-2 sm:flex">
            {NAV.map((n) => (
              <NavLink key={n.to} to={n.to ? `${base}/${n.to}` : base} end={n.end} className={({ isActive }) => cn('inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[13px] font-bold', isActive ? 'bg-accent text-accent-fg' : 'text-dim hover:bg-hover hover:text-fg')}>
                <n.icon className="h-4 w-4" /> {n.label}
                {count(n.to) > 0 && <span className="rounded-full bg-bad px-1.5 text-[10px] text-white">{count(n.to)}</span>}
              </NavLink>
            ))}
          </nav>
        )}
      </header>
      <main className={cn('mx-auto max-w-2xl px-4 py-5', signedIn && 'pb-24 sm:pb-8')}>{children}</main>
      {signedIn && (
        <nav aria-label="Your pages" className="fixed inset-x-0 bottom-0 z-20 flex border-t border-line bg-surface pb-[env(safe-area-inset-bottom)] sm:hidden">
          {NAV.map((n) => (
            <NavLink key={n.to} to={n.to ? `${base}/${n.to}` : base} end={n.end} className={({ isActive }) => cn('relative flex flex-1 flex-col items-center gap-0.5 py-2 text-[10.5px] font-bold', isActive ? 'text-accent' : 'text-faint')}>
              <n.icon className="h-5 w-5" />
              {n.label}
              {count(n.to) > 0 && <span className="absolute right-[28%] top-1 h-2 w-2 rounded-full bg-bad" aria-label={`${count(n.to)} unread`} />}
            </NavLink>
          ))}
        </nav>
      )}
      <CustomerHelper company={company} base={base} />
    </div>
  )
}

const Card = ({ children, className }: { children: ReactNode; className?: string }) => <section className={cn('rounded-2xl border border-line bg-surface p-4', className)}>{children}</section>
const H1 = ({ children, action }: { children: ReactNode; action?: ReactNode }) => (
  <div className="mb-4 flex items-center gap-2">
    <h1 className="min-w-0 flex-1 text-xl font-extrabold">{children}</h1>
    {action}
  </div>
)

// ------------------------------------------------------------------ signing in

function SignIn({ info, onSignedIn }: { info: Info; onSignedIn: (token: string) => void }) {
  const slug = useSlug()
  const [to, setTo] = useState('')
  const [sent, setSent] = useState<{ channel: 'sms' | 'email'; to: string } | null>(null)
  const [code, setCode] = useState('')
  const ask = useMutation({ mutationFn: () => my<{ channel: 'sms' | 'email'; to: string }>(slug, '/code', { body: { to: to.trim() } }), onSuccess: setSent, onError: fail })
  const enter = useMutation({ mutationFn: () => my<{ token: string }>(slug, '/sign-in', { body: { to: to.trim(), code } }), onSuccess: (r) => onSignedIn(r.token), onError: fail })
  const { sms, email } = info.signIn
  if (!sms && !email) {
    return (
      <Card>
        <Empty title="Signing in is not available yet">
          {info.company.name} has not set up codes by SMS or email yet.{info.company.phone ? ` Call ${info.company.phone} for help.` : ''} You can still check a warranty.
        </Empty>
      </Card>
    )
  }
  const what = sms && email ? 'Mobile number or email' : sms ? 'Mobile number' : 'Email address'
  return (
    <Card className="mx-auto max-w-sm">
      <h1 className="text-lg font-extrabold">Sign in</h1>
      <p className="mt-1 text-[13px] text-dim">See your products, warranty and bills, and ask for service. We send you a code{sms && email ? ' by SMS or email' : sms ? ' by SMS' : ' by email'}: no password.</p>
      {!sent ? (
        <form className="mt-4 grid gap-3" onSubmit={(e) => { e.preventDefault(); ask.mutate() }}>
          <Field label={what} htmlFor="my-to" hint="The one on your bill">
            <Input id="my-to" autoFocus autoComplete={sms && !email ? 'tel' : 'email'} inputMode={sms && !email ? 'tel' : 'text'} value={to} onChange={(e) => setTo(e.target.value)} maxLength={160} />
          </Field>
          <Button type="submit" loading={ask.isPending} disabled={to.trim().length < 5}>Send me a code</Button>
        </form>
      ) : (
        <form className="mt-4 grid gap-3" onSubmit={(e) => { e.preventDefault(); enter.mutate() }}>
          <p className="text-[13px]">We sent a 6-digit code {sent.channel === 'sms' ? 'by SMS to' : 'to'} <b>{sent.to}</b>. It works for 10 minutes.</p>
          <Field label="Code" htmlFor="my-code">
            <Input id="my-code" autoFocus inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} className="text-center font-mono text-lg tracking-[0.4em]" />
          </Field>
          <Button type="submit" loading={enter.isPending} disabled={code.length !== 6}>Sign in</Button>
          <button type="button" className="text-xs font-bold text-accent" onClick={() => { setSent(null); setCode('') }}>Use another number or email, or send a new code</button>
        </form>
      )}
    </Card>
  )
}

// ------------------------------------------------------------------ warranty

export function warrantyText(w: Warranty) {
  switch (w.state) {
    case 'active': return [`Under warranty until ${fmtDate(w.endsAt)}`, w.daysLeft != null ? `${w.daysLeft} days left` : '']
    case 'scheduled': return [`Warranty from ${fmtDate(w.startsAt)} to ${fmtDate(w.endsAt)}`, 'It starts on its own on that day']
    case 'expired': return [`Warranty ended on ${fmtDate(w.endsAt)}`, 'Service is still possible, at a charge']
    case 'not_started': return [`${w.months ? `${w.months}-month warranty` : 'Warranty'}, not started yet`, 'It starts when the product is sold']
    case 'not_sold': return [`${w.months ? `${w.months}-month warranty` : 'Warranty'}, not sold yet`, 'It starts when the product is sold']
    default: return ['No warranty on record', 'Ask the shop that sold it']
  }
}
function WarrantyLine({ w }: { w: Warranty }) {
  const [a, b] = warrantyText(w)
  return (
    <p className="flex items-start gap-2 text-[13px]">
      <ShieldCheck className={cn('mt-0.5 h-4 w-4 shrink-0', w.state === 'active' || w.state === 'scheduled' ? 'text-ok' : 'text-faint')} />
      <span><b>{a}</b>{b && <span className="block text-xs text-dim">{b}</span>}</span>
    </p>
  )
}

function WarrantyCheck() {
  const slug = useSlug()
  const [serial, setSerial] = useState('')
  const check = useMutation({ mutationFn: () => my<Check>(slug, `/warranty/${encodeURIComponent(serial.trim())}`), onError: () => undefined })
  return (
    <>
      <H1>Warranty check</H1>
      <Card>
        <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); check.mutate() }}>
          <Field label="Serial number" htmlFor="chk-serial" hint="On the product, its box or your bill" className="min-w-0 flex-1">
            <Input id="chk-serial" value={serial} onChange={(e) => setSerial(e.target.value.toUpperCase())} maxLength={80} autoFocus />
          </Field>
          <Button type="submit" loading={check.isPending} disabled={serial.trim().length < 3}><Search className="h-4 w-4" />Check</Button>
        </form>
        {check.error && <p className="mt-3 text-[13px] text-bad">{(check.error as Error).message}</p>}
        {check.data && (
          <div className="mt-4 grid gap-2 border-t border-line pt-4">
            <p className="text-[15px] font-extrabold">{check.data.name}</p>
            <p className="text-xs text-dim">{[check.data.brand, check.data.category, check.data.serial].filter(Boolean).join(' · ')}</p>
            <WarrantyLine w={check.data.warranty} />
            {check.data.replacedBy && <p className="text-[13px] text-dim">Replaced under warranty by serial {check.data.replacedBy}.</p>}
          </div>
        )}
      </Card>
    </>
  )
}

// ------------------------------------------------------------------ products

function Products() {
  const slug = useSlug()
  const q = useQuery({ queryKey: ['my', slug, 'products'], queryFn: () => my<Unit[]>(slug, '/products') })
  const [registering, setRegistering] = useState(false)
  const [asking, setAsking] = useState<Unit | null>(null)
  return (
    <>
      <H1 action={<Button size="sm" variant="secondary" onClick={() => setRegistering(true)}>Register a product</Button>}>My products</H1>
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !q.data ? <SkeletonRows rows={3} /> : !q.data.length ? (
        <Card>
          <Empty title="No products yet">Products bought with your number or email show here. Bought with another one, or got it as a gift? Register it with its serial number and the bill number.</Empty>
        </Card>
      ) : (
        <div className="grid gap-3">
          {q.data.map((u) => (
            <Card key={u.id}>
              <div className="flex items-start gap-2">
                <span className="min-w-0 flex-1">
                  <b className="text-[15px]">{u.name}</b>
                  <span className="block text-xs text-dim">{[u.brand, u.serial].filter(Boolean).join(' · ')}</span>
                </span>
                {u.status === 'with_service' && <Badge tone="info">With service</Badge>}
                {u.status === 'replaced' && <Badge>Replaced</Badge>}
              </div>
              <div className="mt-3 grid gap-2">
                <WarrantyLine w={u.warranty} />
                <p className="text-xs text-dim">
                  {u.shop ? `Bought at ${u.shop}` : 'Bought'}
                  {u.bill ? ` · bill ${u.bill.number} of ${fmtDate(u.bill.date)}` : u.soldAt ? ` on ${fmtDate(u.soldAt)}` : ''}
                  {u.registered ? ' · registered by you' : ''}
                </p>
                {u.replacedBy && <p className="text-xs text-dim">Replaced by serial {u.replacedBy}.</p>}
              </div>
              <div className="mt-3 flex flex-wrap justify-end gap-2">
                {u.openRequest ? (
                  <Link to={`/my/${slug}/requests/${u.openRequest.id}`} className="inline-flex items-center gap-2 text-[13px] font-bold text-accent">
                    Request {u.openRequest.number} <RequestBadge state={u.openRequest.state} />
                  </Link>
                ) : u.canRequest ? (
                  <Button size="sm" onClick={() => setAsking(u)}><Wrench className="h-4 w-4" />Ask for service</Button>
                ) : null}
              </div>
            </Card>
          ))}
        </div>
      )}
      {registering && <Register onClose={() => setRegistering(false)} />}
      {asking && <AskForService unit={asking} onClose={() => setAsking(null)} />}
    </>
  )
}

function Register({ onClose }: { onClose: () => void }) {
  const slug = useSlug()
  const qc = useQueryClient()
  const [v, setV] = useState({ serial: '', billNumber: '' })
  const m = useMutation({
    mutationFn: () => my<Unit>(slug, '/products/register', { body: { serial: v.serial.trim(), billNumber: v.billNumber.trim() } }),
    onSuccess: (u) => { toast.success(`${u.name} is registered to you`); qc.invalidateQueries({ queryKey: ['my', slug, 'products'] }); onClose() },
    onError: fail,
  })
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="Register a product" description="Its serial number and the number of the bill it was sold on, both on your bill." footer={<Button loading={m.isPending} disabled={v.serial.trim().length < 3 || !v.billNumber.trim()} onClick={() => m.mutate()}>Register</Button>}>
      <div className="grid gap-3">
        <Field label="Serial number" htmlFor="reg-serial"><Input id="reg-serial" value={v.serial} onChange={(e) => setV({ ...v, serial: e.target.value.toUpperCase() })} maxLength={80} autoFocus /></Field>
        <Field label="Bill number" htmlFor="reg-bill"><Input id="reg-bill" value={v.billNumber} onChange={(e) => setV({ ...v, billNumber: e.target.value })} maxLength={40} /></Field>
      </div>
    </Dialog>
  )
}

type Upload = { id: string; name: string; url: string; mime: string }

function AskForService({ unit, onClose }: { unit: Unit; onClose: () => void }) {
  const slug = useSlug()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const me = useQuery({ queryKey: ['my', slug, 'me'], queryFn: () => my<Me>(slug, '/me') })
  const [v, setV] = useState({ kind: 'repair' as 'repair' | 'replacement', problem: '', method: 'carry_in' as keyof typeof METHOD, to: 'dealer' as 'dealer' | 'company', name: '', phone: '', email: '', address: '' })
  const [files, setFiles] = useState<Upload[]>([])
  const [uploading, setUploading] = useState(false)
  // Their details, once known.
  useEffect(() => {
    if (!me.data) return
    setV((x) => ({ ...x, name: x.name || me.data!.name, phone: x.phone || (me.data!.phone || me.data!.contact.phone || '').replace(/^\+91/, ''), email: x.email || me.data!.email || me.data!.contact.email, address: x.address || me.data!.address }))
  }, [me.data])
  const addFiles = async (list: FileList | null) => {
    if (!list?.length) return
    setUploading(true)
    try {
      for (const f of [...list].slice(0, 5 - files.length)) {
        const form = new FormData()
        form.append('file', f)
        const up = await my<Upload>(slug, '/files', { form })
        setFiles((x) => [...x, up])
      }
    } catch (e) {
      fail(e)
    } finally {
      setUploading(false)
    }
  }
  const m = useMutation({
    mutationFn: () => my<CustomerRequest>(slug, '/requests', { body: {
      unitId: unit.id, kind: v.kind, problem: v.problem.trim(), method: v.method, to: unit.shop ? v.to : 'company',
      contact: { name: v.name.trim(), phone: v.phone.trim(), email: v.email.trim() || undefined, address: v.address.trim() || undefined }, fileIds: files.map((f) => f.id),
    } }),
    onSuccess: (r) => {
      toast.success(`Request ${r.number} sent`)
      qc.invalidateQueries({ queryKey: ['my', slug] })
      onClose()
      navigate(`/my/${slug}/requests/${r.id}`)
    },
    onError: fail,
  })
  const ready = v.problem.trim().length >= 10 && v.name.trim().length >= 2 && v.phone.trim().length >= 6 && !uploading
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="Ask for service" description={`${unit.name} · ${unit.serial}`} footer={<Button loading={m.isPending} disabled={!ready} onClick={() => m.mutate()}>Send the request</Button>}>
      <div className="grid gap-3">
        <Segmented label="What you need" value={v.kind} onChange={(kind) => setV({ ...v, kind })} options={[{ value: 'repair', label: KIND.repair }, { value: 'replacement', label: KIND.replacement }]} />
        <Field label="What is wrong" htmlFor="sr-problem"><Textarea id="sr-problem" rows={3} maxLength={1000} value={v.problem} onChange={(e) => setV({ ...v, problem: e.target.value })} placeholder="What happens, since when" /></Field>
        <Field label="How" htmlFor="sr-method">
          <Select id="sr-method" value={v.method} onChange={(e) => setV({ ...v, method: e.target.value as keyof typeof METHOD })}>
            {Object.entries(METHOD).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </Select>
        </Field>
        {unit.shop && <Segmented label="Send it to" value={v.to} onChange={(to) => setV({ ...v, to })} options={[{ value: 'dealer', label: unit.shop }, { value: 'company', label: 'The service team' }]} />}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Your name" htmlFor="sr-name"><Input id="sr-name" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} maxLength={120} /></Field>
          <Field label="Phone" htmlFor="sr-phone"><Input id="sr-phone" inputMode="tel" value={v.phone} onChange={(e) => setV({ ...v, phone: e.target.value })} maxLength={20} /></Field>
          <Field label="Email" htmlFor="sr-email"><Input id="sr-email" type="email" value={v.email} onChange={(e) => setV({ ...v, email: e.target.value })} maxLength={160} /></Field>
          <Field label="Address" htmlFor="sr-address"><Input id="sr-address" value={v.address} onChange={(e) => setV({ ...v, address: e.target.value })} maxLength={300} /></Field>
        </div>
        <div>
          <p className="mb-1.5 text-xs font-bold text-dim">Photos ({files.length} of 5)</p>
          <div className="flex flex-wrap gap-2">
            {files.map((f) => (
              <span key={f.id} className="relative">
                {f.mime.startsWith('image/') ? <img src={f.url} alt={f.name} className="h-16 w-16 rounded-xl border border-line object-cover" /> : <span className="grid h-16 w-16 place-items-center rounded-xl border border-line"><FileText className="h-5 w-5" /></span>}
                <button type="button" aria-label={`Remove ${f.name}`} onClick={() => setFiles((x) => x.filter((y) => y.id !== f.id))} className="absolute -right-1.5 -top-1.5 grid h-5 w-5 place-items-center rounded-full bg-fg text-surface"><X className="h-3 w-3" /></button>
              </span>
            ))}
            {files.length < 5 && (
              <label className="grid h-16 w-16 cursor-pointer place-items-center rounded-xl border border-dashed border-line text-faint hover:text-fg">
                {uploading ? <Loader2 className="h-5 w-5 animate-spin" /> : <ImagePlus className="h-5 w-5" />}
                <span className="sr-only">Add a photo</span>
                <input type="file" accept="image/jpeg,image/png,image/webp,application/pdf" multiple className="sr-only" onChange={(e) => { addFiles(e.target.files); e.target.value = '' }} />
              </label>
            )}
          </div>
        </div>
      </div>
    </Dialog>
  )
}

// ------------------------------------------------------------------ service requests

function Requests() {
  const slug = useSlug()
  const q = useQuery({ queryKey: ['my', slug, 'requests'], queryFn: () => my<CustomerRequest[]>(slug, '/requests') })
  return (
    <>
      <H1>Service requests</H1>
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !q.data ? <SkeletonRows rows={3} /> : !q.data.length ? (
        <Card><Empty title="No requests yet">Ask for service from a product on My products.</Empty></Card>
      ) : (
        <div className="grid gap-3">
          {q.data.map((r) => (
            <Link key={r.id} to={`/my/${slug}/requests/${r.id}`} className="block rounded-2xl border border-line bg-surface p-4 text-[13.5px] hover:border-accent">
              <span className="flex items-start gap-2">
                <span className="min-w-0 flex-1"><b>{r.number}</b> <span className="text-dim">· {r.name}</span><span className="block text-xs text-faint">{fmtDate(r.createdAt)} · to {r.to.name}</span></span>
                <RequestBadge state={r.state} />
              </span>
            </Link>
          ))}
        </div>
      )}
    </>
  )
}

function RequestPage() {
  const slug = useSlug()
  const { id = '' } = useParams()
  const q = useQuery({ queryKey: ['my', slug, 'requests', id], queryFn: () => my<CustomerRequest>(slug, `/requests/${id}`) })
  return (
    <>
      <H1 action={<Link to={`/my/${slug}/requests`} className="text-xs font-bold text-accent">All requests</Link>}>Service request</H1>
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !q.data ? <SkeletonRows rows={3} /> : (
        <>
          <p className="mb-2 text-[13px] text-dim">Sent to <b className="text-fg">{q.data.to.name}</b>. You get a notice at each step.</p>
          <RequestCard r={{ ...q.data, history: q.data.history.length > 1 ? q.data.history : [] }} staff={false} />
          {q.data.history.length <= 1 && <p className="mt-2 text-xs text-faint">Sent {fmtDateTime(q.data.createdAt)}. Waiting for {q.data.to.name}.</p>}
        </>
      )}
    </>
  )
}

// ------------------------------------------------------------------ messages

/** Conversations with the shop that sold them something, or the company's service team. */
function Messages() {
  const slug = useSlug()
  const { id = null } = useParams()
  const navigate = useNavigate()
  const source: Source = {
    key: ['my', slug, 'messages'],
    list: (q) => my<{ items: Row[]; unread: number }>(slug, `/messages${qs({ q: q.q })}`),
    open: (cid) => my<Thread>(slug, `/messages/${cid}`),
    send: (cid, body) => my<Thread>(slug, `/messages/${cid}`, { body }),
    start: (body) => my<Thread>(slug, '/messages', { body }),
    contacts: (q) => my<Contact[]>(slug, `/messages/contacts${qs({ q })}`),
    upload: (f) => { const form = new FormData(); form.append('file', f, f.name); return my<FileView>(slug, '/files', { form }) },
    poll: 15_000,
  }
  return (
    <>
      <H1>Messages</H1>
      <p className="-mt-2 mb-3 text-[13px] text-dim">Write to the shop that sold you a product, or to our service team. Photos and PDFs can go with a message.</p>
      <Inbox source={source} selected={id} onSelect={(c) => navigate(c ? `/my/${slug}/messages/${c}` : `/my/${slug}/messages`)} />
    </>
  )
}

// ------------------------------------------------------------------ bills

function Bills() {
  const slug = useSlug()
  const q = useQuery({ queryKey: ['my', slug, 'bills'], queryFn: () => my<Bill[]>(slug, '/invoices') })
  const open = useMutation({
    mutationFn: async (b: Bill) => {
      const tab = window.open('', '_blank')
      const res = await my<Response>(slug, `/invoices/${b.id}/pdf`, { raw: true })
      const url = URL.createObjectURL(await res.blob())
      if (tab) tab.location.href = url
      else window.location.href = url
    },
    onError: fail,
  })
  return (
    <>
      <H1>My bills</H1>
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !q.data ? <SkeletonRows rows={3} /> : !q.data.length ? (
        <Card><Empty title="No bills yet">Bills from our shops with your number or email show here.</Empty></Card>
      ) : (
        <div className="grid gap-3">
          {q.data.map((b) => (
            <Card key={b.id}>
              <div className="flex items-start gap-2">
                <span className="min-w-0 flex-1">
                  <b>{b.number}</b> <span className="text-dim">· {fmtDate(b.date)}</span>
                  <span className="block text-xs text-dim">{b.shop || 'Shop'} · {b.items} item{b.items === 1 ? '' : 's'}</span>
                </span>
                <b className="tabular-nums">{inr(b.total, { decimals: true })}</b>
              </div>
              <ul className="mt-2 space-y-0.5 text-xs text-dim">
                {b.lines.map((l, i) => <li key={i}>{l.qty} × {l.name}{l.serials.length ? ` (${l.serials.join(', ')})` : ''}</li>)}
              </ul>
              <div className="mt-3 flex items-center justify-between gap-2">
                <span className="text-xs text-faint">{b.paid >= b.total ? `Paid · ${b.mode}` : `Paid ${inr(b.paid, { decimals: true })} of ${inr(b.total, { decimals: true })}`}</span>
                <Button size="sm" variant="secondary" loading={open.isPending && open.variables?.id === b.id} onClick={() => open.mutate(b)}><FileText className="h-4 w-4" />Open the bill</Button>
              </div>
            </Card>
          ))}
        </div>
      )}
    </>
  )
}

// ------------------------------------------------------------------ notices and profile

function Notices() {
  const slug = useSlug()
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['my', slug, 'notices'], queryFn: () => my<Notice[]>(slug, '/notices') })
  const unread = q.data?.some((n) => !n.read)
  useEffect(() => {
    if (!unread) return
    my(slug, '/notices/read', { body: {} }).then(() => qc.invalidateQueries({ queryKey: ['my', slug, 'me'] }), () => undefined)
  }, [unread, slug, qc])
  return (
    <>
      <H1>Notices</H1>
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !q.data ? <SkeletonRows rows={3} /> : !q.data.length ? (
        <Card><Empty title="Nothing yet">When something happens with your requests, you see it here.</Empty></Card>
      ) : (
        <ul className="grid gap-2">
          {q.data.map((n) => {
            const body = (
              <>
                <span className="flex items-start gap-2">
                  {!n.read && <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-accent" aria-label="New" />}
                  <b className="min-w-0 flex-1">{n.title}</b>
                  <span className="shrink-0 text-xs text-faint">{fmtDate(n.at)}</span>
                </span>
                {n.body && <span className="mt-0.5 block text-dim">{n.body}</span>}
              </>
            )
            return (
              <li key={n.id}>
                {n.link ? <Link to={`/my/${slug}${n.link}`} className="block rounded-2xl border border-line bg-surface p-3 text-[13.5px] hover:border-accent">{body}</Link> : <div className="rounded-2xl border border-line bg-surface p-3 text-[13.5px]">{body}</div>}
              </li>
            )
          })}
        </ul>
      )}
    </>
  )
}

function Profile({ onSignOut }: { onSignOut: () => void }) {
  const slug = useSlug()
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['my', slug, 'me'], queryFn: () => my<Me>(slug, '/me') })
  const [v, setV] = useState<{ name: string; address: string; other: string; promo: 'yes' | 'no' | null } | null>(null)
  useEffect(() => {
    if (q.data && !v) setV({ name: q.data.name, address: q.data.address, other: q.data.signedInBy === 'phone' ? q.data.contact.email : q.data.contact.phone, promo: q.data.promo })
  }, [q.data, v])
  const save = useMutation({
    mutationFn: () => my<Me>(slug, '/me', { method: 'PATCH', body: {
      ...(v!.name.trim() ? { name: v!.name.trim() } : {}), address: v!.address.trim(),
      ...(q.data!.signedInBy === 'phone' ? { contactEmail: v!.other.trim() } : { contactPhone: v!.other.trim() }),
      ...(v!.promo ? { promo: v!.promo } : {}),
    } }),
    onSuccess: (me) => { qc.setQueryData(['my', slug, 'me'], me); toast.success('Saved') },
    onError: fail,
  })
  const everywhere = useMutation({ mutationFn: () => my(slug, '/sign-out', { body: {} }), onSuccess: onSignOut, onError: fail })
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />
  if (!q.data || !v) return <SkeletonRows rows={4} />
  const me = q.data
  return (
    <>
      <H1>Profile</H1>
      <Card>
        <p className="mb-3 text-[13px] text-dim">Signed in with {me.phone ? <b className="text-fg">{me.phone}</b> : <b className="text-fg">{me.email}</b>}.</p>
        <div className="grid gap-3">
          <Field label="Name" htmlFor="pf-name"><Input id="pf-name" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} maxLength={120} /></Field>
          <Field label={me.signedInBy === 'phone' ? 'Email' : 'Phone'} htmlFor="pf-other" hint="For the service team to reach you">
            <Input id="pf-other" type={me.signedInBy === 'phone' ? 'email' : 'tel'} value={v.other} onChange={(e) => setV({ ...v, other: e.target.value })} maxLength={160} />
          </Field>
          <Field label="Address" htmlFor="pf-address"><Textarea id="pf-address" rows={2} value={v.address} onChange={(e) => setV({ ...v, address: e.target.value })} maxLength={300} /></Field>
          <div>
            <p className="mb-1.5 text-xs font-bold text-dim">Offers, new products and festival invitations from {me.company.name}</p>
            <Segmented label="Offers and invitations" value={v.promo ?? ('' as 'yes')} onChange={(promo) => setV({ ...v, promo })} options={[{ value: 'yes', label: 'Yes, send them' }, { value: 'no', label: 'No, thanks' }]} />
            <p className="mt-1 text-xs text-faint">Messages about your own products and requests come either way.</p>
          </div>
          <div className="flex justify-end"><Button loading={save.isPending} onClick={() => save.mutate()}>Save</Button></div>
        </div>
      </Card>
      <Card className="mt-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="min-w-0 flex-1 text-[13px] text-dim">{me.company.phone || me.company.email ? `Questions? ${[me.company.phone, me.company.email].filter(Boolean).join(' · ')}` : ''}</span>
          <Button variant="ghost" onClick={onSignOut}><LogOut className="h-4 w-4" />Sign out</Button>
          <Button variant="ghost" loading={everywhere.isPending} onClick={() => everywhere.mutate()}>Sign out on every device</Button>
        </div>
      </Card>
    </>
  )
}
