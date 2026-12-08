import { Fragment, Suspense, useEffect, useRef, useState, type ReactNode } from 'react'
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { Bell, ChevronsLeft, ChevronsRight, LayoutGrid, LogOut, Moon, Plus, Search, Settings, Sun, Monitor, UserCog } from 'lucide-react'
import { Sheet } from '@/components/ui/dialog'
import { cn, APP_NAME, ago } from '@/lib/utils'
import { api, get, post } from '@/lib/api'
import { useAuth, useCan } from '@/store/auth'
import { useUi } from '@/store/ui'
import { disconnectSocket } from '@/lib/socket'
import type { Notification } from '@/lib/types'
import { visibleNav, navLabel, badgeText, NAV, type NavItem } from './nav'
import { Avatar, SkeletonRows } from '@/components/ui/misc'
import { Menu, MenuTrigger, MenuContent, MenuItem, MenuSep, MenuLabel } from '@/components/ui/menu'
import { Tip, TipProvider } from '@/components/ui/tooltip'
import { CommandPalette } from './CommandPalette'
import { QuickCreate } from './QuickCreate'
import { PlanBanner } from '@/features/plan/PlanBanner'
import { BackupReminder } from '@/features/backup/Backup'
import { PageBoundary } from '@/components/PageBoundary'
import { BranchSwitcher } from '@/features/settings/Branches'

/** Brand mark. `light` is the white tile used on the violet rail. */
export function Logo({ size = 36, light = false }: { size?: number; light?: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden>
      <rect width="64" height="64" rx="18" fill={light ? '#fff' : 'var(--accent)'} />
      <circle cx="32" cy="32" r="13" fill="none" stroke={light ? 'var(--accent)' : '#fff'} strokeWidth="5" />
      <circle cx="48" cy="18" r="6" fill="var(--accent-2)" />
    </svg>
  )
}

/**
 * Live counts of the visible menu entries that declare a `badge` (see NavBadge in nav.ts), by path.
 * The rail, the top tabs and the phone tab bar share the same queries.
 */
function useNavBadges(items: NavItem[]) {
  const withBadge = items.filter((n) => n.badge)
  const results = useQueries({
    queries: withBadge.map((n) => ({ queryKey: n.badge!.queryKey, queryFn: n.badge!.fetch, refetchInterval: n.badge!.refetchInterval ?? 120_000, staleTime: 10_000 })),
  })
  const counts = new Map<string, number>()
  withBadge.forEach((n, i) => {
    const v = results[i]?.data
    if (typeof v === 'number' && v > 0) counts.set(n.to, v)
  })
  return counts
}

const badgeSr = (n: NavItem, count: number) => (n.badge?.label ? n.badge.label(count) : `${count} new`)

/** The count pill (same look as the bell's). The text is for sighted users; links carry the spoken version. */
function NavCount({ n, className }: { n?: number; className?: string }) {
  if (!n) return null
  return (
    <span aria-hidden className={cn('grid h-4 min-w-4 place-items-center rounded-full bg-bad px-1 text-[10px] font-extrabold leading-none text-white', className)}>
      {badgeText(n)}
    </span>
  )
}

