import { Suspense, useEffect, useState, type ReactNode } from 'react'
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Bell, ChevronsLeft, ChevronsRight, LayoutGrid, LogOut, Moon, Plus, Search, Sun, Monitor, UserCog } from 'lucide-react'
import { Sheet } from '@/components/ui/dialog'
import { cn, APP_NAME, ago } from '@/lib/utils'
import { api, get, post } from '@/lib/api'
import { useAuth, useCan } from '@/store/auth'
import { useUi } from '@/store/ui'
import { disconnectSocket } from '@/lib/socket'
import type { Notification } from '@/lib/types'
import { visibleNav, navLabel, NAV } from './nav'
import { Avatar, SkeletonRows } from '@/components/ui/misc'
import { Menu, MenuTrigger, MenuContent, MenuItem, MenuSep, MenuLabel } from '@/components/ui/menu'
import { CommandPalette } from './CommandPalette'
import { QuickCreate } from './QuickCreate'
import { PlanBanner } from '@/features/plan/PlanBanner'
import { BackupReminder } from '@/features/backup/Backup'
import { PageBoundary } from '@/components/PageBoundary'

export function Logo({ size = 36 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden>
      <rect width="64" height="64" rx="16" fill="var(--accent)" />
      <circle cx="32" cy="32" r="13" fill="none" stroke="#fff" strokeWidth="5" />
      <circle cx="48" cy="18" r="6" fill="var(--accent-2)" />
    </svg>
  )
}

function Sidebar() {
  const profile = useAuth((s) => s.profile)
  const { collapsed, toggleCollapsed } = useUi()
  const items = visibleNav(profile)
  return (
    <aside className={cn('no-print fixed inset-y-0 left-0 z-30 hidden flex-col bg-sb px-3 py-4 transition-[width] duration-200 md:flex', collapsed ? 'w-[76px]' : 'w-[236px]')}>
      <div className={cn('mb-4 flex items-center gap-2.5 px-2', collapsed && 'justify-center px-0')}>
        <Logo />
        {!collapsed && <span className="truncate text-[15px] font-extrabold tracking-tight text-white">{APP_NAME}</span>}
      </div>
      <nav className="scrollbar-thin flex flex-1 flex-col gap-0.5 overflow-y-auto" aria-label="Main">
        {items.map((n) => (
          <NavLink
            key={n.to}
            to={n.to}
            title={collapsed ? navLabel(n, profile) : undefined}
            className={({ isActive }) =>
              cn(
                'flex h-10 shrink-0 items-center gap-3 rounded-xl px-3 text-[13.5px] font-bold text-sb-text transition hover:bg-white/5 hover:text-white',
                isActive && 'bg-white/10 text-white',
                collapsed && 'justify-center px-0',
              )
            }
          >
            <n.icon className="h-[18px] w-[18px] shrink-0" />
            {!collapsed && <span className="truncate">{navLabel(n, profile)}</span>}
          </NavLink>
        ))}
      </nav>
      <button onClick={toggleCollapsed} className="mt-2 flex h-9 items-center justify-center gap-2 rounded-xl text-xs font-bold text-sb-text hover:bg-white/5 hover:text-white" aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}>
        {collapsed ? <ChevronsRight className="h-4 w-4" /> : <><ChevronsLeft className="h-4 w-4" /> Collapse</>}
      </button>
    </aside>
  )
}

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
        <button className="relative grid h-10 w-10 place-items-center rounded-xl text-dim hover:bg-hover hover:text-fg" aria-label={`Notifications${data?.unread ? `, ${data.unread} unread` : ''}`}>
          <Bell className="h-5 w-5" />
          {!!data?.unread && <span className="absolute right-1.5 top-1.5 grid h-4 min-w-4 place-items-center rounded-full bg-bad px-1 text-[10px] font-extrabold text-white">{data.unread > 9 ? '9+' : data.unread}</span>}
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
        <button className="rounded-full" aria-label="Account menu">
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

