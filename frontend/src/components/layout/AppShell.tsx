import { Fragment, Suspense, useEffect, useRef, useState, type ReactNode } from 'react'
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { useQueries, useQueryClient } from '@tanstack/react-query'
import { motion, LayoutGroup } from 'motion/react'
import { ChevronDown, ChevronsLeft, ChevronsRight, LayoutGrid, LogOut, Moon, Plus, Search, Settings, Sun, Monitor, UserCog, Sparkles } from 'lucide-react'
import { Sheet } from '@/components/ui/dialog'
import { cn, APP_NAME } from '@/lib/utils'
import { api } from '@/lib/api'
import { beforeSignOut } from '@/lib/pwa'
import { springTab } from '@/lib/motion'
import { useAuth, useCan } from '@/store/auth'
import { isDark, useUi } from '@/store/ui'
import { disconnectSocket } from '@/lib/socket'
import { visibleNav, navLabel, badgeText, NAV, type NavItem } from './nav'
import { Avatar, SkeletonRows } from '@/components/ui/misc'
import { Menu, MenuTrigger, MenuContent, MenuItem, MenuSep, MenuLabel, MenuCheck } from '@/components/ui/menu'
import { Tip, TipProvider } from '@/components/ui/tooltip'
import { CommandPalette } from './CommandPalette'
import { NotificationsMenu } from './Notifications'
import { QuickCreate } from './QuickCreate'
import { PlanBanner } from '@/features/plan/PlanBanner'
import { BackupReminder } from '@/features/backup/Backup'
import { PageBoundary } from '@/components/PageBoundary'
import { BranchSwitcher } from '@/features/settings/Branches'
import { BrandMark, Wordmark } from './Brand'

/** Brand mark. `light` is the white tile used on a dark or brand background. */
export function Logo({ size = 36, light = false }: { size?: number; light?: boolean }) {
  return <BrandMark size={size} light={light} />
}

/**
 * Live counts of the visible menu entries that declare a `badge` (see NavBadge in nav.ts), by path.
 * The sidebar, the top tabs and the phone tab bar share the same queries.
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
    <span aria-hidden className={cn('relative z-[1] grid h-4 min-w-4 place-items-center rounded-full bg-bad px-1 text-[10px] font-extrabold leading-none text-white', className)}>
      {badgeText(n)}
    </span>
  )
}

/** The mango pill behind the current entry. Shared layout: it slides from the old entry to the new one. */
function ActivePill({ id, className }: { id: string; className?: string }) {
  return (
    <motion.span
      layoutId={id}
      transition={springTab}
      aria-hidden
      className={cn(
        'absolute inset-0 rounded-[inherit] bg-accent bg-[image:var(--accent-grad)] shadow-[inset_0_1px_0_rgba(255,255,255,0.3),0_8px_20px_color-mix(in_srgb,var(--accent)_32%,transparent)]',
        className,
      )}
    />
  )
}

