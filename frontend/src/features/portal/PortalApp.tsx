import { lazy, Suspense, useEffect, useRef } from 'react'
import { Link, NavLink, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { motion, LayoutGroup } from 'motion/react'
import { Award, Boxes, FileBarChart, BookOpen, ClipboardList, FileQuestion, Gauge, HandCoins, LayoutDashboard, LogOut, Monitor, Moon, PackageX, Receipt, ShieldCheck, ShoppingCart, Store, Sun, Tags, TrendingUp, UserCog, Wallet } from 'lucide-react'
import { api } from '@/lib/api'
import { beforeSignOut } from '@/lib/pwa'
import { springTab } from '@/lib/motion'
import { disconnectSocket } from '@/lib/socket'
import { cn } from '@/lib/utils'
import { useAuth } from '@/store/auth'
import { useUi } from '@/store/ui'
import { Avatar, Empty, SkeletonRows } from '@/components/ui/misc'
import { Menu, MenuTrigger, MenuContent, MenuItem, MenuSep, MenuLabel } from '@/components/ui/menu'
import { TipProvider } from '@/components/ui/tooltip'
import { PageBoundary } from '@/components/PageBoundary'
import { NotificationsMenu } from '@/components/layout/Notifications'
import { BrandMark, Wordmark } from '@/components/layout/Brand'
import { PortalHome, PortalOrders, PortalOrder, PortalBills, PortalBill, PortalPayments, PortalStatement, PortalAccount } from './pages'
import { PortalQuote, PortalQuotes } from './quotes'
import { PortalCredit } from './credit'
import { PortalClaim, PortalClaims } from './claims'
import { PortalSalesThrough } from './sales'

const TradeHome = lazy(() => import('./trade/Overview').then((m) => ({ default: m.TradeHome })))
const TradeBuying = lazy(() => import('./trade/Buying').then((m) => ({ default: m.TradeBuying })))
const TradeTransferPage = lazy(() => import('./trade/Detail').then((m) => ({ default: m.TradeTransferPage })))
const TradeStock = lazy(() => import('./trade/Stock').then((m) => ({ default: m.TradeStock })))
const TradeSelling = lazy(() => import('./trade/Selling').then((m) => ({ default: m.TradeSelling })))
const TradeRetailPage = lazy(() => import('./trade/Selling').then((m) => ({ default: m.TradeRetailPage })))
const TradeMoney = lazy(() => import('./trade/Money').then((m) => ({ default: m.TradeMoney })))
const TradeWarranty = lazy(() => import('./trade/Warranty').then((m) => ({ default: m.TradeWarranty })))
const TradeRewards = lazy(() => import('./trade/Rewards').then((m) => ({ default: m.TradeRewards })))
const TradeCredit = lazy(() => import('./trade/Credit').then((m) => ({ default: m.TradeCredit })))
const TradeDealerPrices = lazy(() => import('./trade/DealerPrices').then((m) => ({ default: m.TradeDealerPrices })))
const TradeReports = lazy(() => import('./trade/Reports').then((m) => ({ default: m.TradeReports })))

/**
 * The partner portal (docs/PARTNER_NETWORK_PLAN.md): what a vendor's, distributor's or dealer's
 * login sees. The same glass frame as the staff app, with the partner's own pages only. Every
 * figure comes from the server's /portal endpoints, which show this partner's records and nothing else.
 */
type NavItem = { to: string; label: string; icon: typeof LayoutDashboard; end?: boolean }
const VENDOR_NAV: NavItem[] = [
  { to: '/portal', label: 'Overview', icon: LayoutDashboard, end: true },
  { to: '/portal/requests', label: 'Requests', icon: FileQuestion },
  { to: '/portal/orders', label: 'Orders', icon: ClipboardList },
  { to: '/portal/claims', label: 'Claims', icon: PackageX },
  { to: '/portal/sales-through', label: 'Sales-through', icon: TrendingUp },
  { to: '/portal/bills', label: 'Bills', icon: Receipt },
  { to: '/portal/payments', label: 'Payments', icon: Wallet },
  { to: '/portal/credit', label: 'Credit', icon: Gauge },
  { to: '/portal/statement', label: 'Statement', icon: BookOpen },
]
const TRADE_NAV: NavItem[] = [
  { to: '/portal', label: 'Overview', icon: LayoutDashboard, end: true },
  { to: '/portal/buying', label: 'Buying', icon: ShoppingCart },
  { to: '/portal/stock', label: 'Stock', icon: Boxes },
  { to: '/portal/selling', label: 'Selling', icon: Store },
  { to: '/portal/money', label: 'Money', icon: HandCoins },
  { to: '/portal/credit', label: 'Credit', icon: Gauge },
  { to: '/portal/warranty', label: 'Warranty', icon: ShieldCheck },
  { to: '/portal/rewards', label: 'Rewards', icon: Award },
  { to: '/portal/reports', label: 'Reports', icon: FileBarChart },
]
// A distributor also keeps its own prices for its dealers (phase H1).
const DIST_NAV: NavItem[] = [...TRADE_NAV.slice(0, 4), { to: '/portal/prices', label: 'Dealer prices', icon: Tags }, ...TRADE_NAV.slice(4)]
const useNav = () => {
  const kind = useAuth((s) => s.profile?.partner?.kind)
  return kind === 'vendor' ? VENDOR_NAV : kind === 'distributor' ? DIST_NAV : kind === 'dealer' ? TRADE_NAV : []
}

function Pill({ id }: { id: string }) {
  return (
    <motion.span
      layoutId={id}
      transition={springTab}
      aria-hidden
      className="absolute inset-0 rounded-[inherit] bg-accent bg-[image:var(--accent-grad)] shadow-[inset_0_1px_0_rgba(255,255,255,0.3),0_8px_20px_color-mix(in_srgb,var(--accent)_32%,transparent)]"
    />
  )
}

const isOn = (pathname: string, n: NavItem) => (n.end ? pathname === n.to : pathname === n.to || pathname.startsWith(n.to + '/'))

function Sidebar() {
  const { pathname } = useLocation()
  const NAV = useNav()
  return (
    <aside className="glass-clear no-print relative z-30 my-3 ml-3 hidden w-[248px] shrink-0 flex-col rounded-[30px] md:flex">
      <div className="flex items-center gap-2.5 px-5 pb-3 pt-5">
        <BrandMark size={44} />
        <Wordmark className="truncate text-[17px]" />
      </div>
      <LayoutGroup id="portal-rail">
        <nav className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto px-3 py-2" aria-label="Portal">
          {NAV.map((n) => {
            const active = isOn(pathname, n)
            return (
              <Link
                key={n.to}
                to={n.to}
                aria-current={active ? 'page' : undefined}
                className={cn('press relative isolate flex h-11 shrink-0 items-center gap-3 rounded-[16px] px-3.5 text-[13.5px] font-bold', active ? 'text-accent-fg' : 'text-dim hover:bg-hover hover:text-fg')}
              >
                {active && <Pill id="portal-rail-pill" />}
                <n.icon className="relative z-[1] h-[21px] w-[21px] shrink-0" strokeWidth={active ? 2.1 : 1.8} />
                <span className="relative z-[1] truncate">{n.label}</span>
              </Link>
            )
          })}
        </nav>
      </LayoutGroup>
    </aside>
  )
}

const iconBtn = 'press relative grid h-10 w-10 shrink-0 place-items-center rounded-full text-dim hover:bg-hover hover:text-fg'

function AccountMenu() {
  const profile = useAuth((s) => s.profile)
  const clear = useAuth((s) => s.clear)
  const { theme, setTheme } = useUi()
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
        <button className="press flex shrink-0 items-center gap-2.5 rounded-full p-0.5 ring-2 ring-transparent hover:ring-[color-mix(in_srgb,var(--accent)_30%,transparent)]" aria-label="Account menu">
          <Avatar name={profile?.user.name} />
        </button>
      </MenuTrigger>
      <MenuContent className="min-w-60">
        <div className="px-3 py-2">
          <p className="truncate text-sm font-extrabold">{profile?.user.name}</p>
          <p className="truncate text-xs text-dim">
            {profile?.partner?.name} · portal of {profile?.tenant.name}
          </p>
        </div>
        <MenuSep />
        <MenuItem onSelect={() => navigate('/portal/account')}>
          <UserCog className="h-4 w-4" /> Account & password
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
  const profile = useAuth((s) => s.profile)
  const NAV = useNav()
  const current = NAV.filter((n) => isOn(pathname, n))[0]
  return (
    <header className="no-print sticky top-0 z-20 px-3 pb-2 pt-[calc(0.75rem+env(safe-area-inset-top))] md:px-5 md:pt-3">
      <div className="glass-clear flex h-[60px] items-center gap-1.5 rounded-[22px] pl-3 pr-2 md:gap-2 md:rounded-full md:pl-5">
        <div className="flex min-w-0 flex-1 items-center gap-2 md:hidden">
          <BrandMark size={32} />
          <span className="truncate font-extrabold">{current?.label || 'Portal'}</span>
        </div>
        <p className="hidden min-w-0 flex-1 truncate text-[13.5px] font-bold text-dim md:block">
          {profile?.partner?.name} <span className="font-semibold text-faint">· partner portal of {profile?.tenant.name}</span>
        </p>
        <NotificationsMenu buttonClassName={iconBtn} />
        <AccountMenu />
      </div>
    </header>
  )
}

function BottomNav() {
  const NAV = useNav()
  return (
    <LayoutGroup id="portal-bottom">
      {/* A vendor has more pages than fit across a phone: the bar scrolls sideways instead of squeezing them. */}
      <nav className="glass-clear no-print fixed inset-x-3 bottom-[calc(8px+env(safe-area-inset-bottom))] z-30 flex overflow-x-auto rounded-[26px] px-1.5 [scrollbar-width:none] md:hidden [&::-webkit-scrollbar]:hidden" aria-label="Portal">
        {NAV.map((n) => (
          <NavLink key={n.to} to={n.to} end={n.end} className={({ isActive }) => cn('press flex min-w-[54px] flex-1 shrink-0 flex-col items-center gap-1 whitespace-nowrap px-1 py-2 text-[10.5px] font-bold text-faint', isActive && 'text-accent')}>
            {({ isActive }) => (
              <>
                <span className={cn('relative isolate grid h-8 w-12 place-items-center rounded-2xl', isActive && 'text-accent-fg')}>
                  {isActive && <Pill id="portal-bottom-pill" />}
                  <n.icon className="relative z-[1] h-5 w-5" />
                </span>
                {n.label}
              </>
            )}
          </NavLink>
        ))}
      </nav>
    </LayoutGroup>
  )
}

export default function PortalApp() {
  const { pathname } = useLocation()
  const kind = useAuth((s) => s.profile?.partner?.kind)
  const canvas = useRef<HTMLDivElement>(null)
  useEffect(() => {
    canvas.current?.scrollTo(0, 0)
    window.scrollTo(0, 0)
  }, [pathname])
  return (
    <TipProvider>
      <div className="app-frame min-h-full md:h-screen">
        <div className="aurora no-print" aria-hidden>
          <i />
          <i />
          <i />
        </div>
        <div className="app-shell relative z-[1] md:flex md:h-full md:overflow-hidden">
          <Sidebar />
          <div ref={canvas} className="app-canvas min-w-0 flex-1 md:h-full md:overflow-y-auto">
            <Topbar />
            <main className="w-full px-4 pb-28 pt-2 md:px-6 md:pb-12">
              <PageBoundary resetKey={pathname}>
                <Suspense fallback={<SkeletonRows />}>
                  {kind === 'vendor' ? (
                    <Routes>
                      <Route index element={<PortalHome />} />
                      <Route path="requests" element={<PortalQuotes />} />
                      <Route path="requests/:id" element={<PortalQuote />} />
                      <Route path="orders" element={<PortalOrders />} />
                      <Route path="orders/:id" element={<PortalOrder />} />
                      <Route path="claims" element={<PortalClaims />} />
                      <Route path="claims/:id" element={<PortalClaim />} />
                      <Route path="sales-through" element={<PortalSalesThrough />} />
                      <Route path="bills" element={<PortalBills />} />
                      <Route path="bills/:id" element={<PortalBill />} />
                      <Route path="payments" element={<PortalPayments />} />
                      <Route path="credit" element={<PortalCredit />} />
                      <Route path="statement" element={<PortalStatement />} />
                      <Route path="account" element={<PortalAccount />} />
                      <Route path="*" element={<Navigate to="/portal" replace />} />
                    </Routes>
                  ) : kind === 'distributor' || kind === 'dealer' ? (
                    <Routes>
                      <Route index element={<TradeHome />} />
                      <Route path="buying" element={<TradeBuying />} />
                      <Route path="buying/:id" element={<TradeTransferPage side="buy" />} />
                      <Route path="stock" element={<TradeStock />} />
                      <Route path="selling" element={<TradeSelling />} />
                      {kind === 'dealer' && <Route path="selling/retail/:id" element={<TradeRetailPage />} />}
                      {kind === 'distributor' && <Route path="selling/:id" element={<TradeTransferPage side="sell" />} />}
                      {kind === 'distributor' && <Route path="prices" element={<TradeDealerPrices />} />}
                      <Route path="money" element={<TradeMoney />} />
                      <Route path="credit" element={<TradeCredit />} />
                      <Route path="warranty" element={<TradeWarranty />} />
                      <Route path="rewards" element={<TradeRewards />} />
                      <Route path="reports" element={<TradeReports />} />
                      <Route path="account" element={<PortalAccount />} />
                      <Route path="*" element={<Navigate to="/portal" replace />} />
                    </Routes>
                  ) : (
                    <Routes>
                      <Route path="account" element={<PortalAccount />} />
                      <Route path="*" element={<Empty title="Your portal is being set up">The company has not opened these pages for your account yet.</Empty>} />
                    </Routes>
                  )}
                </Suspense>
              </PageBoundary>
            </main>
          </div>
        </div>
        <BottomNav />
      </div>
    </TipProvider>
  )
}
