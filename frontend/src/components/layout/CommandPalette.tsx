import { useEffect, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Command } from 'cmdk'
import * as D from '@radix-ui/react-dialog'
import {
  CheckSquare,
  Clock,
  Contact,
  CornerDownLeft,
  FileText,
  Loader2,
  Moon,
  Package,
  Receipt,
  Search,
  Sparkles,
  Sun,
  Target,
  UserPlus,
  Wrench,
} from 'lucide-react'
import { get, qs } from '@/lib/api'
import type { SearchHit } from '@/lib/types'
import { useAuth, useCan } from '@/store/auth'
import { isDark, useUi } from '@/store/ui'
import { visibleNav } from './nav'

const ICON: Record<string, typeof Target> = { lead: Target, customer: Contact, service: Wrench, quotation: FileText, invoice: Receipt, document: FileText, product: Package, task: CheckSquare }
/** Result groups, in the order they are listed. Billing documents split into quotations, invoices and the rest. */
const GROUPS: [string, string][] = [
  ['lead', 'Leads'],
  ['customer', 'Customers'],
  ['service', 'Service jobs'],
  ['quotation', 'Quotations'],
  ['invoice', 'Invoices'],
  ['document', 'Other documents'],
  ['product', 'Products'],
  ['task', 'Tasks'],
]
const groupOf = (h: SearchHit) => (h.kind !== 'document' ? h.kind : h.docType === 'quotation' ? 'quotation' : h.docType === 'invoice' || h.docType === 'proforma' ? 'invoice' : 'document')
const RECENT_KEY = 'palette:recent'
const HEADING =
  'px-1 [&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:pb-1.5 [&_[cmdk-group-heading]]:pt-2.5 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-bold [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-wider [&_[cmdk-group-heading]]:text-faint'

function useDebounced<T>(v: T, ms = 180) {
  const [d, setD] = useState(v)
  useEffect(() => {
    const t = setTimeout(() => setD(v), ms)
    return () => clearTimeout(t)
  }, [v, ms])
  return d
}

type Cmd = { id: string; label: string; hint: string; icon: typeof Target; run: () => void }

/**
 * Spotlight (Ctrl/⌘+K): commands, pages and permission-filtered search across leads, customers, service
 * jobs, quotations, invoices, products and tasks, plus recently visited records. Arrow keys move, Enter opens.
 */
