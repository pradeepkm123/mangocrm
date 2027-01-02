import { Fragment, Suspense, useEffect, useRef, useState, type ReactNode } from 'react'
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { useQueries, useQueryClient } from '@tanstack/react-query'
import { LayoutGroup } from 'motion/react'
import { ChevronDown, ChevronsLeft, ChevronsRight, LayoutGrid, LogOut, Moon, Plus, Search, Settings, Sun, Monitor, UserCog, Sparkles } from 'lucide-react'
import { Sheet } from '@/components/ui/dialog'
import { watchSheetHeader } from '@/components/ui/sheet-state'
import { cn, APP_NAME } from '@/lib/utils'
import { api } from '@/lib/api'
import { beforeSignOut } from '@/lib/pwa'
import { useAuth, useCan } from '@/store/auth'
import { useUi } from '@/store/ui'
import { disconnectSocket } from '@/lib/socket'
import { visibleNav, navTree, navSections, navLabel, badgeText, NAV, type NavItem } from './nav'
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
import { ActivePill } from './ActivePill'
import { ThemeSwitch } from './ThemeSwitch'
import { HelperRailButton } from '@/features/helper/Helper'
import { StaffHelper } from '@/features/helper/accounts'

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

/** Floating clear-glass sidebar: icons with tooltips, or icons with labels when widened. */
function Sidebar() {
  const profile = useAuth((s) => s.profile)
  const { pathname } = useLocation()
  const { collapsed, toggleCollapsed } = useUi()
  const items = visibleNav(profile)
  const rows = navTree(items)
  const badges = useNavBadges(items)
  // Longest matching entry is the active one (so /whatsapp/bulk does not also light up /whatsapp).
  const activeTo = items.filter((n) => pathname === n.to || pathname.startsWith(n.to + '/')).sort((a, b) => b.to.length - a.to.length)[0]?.to
  // The group the open page belongs to (its parent entry, or the entry itself when it has children).
  const activeGroup = rows.find((r) => r.children.length && (r.item.to === activeTo || r.children.some((c) => c.to === activeTo)))?.item.to
  // A group opens when its page is opened, and the person can close or open it by hand.
  const [open, setOpen] = useState<Record<string, boolean>>(() => (activeGroup ? { [activeGroup]: true } : {}))
  const [seenGroup, setSeenGroup] = useState(activeGroup)
  if (activeGroup !== seenGroup) {
    setSeenGroup(activeGroup)
    if (activeGroup) setOpen((o) => ({ ...o, [activeGroup]: true }))
  }
  const rail = useRef<HTMLElement>(null)
  // Keep the current page's icon visible when the menu scrolls (long menus on short screens).
  useEffect(() => {
    rail.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest' })
  }, [activeTo, collapsed, open])
  const entry = (n: NavItem, child: boolean, hiddenCount = 0, toggle = false) => {
    const label = navLabel(n, profile)
    const active = n.to === activeTo
    const count = (badges.get(n.to) || 0) + hiddenCount
    // A plain className string: the tooltip trigger merges classes as text, so no function form here.
    const link = (
      <Link
        to={n.to}
        aria-label={collapsed ? (count ? `${label}, ${badgeSr(n, count)}` : label) : undefined}
        aria-current={active ? 'page' : undefined}
        className={cn(
          'press relative isolate flex shrink-0 items-center rounded-[16px] font-bold',
          child ? 'h-10 gap-2.5 text-[13px]' : 'h-11 gap-3 text-[13.5px]',
          collapsed ? (child ? 'mx-auto w-10 justify-center' : 'mx-auto w-11 justify-center') : child ? 'px-3' : 'px-3.5',
          active ? 'text-accent-fg' : 'text-dim hover:bg-hover hover:text-fg',
        )}
      >
        {active && <ActivePill id="rail-pill" />}
        <n.icon className={cn('relative z-[1] shrink-0', child ? 'h-[19px] w-[19px]' : 'h-[21px] w-[21px]')} strokeWidth={active ? 2.1 : 1.8} />
        {!collapsed && <span className="relative z-[1] truncate">{label}</span>}
        {!collapsed && count ? <span className="sr-only">, {badgeSr(n, count)}</span> : null}
        <NavCount n={count} className={collapsed ? '!absolute -right-1 -top-1' : toggle ? 'ml-auto mr-7' : 'ml-auto'} />
      </Link>
    )
    return collapsed ? <Tip key={n.to} label={label}>{link}</Tip> : <Fragment key={n.to}>{link}</Fragment>
  }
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
          {rows.map(({ item, children }) => {
            if (!children.length) return entry(item, false)
            // The icon-only rail has no chevron, so its groups stay open and every page keeps its icon.
            const isOpen = collapsed || !!open[item.to]
            const listId = `nav-group-${item.to.slice(1)}`
            // A count on a page inside a closed group shows on the group's own row.
            const hiddenCount = isOpen ? 0 : children.reduce((a, c) => a + (badges.get(c.to) || 0), 0)
            return (
              <div key={item.to} className="flex flex-col gap-1.5">
                <div className="relative">
                  {entry(item, false, hiddenCount, !collapsed)}
                  {!collapsed && (
                    <button
                      type="button"
                      onClick={() => setOpen((o) => ({ ...o, [item.to]: !isOpen }))}
                      aria-expanded={isOpen}
                      aria-controls={listId}
                      aria-label={`${isOpen ? 'Hide' : 'Show'} the pages under ${navLabel(item, profile)}`}
                      className={cn('press absolute right-1.5 top-1/2 z-[2] grid h-8 w-8 -translate-y-1/2 place-items-center rounded-full hover:bg-hover', item.to === activeTo ? 'text-accent-fg' : 'text-faint hover:text-fg')}
                    >
                      <ChevronDown className={cn('h-4 w-4 transition-transform duration-200', isOpen && 'rotate-180')} />
                    </button>
                  )}
                </div>
                {isOpen && (
                  <div id={listId} className={cn('flex flex-col gap-1', collapsed ? 'items-center' : 'ml-[25px] border-l border-line pl-2')}>
                    {navSections(children).map((s) => {
                      // A page with no heading (Partners) is drawn as before. A heading is a small label, not a link; the icon-only rail
                      // has no room for the words, so there it is a thin divider (the group still carries the heading as its name).
                      if (!s.heading) return s.items.map((c) => entry(c, true))
                      const headId = `${listId}-${s.heading.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`
                      return (
                        <div key={s.heading} role="group" aria-labelledby={headId} className={cn('flex flex-col gap-1', collapsed && 'items-center')}>
                          {collapsed ? (
                            <>
                              <span id={headId} className="sr-only">{s.heading}</span>
                              <span aria-hidden className="my-0.5 h-px w-6 bg-line" />
                            </>
                          ) : (
                            <p id={headId} className="px-3 pb-0.5 pt-2 text-[10.5px] font-extrabold uppercase tracking-wider text-faint">{s.heading}</p>
                          )}
                          {s.items.map((c) => entry(c, true))}
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            )
          })}
        </nav>
      </LayoutGroup>
      {/* The foot: the Helper's round button (how the whole process works for this account), then the menu width. */}
      <div className={cn('mb-4 mt-2 flex items-center gap-2', collapsed ? 'flex-col' : 'mx-3')}>
        <HelperRailButton collapsed={collapsed} to="/helper" />
        <button
          onClick={toggleCollapsed}
          className={cn('press flex h-10 items-center justify-center gap-2 rounded-[16px] text-xs font-bold text-dim hover:bg-hover hover:text-fg', collapsed ? 'w-11' : 'min-w-0 flex-1')}
          aria-label={collapsed ? 'Show menu labels' : 'Hide menu labels'}
        >
          {collapsed ? <ChevronsRight className="h-4 w-4" /> : <><ChevronsLeft className="h-4 w-4" /> Collapse</>}
        </button>
      </div>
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
    // The ref tells the toasts where the top bar ends, so they start below it and never cover the bell, the search or the account menu.
    <header ref={watchSheetHeader} className="no-print sticky top-0 z-20 px-3 pb-2 pt-[calc(0.75rem+env(safe-area-inset-top))] md:px-5 md:pt-3">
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
          className="press hidden h-10 min-w-[180px] flex-1 items-center gap-2.5 rounded-full bg-[color-mix(in_srgb,var(--text)_6%,transparent)] px-4 text-[13px] font-semibold text-dim hover:bg-[color-mix(in_srgb,var(--text)_9%,transparent)] hover:text-fg md:flex md:max-w-[420px] lg:min-w-[240px] xl:min-w-[180px] 2xl:min-w-[240px]"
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
  const tile = (n: NavItem) => (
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
  )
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
          {navTree(rest).map(({ item, children }) =>
            children.length ? (
              // A page with pages filed under it (Partners, Human Resources): one tinted box, the page first and its pages after it,
              // each run of pages under its heading when the group has headings.
              <div key={item.to} role="group" aria-label={navLabel(item, profile)} className="col-span-3 grid grid-cols-3 gap-2 rounded-3xl bg-[color-mix(in_srgb,var(--text)_5%,transparent)] p-2 ring-1 ring-inset ring-edge">
                {tile(item)}
                {navSections(children).map((s) =>
                  s.heading ? (
                    <div key={s.heading} role="group" aria-label={s.heading} className="col-span-3 grid grid-cols-3 gap-2">
                      <p aria-hidden className="col-span-3 px-1 pt-1.5 text-[10.5px] font-extrabold uppercase tracking-wider text-faint">{s.heading}</p>
                      {s.items.map(tile)}
                    </div>
                  ) : (
                    s.items.map(tile)
                  ),
                )}
              </div>
            ) : (
              tile(item)
            ),
          )}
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
        {/* One press past the menu for keyboard and screen-reader users. Focus moves without putting a hash in the address. */}
        <a
          href="#main-content"
          onClick={(e) => {
            e.preventDefault()
            document.getElementById("main-content")?.focus()
          }}
          className="fixed left-3 top-3 z-[100] -translate-y-20 rounded-full bg-accent px-4 py-2 text-[13px] font-bold text-accent-fg shadow-pop focus:translate-y-0"
        >
          Skip to content
        </a>
        <div className="app-shell relative z-[1] md:flex md:h-full md:overflow-hidden">
          <Sidebar />
          <div ref={canvas} className="app-canvas min-w-0 flex-1 md:h-full md:overflow-y-auto">
            <Topbar />
            {/* Pages use the full width of the screen, however wide. */}
            <main id="main-content" tabIndex={-1} className="w-full px-4 pb-28 pt-2 outline-none md:px-6 md:pb-12">
              <PlanBanner />
              <PageBoundary resetKey={pathname}>
                <Suspense fallback={<SkeletonRows />}>{children ?? <Outlet />}</Suspense>
              </PageBoundary>
            </main>
          </div>
        </div>
        <BottomNav />
        <StaffHelper />
        <CommandPalette />
        <QuickCreate />
        <BackupReminder />
      </div>
    </TipProvider>
  )
}