/** Violet rail inside the canvas: icons with tooltips, or icons with labels when widened. */
function Sidebar() {
  const profile = useAuth((s) => s.profile)
  const { pathname } = useLocation()
  const { collapsed, toggleCollapsed } = useUi()
  const items = visibleNav(profile)
  const badges = useNavBadges(items)
  // Longest matching entry is the active one (so /whatsapp/bulk does not also light up /whatsapp).
  const activeTo = items.filter((n) => pathname === n.to || pathname.startsWith(n.to + '/')).sort((a, b) => b.to.length - a.to.length)[0]?.to
  const rail = useRef<HTMLElement>(null)
  // Keep the current page's icon visible when the rail scrolls (long menus on short screens).
  useEffect(() => {
    rail.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest' })
  }, [activeTo, collapsed])
  return (
    <aside className={cn('no-print hidden shrink-0 py-4 pl-4 transition-[width] duration-200 md:flex', collapsed ? 'w-[96px]' : 'w-[252px]')}>
      <div className="flex min-h-0 flex-1 flex-col rounded-[30px] bg-sb px-3 py-5 shadow-[0_18px_40px_color-mix(in_srgb,var(--sb)_32%,transparent)]">
        <div className={cn('mb-6 flex items-center gap-2.5', collapsed ? 'justify-center' : 'px-1.5')}>
          <Logo light size={40} />
          {!collapsed && <span className="truncate text-[15px] font-extrabold tracking-tight text-white">{APP_NAME}</span>}
        </div>
        <nav ref={rail} className="-mx-1 flex flex-1 flex-col gap-1.5 overflow-y-auto px-1 py-1 [scrollbar-width:none]" aria-label="Main">
          {items.map((n) => {
            const label = navLabel(n, profile)
            const active = n.to === activeTo
            const count = badges.get(n.to)
            // A plain className string: the tooltip trigger merges classes as text, so no function form here.
            const link = (
              <Link
                to={n.to}
                aria-label={collapsed ? (count ? `${label}, ${badgeSr(n, count)}` : label) : undefined}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'relative flex h-11 shrink-0 items-center gap-3 rounded-2xl text-[13.5px] font-bold transition',
                  collapsed ? 'mx-auto w-11 justify-center' : 'px-3',
                  active ? 'bg-white text-accent shadow-[0_10px_22px_rgba(20,20,70,0.2)]' : 'text-sb-text hover:bg-white/15 hover:text-white',
                )}
              >
                <n.icon className="h-5 w-5 shrink-0" />
                {!collapsed && <span className="truncate">{label}</span>}
                {!collapsed && count ? <span className="sr-only">, {badgeSr(n, count)}</span> : null}
                <NavCount n={count} className={collapsed ? 'absolute -right-1 -top-1' : 'ml-auto'} />
              </Link>
            )
            return collapsed ? <Tip key={n.to} label={label}>{link}</Tip> : <Fragment key={n.to}>{link}</Fragment>
          })}
        </nav>
        <button
          onClick={toggleCollapsed}
          className={cn('mt-3 flex h-10 items-center justify-center gap-2 rounded-2xl text-xs font-bold text-sb-text hover:bg-white/15 hover:text-white', collapsed && 'mx-auto w-11')}
          aria-label={collapsed ? 'Show menu labels' : 'Hide menu labels'}
        >
          {collapsed ? <ChevronsRight className="h-4 w-4" /> : <><ChevronsLeft className="h-4 w-4" /> Collapse</>}
        </button>
      </div>
    </aside>
  )
}

const iconBtn = 'relative grid h-11 w-11 shrink-0 place-items-center rounded-2xl text-dim transition hover:bg-surface hover:text-fg hover:shadow-panel'

function Bell_() {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const { data } = useQuery({ queryKey: ['notifications'], queryFn: () => get<{ items: Notification[]; unread: number }>('/notifications'), refetchInterval: 120_000 })
  const read = async (n?: Notification) => {
    await post(n ? `/notifications/${n.id}/read` : '/notifications/read')
    qc.invalidateQueries({ queryKey: ['notifications'] })
    if (n?.link) navigate(n.link)
  }
  return (
    <Menu>
      <MenuTrigger asChild>
        <button className={iconBtn} aria-label={`Notifications${data?.unread ? `, ${data.unread} unread` : ''}`}>
          <Bell className="h-5 w-5" />
          {!!data?.unread && <span className="absolute right-2 top-2 grid h-4 min-w-4 place-items-center rounded-full bg-bad px-1 text-[10px] font-extrabold text-white">{data.unread > 9 ? '9+' : data.unread}</span>}
        </button>
      </MenuTrigger>
      <MenuContent className="w-[340px] max-w-[calc(100vw-24px)]">
        <div className="flex items-center justify-between px-3 py-2">
          <b className="text-sm">Notifications</b>
          {!!data?.unread && (
            <button className="text-xs font-bold text-accent" onClick={() => read()}>
              Mark all read
            </button>
          )}
        </div>
        <div className="max-h-[60vh] overflow-y-auto">
          {!data?.items.length && <p className="px-3 py-8 text-center text-[13px] text-faint">You’re all caught up.</p>}
          {data?.items.map((n) => (
            <MenuItem key={n.id} onSelect={() => read(n)}>
              <span className={cn('mt-1 h-2 w-2 shrink-0 self-start rounded-full', n.readAt ? 'bg-transparent' : 'bg-accent')} />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-bold">{n.title}</span>
                {n.body && <span className="block truncate text-xs font-medium text-dim">{n.body}</span>}
                <span className="text-[11px] font-medium text-faint">{ago(n.createdAt)}</span>
              </span>
            </MenuItem>
          ))}
        </div>
      </MenuContent>
    </Menu>
  )
}

