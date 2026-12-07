import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Command } from 'cmdk'
import * as D from '@radix-ui/react-dialog'
import { Clock, Contact, FileText, Loader2, Package, Search, Target, Wrench, CheckSquare } from 'lucide-react'
import { get, qs } from '@/lib/api'
import type { SearchHit } from '@/lib/types'
import { useAuth } from '@/store/auth'
import { useUi } from '@/store/ui'
import { visibleNav } from './nav'

const ICON: Record<string, typeof Target> = { lead: Target, customer: Contact, service: Wrench, document: FileText, product: Package, task: CheckSquare }
const RECENT_KEY = 'palette:recent'

function useDebounced<T>(v: T, ms = 180) {
  const [d, setD] = useState(v)
  useEffect(() => {
    const t = setTimeout(() => setD(v), ms)
    return () => clearTimeout(t)
  }, [v, ms])
  return d
}

/** Ctrl/⌘+K command palette: pages + permission-filtered global search + recently visited. */
export function CommandPalette() {
  const { paletteOpen, setPalette } = useUi()
  const profile = useAuth((s) => s.profile)
  const navigate = useNavigate()
  const [q, setQ] = useState('')
  const dq = useDebounced(q.trim())
  const { data, isFetching } = useQuery({
    queryKey: ['search', dq],
    queryFn: ({ signal }) => get<SearchHit[]>(`/search${qs({ q: dq })}`, signal),
    enabled: paletteOpen && dq.length >= 2,
    staleTime: 10_000,
  })
  const recent: SearchHit[] = (() => {
    try {
      return JSON.parse(localStorage.getItem(RECENT_KEY) || '[]')
    } catch {
      return []
    }
  })()
  const go = (link: string, hit?: SearchHit) => {
    if (hit) localStorage.setItem(RECENT_KEY, JSON.stringify([hit, ...recent.filter((r) => r.id !== hit.id)].slice(0, 6)))
    setPalette(false)
    setQ('')
    navigate(link)
  }
  const pages = visibleNav(profile).filter((n) => !q || n.label.toLowerCase().includes(q.toLowerCase()))
  const groups = (data || []).reduce<Record<string, SearchHit[]>>((a, h) => ((a[h.kind] ||= []).push(h), a), {})

  return (
    <D.Root open={paletteOpen} onOpenChange={setPalette}>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-50 bg-black/40 backdrop-blur-[2px]" />
        <D.Content className="fixed left-1/2 top-[12vh] z-50 w-[calc(100vw-24px)] max-w-xl -translate-x-1/2 overflow-hidden rounded-[22px] border border-line bg-surface shadow-pop">
          <D.Title className="sr-only">Search</D.Title>
          <D.Description className="sr-only">Jump to pages, leads, customers, tickets and documents</D.Description>
          <Command shouldFilter={false} label="Global search">
            <div className="flex items-center gap-2.5 border-b border-line px-4">
              <Search className="h-5 w-5 text-faint" />
              <Command.Input value={q} onValueChange={setQ} autoFocus placeholder="Jump to pages, leads, customers, tickets…" className="h-14 flex-1 bg-transparent text-[15px] outline-none placeholder:text-faint" />
              {isFetching && <Loader2 className="h-4 w-4 animate-spin text-faint" />}
            </div>
            <Command.List className="max-h-[60vh] overflow-y-auto p-2">
              <Command.Empty className="py-8 text-center text-[13px] text-faint">{dq.length < 2 ? 'Type at least 2 characters to search records' : 'No matching records'}</Command.Empty>
              {!q && recent.length > 0 && (
                <Command.Group heading="Recently visited" className="px-1 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-bold [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-wider [&_[cmdk-group-heading]]:text-faint">
                  {recent.map((h) => (
                    <Row key={`r${h.id}`} onSelect={() => go(h.link, h)} icon={<Clock className="h-4 w-4" />} title={h.title} sub={h.sub} />
                  ))}
                </Command.Group>
              )}
              {pages.length > 0 && (
                <Command.Group heading="Pages" className="px-1 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-bold [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-wider [&_[cmdk-group-heading]]:text-faint">
                  {pages.map((p) => (
                    <Row key={p.to} onSelect={() => go(p.to)} icon={<p.icon className="h-4 w-4" />} title={p.label} />
                  ))}
                </Command.Group>
              )}
              {Object.entries(groups).map(([kind, hits]) => (
                <Command.Group key={kind} heading={kind[0].toUpperCase() + kind.slice(1) + 's'} className="px-1 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-bold [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-wider [&_[cmdk-group-heading]]:text-faint">
                  {hits.map((h) => {
                    const I = ICON[h.kind] || Search
                    return <Row key={h.kind + h.id} onSelect={() => go(h.link, h)} icon={<I className="h-4 w-4" />} title={h.title} sub={h.sub} />
                  })}
                </Command.Group>
              ))}
            </Command.List>
          </Command>
        </D.Content>
      </D.Portal>
    </D.Root>
  )
}

function Row({ onSelect, icon, title, sub }: { onSelect: () => void; icon: React.ReactNode; title: string; sub?: string }) {
  return (
    <Command.Item onSelect={onSelect} value={title + (sub || '')} className="flex cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5 text-[13.5px] data-[selected=true]:bg-hover">
      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-tint text-accent">{icon}</span>
      <span className="min-w-0 flex-1">
        <b className="block truncate font-bold">{title}</b>
        {sub && <span className="block truncate text-xs text-dim">{sub}</span>}
      </span>
    </Command.Item>
  )
}