/** Floating clear-glass sidebar: icons with tooltips, or icons with labels when widened. */
function Sidebar() {
  const profile = useAuth((s) => s.profile)
  const { pathname } = useLocation()
  const { collapsed, toggleCollapsed } = useUi()
  const items = visibleNav(profile)
  const badges = useNavBadges(items)
  // Longest matching entry is the active one (so /whatsapp/bulk does not also light up /whatsapp).
  const activeTo = items.filter((n) => pathname === n.to || pathname.startsWith(n.to + '/')).sort((a, b) => b.to.length - a.to.length)[0]?.to
  const rail = useRef<HTMLElement>(null)
  // Keep the current page's icon visible when the menu scrolls (long menus on short screens).
  useEffect(() => {
    rail.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest' })
  }, [activeTo, collapsed])
  return (
    <aside
      className={cn(
        'glass-clear no-print relative z-30 my-3 ml-3 hidden shrink-0 flex-col rounded-[30px] transition-[width] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] md:flex',
        collapsed ? 'w-[84px]' : 'w-[248px]',
      )}
    >
      <div className={cn('flex items-center gap-2.5 pb-3 pt-5', collapsed ? 'justify-center' : 'px-5')}>
        <Logo size={44} />
        {!collapsed && <Wordmark className="truncate text-[17px]" />}
      </div>
      <LayoutGroup id="rail">
        <nav ref={rail} className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto px-3 py-2 [scrollbar-width:none]" aria-label="Main">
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
                  'press relative isolate flex h-11 shrink-0 items-center gap-3 rounded-[16px] text-[13.5px] font-bold',
                  collapsed ? 'mx-auto w-11 justify-center' : 'px-3.5',
                  active ? 'text-accent-fg' : 'text-dim hover:bg-hover hover:text-fg',
                )}
              >
                {active && <ActivePill id="rail-pill" />}
                <n.icon className="relative z-[1] h-[21px] w-[21px] shrink-0" strokeWidth={active ? 2.1 : 1.8} />
                {!collapsed && <span className="relative z-[1] truncate">{label}</span>}
                {!collapsed && count ? <span className="sr-only">, {badgeSr(n, count)}</span> : null}
                <NavCount n={count} className={collapsed ? '!absolute -right-1 -top-1' : 'ml-auto'} />
              </Link>
            )
            return collapsed ? <Tip key={n.to} label={label}>{link}</Tip> : <Fragment key={n.to}>{link}</Fragment>
          })}
        </nav>
      </LayoutGroup>
      <button
        onClick={toggleCollapsed}
        className={cn('press mx-3 mb-4 mt-2 flex h-10 items-center justify-center gap-2 rounded-[16px] text-xs font-bold text-dim hover:bg-hover hover:text-fg', collapsed && 'mx-auto w-11')}
        aria-label={collapsed ? 'Show menu labels' : 'Hide menu labels'}
      >
        {collapsed ? <ChevronsRight className="h-4 w-4" /> : <><ChevronsLeft className="h-4 w-4" /> Collapse</>}
      </button>
    </aside>
  )
}

const iconBtn = 'press relative grid h-10 w-10 shrink-0 place-items-center rounded-full text-dim hover:bg-hover hover:text-fg'

function UserMenu() {
  const profile = useAuth((s) => s.profile)
  const clear = useAuth((s) => s.clear)
  const { theme, setTheme, reduceMotion, setReduceMotion, reduceTransparency, setReduceTransparency } = useUi()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const logout = async () => {
    await beforeSignOut()
    await api('/auth/logout', { method: 'POST', body: {} }).catch(() => undefined)
    disconnectSocket()
    clear()
    qc.clear()
    navigate('/login')
  }
  return (
    <Menu>
      <MenuTrigger asChild>
        <button
          className="press flex shrink-0 items-center gap-2.5 rounded-full p-0.5 ring-2 ring-transparent hover:ring-[color-mix(in_srgb,var(--accent)_30%,transparent)] 2xl:bg-[color-mix(in_srgb,var(--text)_6%,transparent)] 2xl:py-1 2xl:pl-1 2xl:pr-3.5"
          aria-label="Account menu"
        >
          <Avatar name={profile?.user.name} src={profile?.user.photoUrl} />
          <span className="hidden min-w-0 text-left leading-tight 2xl:block">
            <b className="block max-w-[9rem] truncate text-[13px] font-bold">{profile?.user.name}</b>
            {/* The role, unless the name already says it (a Super Admin who has not set their own name). */}
            {profile?.role.name?.toLowerCase() !== profile?.user.name.trim().toLowerCase() && (
              <small className="block max-w-[9rem] truncate text-[11px] font-semibold text-faint">{profile?.role.name}</small>
            )}
          </span>
          <ChevronDown className="hidden h-4 w-4 text-faint 2xl:block" />
        </button>
      </MenuTrigger>
      <MenuContent className="min-w-60">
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
        <MenuLabel>Display</MenuLabel>
        <MenuCheck checked={reduceMotion} onChange={setReduceMotion}>
          Reduce motion
        </MenuCheck>
        <MenuCheck checked={reduceTransparency} onChange={setReduceTransparency}>
          Reduce transparency
        </MenuCheck>
        <MenuSep />
        <MenuItem danger onSelect={logout}>
          <LogOut className="h-4 w-4" /> Sign out
        </MenuItem>
      </MenuContent>
    </Menu>
  )
}