function UserMenu() {
  const profile = useAuth((s) => s.profile)
  const clear = useAuth((s) => s.clear)
  const { theme, setTheme } = useUi()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const logout = async () => {
    await api('/auth/logout', { method: 'POST', body: {} }).catch(() => undefined)
    disconnectSocket()
    clear()
    qc.clear()
    navigate('/login')
  }
  return (
    <Menu>
      <MenuTrigger asChild>
        <button className="shrink-0 rounded-full ring-4 ring-transparent transition hover:ring-tint" aria-label="Account menu">
          <Avatar name={profile?.user.name} src={profile?.user.photoUrl} />
        </button>
      </MenuTrigger>
      <MenuContent>
        <div className="px-3 py-2">
          <p className="truncate text-sm font-extrabold">{profile?.user.name}</p>
          <p className="truncate text-xs text-dim">
            {profile?.role.name} · {profile?.tenant.name}
          </p>
        </div>
        <MenuSep />
        <MenuItem onSelect={() => navigate('/profile')}>
          <UserCog className="h-4 w-4" /> Profile & security
        </MenuItem>
        <MenuLabel>Theme</MenuLabel>
        {([['light', Sun, 'Light'], ['dark', Moon, 'Dark'], ['system', Monitor, 'System']] as const).map(([k, I, l]) => (
          <MenuItem key={k} onSelect={() => setTheme(k)}>
            <I className="h-4 w-4" /> {l} {theme === k && <span className="ml-auto text-accent">✓</span>}
          </MenuItem>
        ))}
        <MenuSep />
        <MenuItem danger onSelect={logout}>
          <LogOut className="h-4 w-4" /> Sign out
        </MenuItem>
      </MenuContent>
    </Menu>
  )
}

/** Light / Dark pill switch (System stays available in the account menu). */
function ThemeSwitch() {
  const { theme, setTheme } = useUi()
  const dark = theme === 'dark' || (theme === 'system' && typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches)
  return (
    <div className="hidden shrink-0 rounded-2xl bg-s2 p-1 lg:flex" role="radiogroup" aria-label="Theme">
      {([['light', Sun, 'Light'], ['dark', Moon, 'Dark']] as const).map(([k, I, l]) => {
        const on = k === 'dark' ? dark : !dark
        return (
          <button key={k} role="radio" aria-checked={on} onClick={() => setTheme(k)} className={cn('flex h-9 items-center gap-1.5 rounded-xl px-3 text-[13px] font-bold transition', on ? 'bg-accent text-white shadow-[0_6px_14px_color-mix(in_srgb,var(--accent)_35%,transparent)]' : 'text-dim hover:text-fg')}>
            <I className="h-4 w-4" /> {l}
          </button>
        )
      })}
    </div>
  )
}

/** Up to three favourite places as top tabs (whichever of these the person can open). */
const TOP_TABS = ['/dashboard', '/todo', '/chat', '/leads', '/services']