function Topbar() {
  const { pathname } = useLocation()
  const setPalette = useUi((s) => s.setPalette)
  const openQuick = useUi((s) => s.openQuick)
  const can = useCan()
  const profile = useAuth((s) => s.profile)
  // Longest matching prefix, so /billing/new does not match a shorter unrelated entry.
  const current = NAV.filter((n) => pathname === n.to || pathname.startsWith(n.to + '/')).sort((a, b) => b.to.length - a.to.length)[0]
  const creates = [
    can('leads.create') && (['lead', 'New lead'] as const),
    can('services.create') && (['service', 'New service ticket'] as const),
    can('customers.create') && (['customer', 'New customer'] as const),
    can('tasks.create') && (['task', 'New to-do'] as const),
    can('billing.create') && (['quotation', 'New quotation'] as const),
  ].filter(Boolean) as [NonNullable<ReturnType<typeof useUi.getState>['quick']>, string][]
  return (
    <header className="no-print sticky top-0 z-20 flex items-center gap-2 bg-[color-mix(in_srgb,var(--bg)_78%,transparent)] px-4 py-3 backdrop-blur-xl md:px-7">
      <div className="flex min-w-0 flex-1 items-center gap-2 md:hidden">
        <Logo size={30} />
        <span className="truncate font-extrabold">{current ? navLabel(current, profile) : APP_NAME}</span>
      </div>
      <button onClick={() => setPalette(true)} className="hidden h-10 max-w-md flex-1 items-center gap-2.5 rounded-xl border border-line bg-surface px-3 text-[13px] text-faint shadow-panel hover:border-accent/40 md:flex" aria-label="Search (Ctrl+K)">
        <Search className="h-[18px] w-[18px]" />
        <span className="flex-1 text-left">Jump to…</span>
        <kbd className="rounded-md border border-line bg-s2 px-1.5 py-0.5 text-[11px] font-bold text-dim">{navigator.platform.includes('Mac') ? '⌘K' : 'Ctrl K'}</kbd>
      </button>
      <div className="hidden flex-1 md:block" />
      <button onClick={() => setPalette(true)} className="grid h-10 w-10 place-items-center rounded-xl text-dim hover:bg-hover md:hidden" aria-label="Search">
        <Search className="h-5 w-5" />
      </button>
      <Bell_ />
      {creates.length > 0 && (
        <Menu>
          <MenuTrigger asChild>
            <button className="grid h-10 w-10 place-items-center rounded-xl bg-accent text-white hover:brightness-110" aria-label="Create new">
              <Plus className="h-5 w-5" />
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
  useEffect(() => setMoreOpen(false), [pathname])
  return (
    <>
      <nav className="no-print fixed inset-x-0 bottom-0 z-30 flex border-t border-line bg-surface/95 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden" aria-label="Mobile">
        {items.map((n) => (
          <NavLink key={n.to} to={n.to} className={({ isActive }) => cn('flex flex-1 flex-col items-center gap-0.5 py-2 text-[10.5px] font-bold text-faint', isActive && 'text-accent')}>
            <n.icon className="h-5 w-5" />
            {navLabel(n, profile).replace(' list', '')}
          </NavLink>
        ))}
        <button onClick={() => setMoreOpen(true)} className={cn('flex flex-1 flex-col items-center gap-0.5 py-2 text-[10.5px] font-bold text-faint', rest.some((n) => pathname.startsWith(n.to)) && 'text-accent')} aria-haspopup="dialog">
          <LayoutGrid className="h-5 w-5" />
          More
        </button>
      </nav>
      <Sheet open={moreOpen} onOpenChange={setMoreOpen} title="All pages">
        <div className="grid grid-cols-3 gap-2">
          {rest.map((n) => (
            <NavLink key={n.to} to={n.to} className={({ isActive }) => cn('flex flex-col items-center gap-1.5 rounded-xl border border-line p-3 text-center text-xs font-bold', isActive ? 'border-accent text-accent' : 'text-dim hover:bg-s2')}>
              <n.icon className="h-5 w-5" />
              {navLabel(n, profile)}
            </NavLink>
          ))}
        </div>
      </Sheet>
    </>
  )
}

export function AppShell({ children }: { children?: ReactNode }) {
  const { pathname } = useLocation()
  const collapsed = useUi((s) => s.collapsed)
  const setPalette = useUi((s) => s.setPalette)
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
  return (
    <div className="min-h-full">
      <Sidebar />
      <div className={cn('transition-[padding] duration-200', collapsed ? 'md:pl-[76px]' : 'md:pl-[236px]')}>
        <Topbar />
        <main className="mx-auto max-w-[1500px] px-4 pb-28 md:px-7 md:pb-16">
          <PlanBanner />
          <PageBoundary resetKey={pathname}>
            <Suspense fallback={<SkeletonRows />}>{children ?? <Outlet />}</Suspense>
          </PageBoundary>
        </main>
      </div>
      <BottomNav />
      <CommandPalette />
      <QuickCreate />
      <BackupReminder />
    </div>
  )
}