/** Light / Dark capsule (System stays available in the account menu). The thumb slides between the two. */
function ThemeSwitch() {
  const { theme, setTheme } = useUi()
  const dark = isDark(theme)
  return (
    <LayoutGroup id="theme">
      <div className="hidden shrink-0 rounded-full bg-[color-mix(in_srgb,var(--text)_6%,transparent)] p-1 lg:flex" role="radiogroup" aria-label="Theme">
        {([['light', Sun, 'Light'], ['dark', Moon, 'Dark']] as const).map(([k, I, l]) => {
          const on = k === 'dark' ? dark : !dark
          return (
            <Tip key={k} label={`${l} theme`}>
              <button role="radio" aria-checked={on} aria-label={l} onClick={() => setTheme(k)} className={cn('press relative isolate grid h-8 w-9 place-items-center rounded-full', on ? 'text-accent-fg' : 'text-dim hover:text-fg')}>
                {on && <ActivePill id="theme-pill" />}
                <I className="relative z-[1] h-4 w-4" />
              </button>
            </Tip>
          )
        })}
      </div>
    </LayoutGroup>
  )
}

/** Up to three favourite places as top tabs (whichever of these the person can open). */
const TOP_TABS = ['/dashboard', '/todo', '/chat', '/leads', '/services']