function Topbar() {
  const { pathname } = useLocation()
  const setPalette = useUi((s) => s.setPalette)
  const openQuick = useUi((s) => s.openQuick)
  const can = useCan()
  const profile = useAuth((s) => s.profile)
  // Longest matching prefix, so /billing/new does not match a shorter unrelated entry.
  const current = NAV.filter((n) => pathname === n.to || pathname.startsWith(n.to + '/')).sort((a, b) => b.to.length - a.to.length)[0]
  const visible = visibleNav(profile)
  const tabs = TOP_TABS.map((to) => visible.find((n) => n.to === to)).filter((n): n is NonNullable<typeof n> => !!n).slice(0, 3)
  const badges = useNavBadges(tabs)
  const settingsTo = can('settings.manage') ? '/settings' : '/profile'
  const creates = [
    can('leads.create') && (['lead', 'New lead'] as const),
    can('services.create') && (['service', 'New service ticket'] as const),
    can('customers.create') && (['customer', 'New customer'] as const),
    can('tasks.create') && (['task', 'New to-do'] as const),
    can('billing.create') && (['quotation', 'New quotation'] as const),
  ].filter(Boolean) as [NonNullable<ReturnType<typeof useUi.getState>['quick']>, string][]
  return (
    <header className="no-print sticky top-0 z-20 flex items-center gap-2 bg-[color-mix(in_srgb,var(--bg)_86%,transparent)] px-4 py-3 backdrop-blur-xl md:gap-3 md:px-8 md:pb-3 md:pt-6">
      <div className="flex min-w-0 flex-1 items-center gap-2 md:hidden">
        <Logo size={32} />
        <span className="truncate font-extrabold">{current ? navLabel(current, profile) : APP_NAME}</span>
      </div>
      <nav className="mr-2 hidden shrink-0 items-center gap-6 xl:flex" aria-label="Favourites">
        {tabs.map((n) => (
          <NavLink key={n.to} to={n.to} className={({ isActive }) => cn('relative flex items-center gap-2 py-2 text-[15px] font-bold transition', isActive ? 'text-fg after:absolute after:inset-x-0 after:-bottom-0.5 after:h-[3px] after:rounded-full after:bg-ink dark:after:bg-accent' : 'text-dim hover:text-fg')}>
            <n.icon className="h-[18px] w-[18px]" /> {navLabel(n, profile)}
            {badges.get(n.to) ? <span className="sr-only">, {badgeSr(n, badges.get(n.to)!)}</span> : null}
            <NavCount n={badges.get(n.to)} />
          </NavLink>
        ))}
      </nav>
      <button onClick={() => setPalette(true)} className="hidden h-11 min-w-0 flex-1 items-center gap-2.5 rounded-2xl border border-line bg-surface px-4 text-[13px] text-faint transition hover:border-accent/40 md:flex md:max-w-[320px]" aria-label="Search (Ctrl+K)">
        <Search className="h-[18px] w-[18px]" />
        <span className="flex-1 truncate text-left">Search or type command</span>
        <kbd className="rounded-md bg-s2 px-1.5 py-0.5 text-[11px] font-bold text-dim">{navigator.platform.includes('Mac') ? '⌘K' : 'Ctrl K'}</kbd>
      </button>
      <div className="hidden flex-1 md:block" />
      <button onClick={() => setPalette(true)} className={cn(iconBtn, 'md:hidden')} aria-label="Search">
        <Search className="h-5 w-5" />
      </button>
      <BranchSwitcher className="hidden sm:flex" />
      <ThemeSwitch />
      <Bell_ />
      <NavLink to={settingsTo} className={cn(iconBtn, 'hidden sm:grid')} aria-label="Settings">
        <Settings className="h-5 w-5" />
      </NavLink>
      {creates.length > 0 && (
        <Menu>
          <MenuTrigger asChild>
            <button className="flex h-11 shrink-0 items-center gap-2 rounded-2xl bg-ink px-3 text-[13px] font-bold text-ink-fg shadow-[0_10px_24px_rgba(23,23,60,0.22)] transition hover:brightness-125 sm:px-5" aria-label="Create new">
              <Plus className="h-5 w-5 sm:h-4 sm:w-4" /> <span className="hidden sm:inline">Create new</span>
            </button>
          </MenuTrigger>
          <MenuContent>
            {creates.map(([k, l]) => (
              <MenuItem key={k} onSelect={() => openQuick(k)}>
                <Plus className="h-4 w-4" /> {l}
              </MenuItem>
            ))}
          </MenuContent>
        </Menu>
      )}
      <UserMenu />
    </header>
  )
}