export function CommandPalette() {
  const { paletteOpen, setPalette, openQuick, setHelp, theme, setTheme } = useUi()
  const profile = useAuth((s) => s.profile)
  const can = useCan()
  const navigate = useNavigate()
  const [q, setQ] = useState('')
  const dq = useDebounced(q.trim())
  const { data, isFetching } = useQuery({
    queryKey: ['search', dq],
    queryFn: ({ signal }) => get<SearchHit[]>(`/search${qs({ q: dq })}`, signal),
    enabled: paletteOpen && dq.length >= 2,
    staleTime: 10_000,
  })
  // Kept per login: on a shared computer the next person must not see what the last one opened.
  const recentKey = `${RECENT_KEY}:${profile?.user.id ?? ''}`
  const recent: SearchHit[] = (() => {
    try {
      return JSON.parse(localStorage.getItem(recentKey) || '[]')
    } catch {
      return []
    }
  })()
  const close = () => {
    setPalette(false)
    setQ('')
  }
  const go = (link: string, hit?: SearchHit) => {
    if (hit) localStorage.setItem(recentKey,JSON.stringify([hit, ...recent.filter((r) => r.id !== hit.id)].slice(0, 6)))
    close()
    navigate(link)
  }
  const dark = isDark(theme)
  // Only what this person may do: the same permissions as the top bar's "Create new" menu.
  const commands = (
    [
      can('leads.create') && { id: 'lead', label: 'Capture a lead', hint: 'New lead', icon: Target, run: () => openQuick('lead') },
      can('services.create') && { id: 'service', label: 'Log a service job', hint: 'New service ticket', icon: Wrench, run: () => openQuick('service') },
      can('billing.create') && { id: 'quotation', label: 'Send a quotation', hint: 'New quotation', icon: FileText, run: () => openQuick('quotation') },
      can('customers.create') && { id: 'customer', label: 'Add a customer', hint: 'New customer', icon: UserPlus, run: () => openQuick('customer') },
      can('tasks.create') && { id: 'task', label: 'Add a to-do', hint: 'New task', icon: CheckSquare, run: () => openQuick('task') },
      { id: 'mango', label: 'Ask Mango', hint: 'What should I do next?', icon: Sparkles, run: () => setHelp(true) },
      { id: 'theme', label: dark ? 'Switch to light theme' : 'Switch to dark theme', hint: 'Appearance', icon: dark ? Sun : Moon, run: () => setTheme(dark ? 'light' : 'dark') },
    ].filter(Boolean) as Cmd[]
  ).filter((c) => !q || `${c.label} ${c.hint}`.toLowerCase().includes(q.trim().toLowerCase()))
  const pages = visibleNav(profile).filter((n) => !q || n.label.toLowerCase().includes(q.trim().toLowerCase()))
  const groups = (data || []).reduce<Record<string, SearchHit[]>>((a, h) => ((a[groupOf(h)] ||= []).push(h), a), {})

  return (
    <D.Root open={paletteOpen} onOpenChange={(o) => (o ? setPalette(true) : close())}>
      <D.Portal>
        <D.Overlay className="scrim fixed inset-0 z-50 bg-[var(--scrim)] backdrop-blur-[3px]" />
        <D.Content className="glass-frosted dlg fixed left-1/2 top-[11vh] z-50 w-[calc(100vw-24px)] max-w-[640px] -translate-x-1/2 overflow-hidden rounded-[26px] outline-none">
          <D.Title className="sr-only">Search</D.Title>
          <D.Description className="sr-only">Run a command or jump to pages, leads, customers, service jobs, quotations, invoices, products and tasks</D.Description>
          <Command shouldFilter={false} label="Global search" loop>
            <div className="flex items-center gap-3 border-b border-line px-5">
              <Search className="h-5 w-5 shrink-0 text-accent" />
              <Command.Input
                value={q}
                onValueChange={setQ}
                autoFocus
                placeholder="Search or type a command…"
                className="h-16 min-w-0 flex-1 bg-transparent text-[17px] font-semibold outline-none placeholder:font-medium placeholder:text-faint"
              />
              {isFetching && <Loader2 className="h-4 w-4 animate-spin text-faint" />}
              <kbd className="hidden rounded-md border border-line px-1.5 py-0.5 text-[10.5px] font-bold text-faint sm:block">Esc</kbd>
            </div>
            <Command.List className="max-h-[min(60vh,520px)] overflow-y-auto overscroll-contain p-2">
              <Command.Empty className="py-10 text-center text-[13px] text-faint">{dq.length < 2 ? 'Type at least 2 characters to search records' : 'No matching records'}</Command.Empty>
              {commands.length > 0 && (
                <Command.Group heading="Commands" className={HEADING}>
                  {commands.map((c) => (
                    <Row
                      key={c.id}
                      value={`cmd:${c.id}`}
                      onSelect={() => {
                        close()
                        c.run()
                      }}
                      icon={<c.icon className="h-4 w-4" />}
                      title={c.label}
                      sub={c.hint}
                      accent
                    />
                  ))}
                </Command.Group>
              )}
              {!q && recent.length > 0 && (
                <Command.Group heading="Recently visited" className={HEADING}>
                  {recent.map((h) => (
                    <Row key={`r${h.id}`} value={`recent:${h.id}`} onSelect={() => go(h.link, h)} icon={<Clock className="h-4 w-4" />} title={h.title} sub={h.sub} />
                  ))}
                </Command.Group>
              )}
              {pages.length > 0 && (
                <Command.Group heading="Pages" className={HEADING}>
                  {pages.map((p) => (
                    <Row key={p.to} value={`page:${p.to}`} onSelect={() => go(p.to)} icon={<p.icon className="h-4 w-4" />} title={p.label} />
                  ))}
                </Command.Group>
              )}
              {GROUPS.filter(([k]) => groups[k]?.length).map(([k, heading]) => (
                <Command.Group key={k} heading={heading} className={HEADING}>
                  {groups[k].map((h) => {
                    const I = ICON[k] || Search
                    return <Row key={h.kind + h.id} value={`${h.kind}:${h.id}`} onSelect={() => go(h.link, h)} icon={<I className="h-4 w-4" />} title={h.title} sub={h.sub} />
                  })}
                </Command.Group>
              ))}
            </Command.List>
          </Command>
          <div className="hidden items-center gap-4 border-t border-line px-5 py-2.5 text-[11.5px] font-semibold text-faint sm:flex">
            <span className="flex items-center gap-1.5">
              <Kbd>↑</Kbd>
              <Kbd>↓</Kbd> to move
            </span>
            <span className="flex items-center gap-1.5">
              <Kbd>
                <CornerDownLeft className="h-3 w-3" />
              </Kbd>{' '}
              to open
            </span>
            <span className="ml-auto">Results follow your access</span>
          </div>
        </D.Content>
      </D.Portal>
    </D.Root>
  )
}

function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="grid h-5 min-w-5 place-items-center rounded-md border border-line bg-surface px-1 font-sans text-[10.5px] font-bold">{children}</kbd>
}

function Row({ onSelect, icon, title, sub, value, accent }: { onSelect: () => void; icon: ReactNode; title: string; sub?: string; value: string; accent?: boolean }) {
  return (
    <Command.Item
      onSelect={onSelect}
      value={value}
      className="group flex cursor-pointer items-center gap-3 rounded-2xl px-3 py-2.5 text-[13.5px] transition-colors duration-150 data-[selected=true]:bg-[color-mix(in_srgb,var(--accent)_11%,transparent)]"
    >
      <span
        className={
          accent
            ? 'grid h-8 w-8 shrink-0 place-items-center rounded-xl bg-accent bg-[image:var(--accent-grad)] text-accent-fg shadow-[inset_0_1px_0_rgba(255,255,255,0.3)]'
            : 'grid h-8 w-8 shrink-0 place-items-center rounded-xl bg-tint text-accent'
        }
      >
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <b className="block truncate font-bold">{title}</b>
        {sub && <span className="block truncate text-xs text-dim">{sub}</span>}
      </span>
      <CornerDownLeft className="h-3.5 w-3.5 shrink-0 text-faint opacity-0 group-data-[selected=true]:opacity-100" />
    </Command.Item>
  )
}