function Topbar() {
  const { pathname } = useLocation()
  const setPalette = useUi((s) => s.setPalette)
  const openQuick = useUi((s) => s.openQuick)
  const setHelp = useUi((s) => s.setHelp)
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
    <header className="no-print sticky top-0 z-20 px-3 pb-2 pt-[calc(0.75rem+env(safe-area-inset-top))] md:px-5 md:pt-3">
      <div className="glass-clear flex h-[60px] items-center gap-1.5 rounded-[22px] pl-3 pr-2 md:gap-2 md:rounded-full md:pl-2">
        <div className="flex min-w-0 flex-1 items-center gap-2 md:hidden">
          <Logo size={32} />
          <span className="truncate font-extrabold">{current ? navLabel(current, profile) : APP_NAME}</span>
        </div>
        <LayoutGroup id="tabs">
          <nav className="hidden shrink-0 items-center gap-0.5 rounded-full bg-[color-mix(in_srgb,var(--text)_6%,transparent)] p-1 xl:flex" aria-label="Favourites">
            {tabs.map((n) => (
              <NavLink key={n.to} to={n.to} className={({ isActive }) => cn('press relative isolate flex h-9 items-center gap-2 rounded-full px-3.5 text-[13.5px] font-bold', isActive ? 'text-accent-fg' : 'text-dim hover:text-fg')}>
                {({ isActive }) => (
                  <>
                    {isActive && <ActivePill id="tab-pill" />}
                    <n.icon className="relative z-[1] h-[17px] w-[17px]" strokeWidth={2} />
                    <span className="relative z-[1]">{navLabel(n, profile)}</span>
                    {badges.get(n.to) ? <span className="sr-only">, {badgeSr(n, badges.get(n.to)!)}</span> : null}
                    <NavCount n={badges.get(n.to)} />
                  </>
                )}
              </NavLink>
            ))}
          </nav>
        </LayoutGroup>
        <button
          onClick={() => setPalette(true)}
          className="press hidden h-10 min-w-[180px] flex-1 items-center gap-2.5 rounded-full bg-[color-mix(in_srgb,var(--text)_6%,transparent)] px-4 text-[13px] font-semibold text-faint hover:bg-[color-mix(in_srgb,var(--text)_9%,transparent)] hover:text-dim md:flex md:max-w-[420px] lg:min-w-[240px]"
          aria-label="Search (Ctrl+K)"
        >
          <Search className="h-[18px] w-[18px] shrink-0" />
          <span className="flex-1 truncate text-left">Search anything</span>
          <kbd className="rounded-md border border-line bg-surface px-1.5 py-0.5 text-[11px] font-bold text-dim">{navigator.platform.includes('Mac') ? '⌘K' : 'Ctrl K'}</kbd>
        </button>
        <div className="hidden flex-1 md:block" />
        <button onClick={() => setPalette(true)} className={cn(iconBtn, 'md:hidden')} aria-label="Search">
          <Search className="h-5 w-5" />
        </button>
        <BranchSwitcher className="hidden sm:flex" />
        <ThemeSwitch />
        <Tip label="Ask Mango">
          <button onClick={() => setHelp(true)} className={cn(iconBtn, 'hidden text-accent lg:grid')} aria-label="Ask Mango">
            <Sparkles className="h-5 w-5" />
          </button>
        </Tip>
        <NotificationsMenu buttonClassName={iconBtn} />
        <NavLink to={settingsTo} className={cn(iconBtn, 'hidden sm:grid')} aria-label="Settings">
          <Settings className="h-5 w-5" />
        </NavLink>
        {creates.length > 0 && (
          <Menu>
            <MenuTrigger asChild>
              <button
                className="press flex h-10 shrink-0 items-center gap-2 rounded-full bg-accent bg-[image:var(--accent-grad)] px-3 text-[13px] font-bold text-accent-fg shadow-[inset_0_1px_0_rgba(255,255,255,0.28),0_8px_20px_color-mix(in_srgb,var(--accent)_32%,transparent)] hover:brightness-110 sm:px-4.5"
                aria-label="Create new"
              >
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
      </div>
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
  const tab = (active: boolean) => cn('press flex flex-1 flex-col items-center gap-1 py-2 text-[10.5px] font-bold text-faint', active && 'text-accent')
  return (
    <>
      <LayoutGroup id="bottom">
        <nav className="glass-clear no-print fixed inset-x-3 bottom-[calc(8px+env(safe-area-inset-bottom))] z-30 flex rounded-[26px] px-1.5 md:hidden" aria-label="Mobile">
          {items.map((n) => (
            <NavLink key={n.to} to={n.to} className={({ isActive }) => tab(isActive)}>
              {({ isActive }) => (
                <>
                  <span className={cn('relative isolate grid h-8 w-12 place-items-center rounded-2xl', isActive && 'text-accent-fg')}>
                    {isActive && <ActivePill id="bottom-pill" />}
                    <n.icon className="relative z-[1] h-5 w-5" />
                    <NavCount n={badges.get(n.to)} className="!absolute -top-1 right-0.5" />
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
              <NavCount n={hidden} className="!absolute -top-1 right-0.5" />
            </span>
            More
            {hidden > 0 && <span className="sr-only">, {hidden} new</span>}
          </button>
        </nav>
      </LayoutGroup>
      <Sheet open={moreOpen} onOpenChange={setMoreOpen} title="All pages">
        <div className="grid grid-cols-3 gap-2">
          {rest.map((n) => (
            <NavLink
              key={n.to}
              to={n.to}
              className={({ isActive }) =>
                cn('press relative flex flex-col items-center gap-1.5 rounded-2xl p-3 text-center text-xs font-bold', isActive ? 'bg-accent bg-[image:var(--accent-grad)] text-accent-fg' : 'bg-surface text-dim ring-1 ring-inset ring-edge hover:bg-hover')
              }
            >
              <n.icon className="h-5 w-5" />
              {navLabel(n, profile)}
              {badges.get(n.to) ? <span className="sr-only">, {badgeSr(n, badges.get(n.to)!)}</span> : null}
              <NavCount n={badges.get(n.to)} className="!absolute right-2 top-2" />
            </NavLink>
          ))}
        </div>
      </Sheet>
    </>
  )
}

/**
 * Desktop: full screen over the warm ambient light: a floating glass sidebar on the left and the scrolling
 * page beside it, under a floating capsule top bar. Phones: full-width page with a floating glass tab bar.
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
      <div className="app-frame min-h-full md:h-screen">
        {/* Soft lights drifting behind the glass. */}
        <div className="aurora no-print" aria-hidden>
          <i />
          <i />
          <i />
        </div>
        <div className="app-shell relative z-[1] md:flex md:h-full md:overflow-hidden">
          <Sidebar />
          <div ref={canvas} className="app-canvas min-w-0 flex-1 md:h-full md:overflow-y-auto">
            <Topbar />
            {/* Pages use the full width of the screen, however wide. */}
            <main className="w-full px-4 pb-28 pt-2 md:px-6 md:pb-12">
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