function BottomNav() {
  const profile = useAuth((s) => s.profile)
  const [moreOpen, setMoreOpen] = useState(false)
  const { pathname } = useLocation()
  const all = visibleNav(profile)
  const items = all.filter((n) => n.mobile).slice(0, 4)
  const rest = all.filter((n) => !items.includes(n))
  const badges = useNavBadges(all)
  const hidden = rest.reduce((a, n) => a + (badges.get(n.to) || 0), 0)
  useEffect(() => setMoreOpen(false), [pathname])
  const tab = (active: boolean) => cn('flex flex-1 flex-col items-center gap-1 py-2 text-[10.5px] font-bold text-faint', active && 'text-accent')
  return (
    <>
      <nav className="no-print fixed inset-x-0 bottom-0 z-30 flex rounded-t-[26px] bg-surface/95 px-2 pb-[env(safe-area-inset-bottom)] shadow-[0_-10px_30px_rgba(76,74,180,0.1)] backdrop-blur md:hidden" aria-label="Mobile">
        {items.map((n) => (
          <NavLink key={n.to} to={n.to} className={({ isActive }) => tab(isActive)}>
            {({ isActive }) => (
              <>
                <span className={cn('relative grid h-8 w-12 place-items-center rounded-2xl transition', isActive && 'bg-tint')}>
                  <n.icon className="h-5 w-5" />
                  <NavCount n={badges.get(n.to)} className="absolute -top-1 right-0.5" />
                </span>
                {navLabel(n, profile).replace(' list', '')}
                {badges.get(n.to) ? <span className="sr-only">, {badgeSr(n, badges.get(n.to)!)}</span> : null}
              </>
            )}
          </NavLink>
        ))}
        <button onClick={() => setMoreOpen(true)} className={tab(rest.some((n) => pathname.startsWith(n.to)))} aria-haspopup="dialog">
          <span className="relative grid h-8 w-12 place-items-center rounded-2xl">
            <LayoutGrid className="h-5 w-5" />
            <NavCount n={hidden} className="absolute -top-1 right-0.5" />
          </span>
          More
          {hidden > 0 && <span className="sr-only">, {hidden} new</span>}
        </button>
      </nav>
      <Sheet open={moreOpen} onOpenChange={setMoreOpen} title="All pages">
        <div className="grid grid-cols-3 gap-2">
          {rest.map((n) => (
            <NavLink key={n.to} to={n.to} className={({ isActive }) => cn('relative flex flex-col items-center gap-1.5 rounded-2xl p-3 text-center text-xs font-bold transition', isActive ? 'bg-accent text-white' : 'bg-s2 text-dim hover:bg-hover')}>
              <n.icon className="h-5 w-5" />
              {navLabel(n, profile)}
              {badges.get(n.to) ? <span className="sr-only">, {badgeSr(n, badges.get(n.to)!)}</span> : null}
              <NavCount n={badges.get(n.to)} className="absolute right-2 top-2" />
            </NavLink>
          ))}
        </div>
      </Sheet>
    </>
  )
}

/**
 * Desktop: a lavender backdrop with one large rounded canvas holding the violet rail and the
 * scrolling page. Phones: full-width page with a bottom tab bar.
 */
export function AppShell({ children }: { children?: ReactNode }) {
  const { pathname } = useLocation()
  const setPalette = useUi((s) => s.setPalette)
  const canvas = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setPalette(true)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [setPalette])
  // A new page starts at the top (the canvas, not the window, scrolls on desktop).
  useEffect(() => {
    canvas.current?.scrollTo(0, 0)
    window.scrollTo(0, 0)
  }, [pathname])
  return (
    <TipProvider>
      <div className="app-frame min-h-full bg-bg md:h-screen md:bg-frame md:p-4">
        <div className="app-shell md:flex md:h-full md:overflow-hidden md:rounded-[36px] md:bg-bg md:shadow-[0_30px_80px_rgba(60,60,140,0.12)]">
          <Sidebar />
          <div ref={canvas} className="app-canvas min-w-0 flex-1 md:h-full md:overflow-y-auto">
            <Topbar />
            <main className="mx-auto max-w-[1500px] px-4 pb-28 md:px-8 md:pb-12">
              <PlanBanner />
              <PageBoundary resetKey={pathname}>
                <Suspense fallback={<SkeletonRows />}>{children ?? <Outlet />}</Suspense>
              </PageBoundary>
            </main>
          </div>
        </div>
        <BottomNav />
        <CommandPalette />
        <QuickCreate />
        <BackupReminder />
      </div>
    </TipProvider>
  )
}
