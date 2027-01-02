import { lazy, Suspense, useEffect, useRef, type ReactNode } from 'react'
import { Link, NavLink, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { motion, LayoutGroup } from 'motion/react'
import { Award, Boxes, Building2, FileBarChart, BookOpen, ClipboardList, FileQuestion, Gauge, HandCoins, LayoutDashboard, LogOut, MessagesSquare, Monitor, Moon, Package, PackageX, Receipt, ScanBarcode, ShieldCheck, ShoppingCart, Store, Sun, Tags, TrendingUp, UserCog, Users, Wallet } from 'lucide-react'
import { api, get } from '@/lib/api'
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
import { ThemeSwitch } from '@/components/layout/ThemeSwitch'
import { HelperRailButton } from '@/features/helper/Helper'
import { PortalHelper } from '@/features/helper/accounts'
import { PortalHome } from './dashboard'
import { PortalOrders, PortalOrder, PortalBills, PortalBill, PortalPayments, PortalStatement, PortalAccount } from './pages'
import { PortalQuote, PortalQuotes } from './quotes'
import { PortalCredit } from './credit'
import { PortalProfile } from './profile'
import { PortalClaim, PortalClaims } from './claims'
import { PortalSalesThrough } from './sales'
import { usePortalCan } from './ui'

const TradeShop = lazy(() => import('./trade/Shop').then((m) => ({ default: m.TradeShop })))
const TradeProductPage = lazy(() => import('./trade/Shop').then((m) => ({ default: m.TradeProductPage })))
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
const PortalVendorStock = lazy(() => import('./VendorStock').then((m) => ({ default: m.PortalVendorStock })))
const PortalTeam = lazy(() => import('./Team').then((m) => ({ default: m.PortalTeam })))
const PortalMessages = lazy(() => import('./Messages').then((m) => ({ default: m.PortalMessages })))
// The tax invoice on screen: the vendor's own, and the company's invoice to a distributor or dealer (its paper is a big file, loaded when opened).
const InvoiceScreen = lazy(() => import('./invoice/InvoiceScreen').then((m) => ({ default: m.InvoiceScreen })))

/**
 * The partner portal (docs/PARTNER_NETWORK_PLAN.md): what a vendor's, distributor's or dealer's
 * login sees. The same glass frame as the staff app, with the partner's own pages only. Every
 * figure comes from the server's /portal endpoints, which show this partner's records and nothing else.
 */
// perm: what the login's role needs to see the page (phase I3), the same as the API asks for it
// (backend modules/partners/staff.js RULES); a business administrator sees every page.
type NavItem = { to: string; label: string; icon: typeof LayoutDashboard; end?: boolean; perm?: string }
const VENDOR_NAV: NavItem[] = [
  { to: '/portal', label: 'Overview', icon: LayoutDashboard, end: true },
  { to: '/portal/requests', label: 'Requests', icon: FileQuestion, perm: 'orders.view' },
  { to: '/portal/orders', label: 'Orders', icon: ClipboardList, perm: 'orders.view' },
  { to: '/portal/stock', label: 'Stock', icon: Boxes, perm: 'orders.view' },
  { to: '/portal/claims', label: 'Claims', icon: PackageX, perm: 'warranty.view' },
  { to: '/portal/sales-through', label: 'Sales-through', icon: TrendingUp, perm: 'reports.view' },
  { to: '/portal/bills', label: 'Bills', icon: Receipt, perm: 'money.view' },
  { to: '/portal/payments', label: 'Payments', icon: Wallet, perm: 'money.view' },
  { to: '/portal/credit', label: 'Credit', icon: Gauge, perm: 'money.view' },
  { to: '/portal/statement', label: 'Ledger', icon: BookOpen, perm: 'money.view' },
  { to: '/portal/profile', label: 'Profile', icon: Building2 },
  { to: '/portal/messages', label: 'Messages', icon: MessagesSquare, perm: 'messages.view' },
  { to: '/portal/team', label: 'Team', icon: Users, perm: 'users.manage' },
]
const TRADE_NAV: NavItem[] = [
  // Products first: it is what a distributor's or dealer's login opens on.
  { to: '/portal', label: 'Products', icon: Package, end: true, perm: 'buying.view' },
  { to: '/portal/overview', label: 'Overview', icon: LayoutDashboard },
  { to: '/portal/buying', label: 'Buying', icon: ShoppingCart, perm: 'buying.view' },
  { to: '/portal/stock', label: 'Stock', icon: Boxes, perm: 'stock.view' },
  { to: '/portal/selling', label: 'Selling', icon: Store, perm: 'selling.view' },
  { to: '/portal/money', label: 'Money', icon: HandCoins, perm: 'money.view' },
  { to: '/portal/credit', label: 'Credit', icon: Gauge, perm: 'money.view' },
  { to: '/portal/warranty', label: 'Warranty', icon: ShieldCheck, perm: 'warranty.view' },
  { to: '/portal/rewards', label: 'Rewards', icon: Award, perm: 'rewards.view' },
  { to: '/portal/reports', label: 'Reports', icon: FileBarChart, perm: 'reports.view' },
  { to: '/portal/messages', label: 'Messages', icon: MessagesSquare, perm: 'messages.view' },
  { to: '/portal/team', label: 'Team', icon: Users, perm: 'users.manage' },
]
// A distributor also keeps its own prices for its dealers (phase H1).
const DIST_NAV: NavItem[] = [...TRADE_NAV.slice(0, 5), { to: '/portal/prices', label: 'Dealer prices', icon: Tags, perm: 'selling.view' }, ...TRADE_NAV.slice(5)]
/** Unread messages, for the Messages entry (when the role has it). */
const useUnread = (on: boolean) => useQuery({ queryKey: ['conversations', 'portal', 'unread'], queryFn: async () => (await get<{ unread: number }>('/portal/messages/unread')).unread, enabled: on, refetchInterval: 60_000, staleTime: 10_000 }).data || 0
const MSG = '/portal/messages'

const useNav = () => {
  const kind = useAuth((s) => s.profile?.partner?.kind)
  const can = usePortalCan()
  const all = kind === 'vendor' ? VENDOR_NAV : kind === 'distributor' ? DIST_NAV : kind === 'dealer' ? TRADE_NAV : []
  return all.filter((n) => !n.perm || can(n.perm))
}

// A shipment's page: whoever may see buying, selling or stock (the API's rule for a transfer).
const TRANSFER = ['buying.view', 'selling.view', 'stock.view']

/** A page the login's role does not include: said plainly, rather than a page of refusals. */
function Need({ perm, children }: { perm: string | string[]; children: ReactNode }) {
  const can = usePortalCan()
  const role = useAuth((s) => s.profile?.partner?.role?.name)
  if ((Array.isArray(perm) ? perm : [perm]).some((x) => can(x))) return <>{children}</>
  return (
    <Empty title="Your role does not include this page">
      {role ? `Your role is ${role}. ` : ''}Your business administrator can change what your role allows, on the Team page.
    </Empty>
  )
}

/** Where a distributor or dealer lands: the products; a role that cannot buy lands on the Overview. */
function TradeStart() {
  return usePortalCan()('buying.view') ? <TradeShop /> : <Navigate to="/portal/overview" replace />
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

const isOn = (pathname: string, n: NavItem) => (n.end ? pathname === n.to || (n.label === 'Products' && pathname.startsWith('/portal/products/')) : pathname === n.to || pathname.startsWith(n.to + '/'))

function Sidebar() {
  const { pathname } = useLocation()
  const NAV = useNav()
  const unread = useUnread(NAV.some((n) => n.to === MSG))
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
                {n.to === MSG && unread > 0 && <span className="relative z-[1] ml-auto rounded-full bg-bad px-1.5 text-[10.5px] font-bold text-white" aria-label={`${unread} unread`}>{unread}</span>}
              </Link>
            )
          })}
        </nav>
      </LayoutGroup>
      {/* The foot: the Helper's round button, which explains the whole process for this login. */}
      <div className="mx-3 mb-4 mt-2 flex items-center gap-3">
        <HelperRailButton to="/portal/helper" />
        <p className="min-w-0 text-[12px] font-semibold leading-snug text-faint">Not sure what comes next? The Helper shows the whole process.</p>
      </div>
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
          {profile?.partner?.role && <p className="truncate text-xs font-semibold text-faint">{profile.partner.role.name}</p>}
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
        {/* Light and Dark in the bar itself, as in the staff app (System is in the account menu). */}
        <ThemeSwitch className="flex" />
        <NotificationsMenu buttonClassName={iconBtn} />
        <AccountMenu />
      </div>
    </header>
  )
}

/** A distributor's or dealer's phone bar: Home, Products, Scan in the middle, Support and Profile. The other pages are listed on Profile. */
function TradeBar() {
  const { pathname } = useLocation()
  const can = usePortalCan()
  const unread = useUnread(can('messages.view'))
  const item = (to: string, label: string, Icon: typeof LayoutDashboard, active: boolean, dot = false) => (
    <Link to={to} aria-current={active ? 'page' : undefined} className={cn('press flex flex-1 flex-col items-center gap-1 py-2 text-[10.5px] font-bold text-faint', active && 'text-accent')}>
      <span className={cn('relative isolate grid h-8 w-12 place-items-center rounded-2xl', active && 'text-accent-fg')}>
        {active && <Pill id="portal-bottom-pill" />}
        <Icon className="relative z-[1] h-5 w-5" />
        {dot && <span className="absolute right-1 top-0.5 z-[2] h-2 w-2 rounded-full bg-bad" aria-label={`${unread} unread`} />}
      </span>
      {label}
    </Link>
  )
  const products = pathname === '/portal' || pathname.startsWith('/portal/products/')
  return (
    <LayoutGroup id="portal-bottom">
      <nav className="glass-clear no-print fixed inset-x-3 bottom-[calc(8px+env(safe-area-inset-bottom))] z-30 flex items-end rounded-[26px] px-1.5 md:hidden" aria-label="Portal">
        {item('/portal/overview', 'Home', LayoutDashboard, pathname === '/portal/overview')}
        {can('buying.view') && item('/portal', 'Products', Package, products)}
        {can('buying.view') && (
          <div className="flex flex-1 justify-center">
            <Link to="/portal?scan=1" aria-label="Scan a barcode" className="press -mt-5 mb-2 grid h-14 w-14 place-items-center rounded-2xl bg-accent bg-[image:var(--accent-grad)] text-accent-fg shadow-panel">
              <ScanBarcode className="h-6 w-6" />
            </Link>
          </div>
        )}
        {can('messages.view') && item(MSG, 'Support', MessagesSquare, pathname.startsWith(MSG), unread > 0)}
        {item('/portal/account', 'Profile', UserCog, pathname === '/portal/account')}
      </nav>
    </LayoutGroup>
  )
}

/** On a phone, the pages the bar has no room for (a distributor or dealer). */
function PhonePages() {
  const shown = ['/portal/overview', '/portal', MSG]
  const pages = useNav().filter((n) => !shown.includes(n.to))
  return (
    <nav aria-label="More pages" className="mb-4 grid grid-cols-2 gap-2 md:hidden">
      {pages.map((n) => (
        <Link key={n.to} to={n.to} className="press flex items-center gap-2.5 rounded-panel border border-card-line bg-surface px-3.5 py-3 text-[13.5px] font-bold shadow-panel">
          <n.icon className="h-5 w-5 shrink-0 text-accent" aria-hidden />
          <span className="min-w-0 truncate">{n.label}</span>
        </Link>
      ))}
    </nav>
  )
}

function BottomNav() {
  const { pathname } = useLocation()
  const NAV = useNav()
  const unread = useUnread(NAV.some((n) => n.to === MSG))
  return (
    <LayoutGroup id="portal-bottom">
      {/* A vendor has more pages than fit across a phone: the bar scrolls sideways instead of squeezing them. */}
      <nav className="glass-clear no-print fixed inset-x-3 bottom-[calc(8px+env(safe-area-inset-bottom))] z-30 flex overflow-x-auto rounded-[26px] px-1.5 [scrollbar-width:none] md:hidden [&::-webkit-scrollbar]:hidden" aria-label="Portal">
        {NAV.map((n) => {
          const active = isOn(pathname, n)
          return (
            <NavLink key={n.to} to={n.to} end={n.end} className={cn('press flex min-w-[54px] shrink-0 grow basis-auto flex-col items-center gap-1 whitespace-nowrap px-1 py-2 text-[10.5px] font-bold text-faint', active && 'text-accent')}>
              <span className={cn('relative isolate grid h-8 w-12 place-items-center rounded-2xl', active && 'text-accent-fg')}>
                {active && <Pill id="portal-bottom-pill" />}
                <n.icon className="relative z-[1] h-5 w-5" />
                {n.to === MSG && unread > 0 && <span className="absolute right-1 top-0.5 z-[2] h-2 w-2 rounded-full bg-bad" aria-label={`${unread} unread`} />}
              </span>
              {n.label}
            </NavLink>
          )
        })}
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
                      <Route path="requests" element={<Need perm="orders.view"><PortalQuotes /></Need>} />
                      <Route path="requests/:id" element={<Need perm="orders.view"><PortalQuote /></Need>} />
                      <Route path="orders" element={<Need perm="orders.view"><PortalOrders /></Need>} />
                      <Route path="orders/:id" element={<Need perm="orders.view"><PortalOrder /></Need>} />
                      <Route path="orders/:orderId/dispatches/:shipmentId/invoice" element={<Need perm="orders.view"><InvoiceScreen kind="vendor" /></Need>} />
                      <Route path="stock" element={<Need perm="orders.view"><PortalVendorStock /></Need>} />
                      <Route path="claims" element={<Need perm="warranty.view"><PortalClaims /></Need>} />
                      <Route path="claims/:id" element={<Need perm="warranty.view"><PortalClaim /></Need>} />
                      <Route path="sales-through" element={<Need perm="reports.view"><PortalSalesThrough /></Need>} />
                      <Route path="bills" element={<Need perm="money.view"><PortalBills /></Need>} />
                      <Route path="bills/:id" element={<Need perm="money.view"><PortalBill /></Need>} />
                      <Route path="payments" element={<Need perm="money.view"><PortalPayments /></Need>} />
                      <Route path="credit" element={<Need perm="money.view"><PortalCredit /></Need>} />
                      <Route path="statement" element={<Need perm="money.view"><PortalStatement /></Need>} />
                      <Route path="profile" element={<PortalProfile />} />
                      <Route path="messages" element={<Need perm="messages.view"><PortalMessages /></Need>} />
                      <Route path="team" element={<Need perm="users.manage"><PortalTeam /></Need>} />
                      <Route path="account" element={<PortalAccount />} />
                      <Route path="*" element={<Navigate to="/portal" replace />} />
                    </Routes>
                  ) : kind === 'distributor' || kind === 'dealer' ? (
                    <Routes>
                      <Route index element={<TradeStart />} />
                      <Route path="products/:id" element={<Need perm="buying.view"><TradeProductPage /></Need>} />
                      <Route path="overview" element={<TradeHome />} />
                      <Route path="buying" element={<Need perm="buying.view"><TradeBuying /></Need>} />
                      <Route path="buying/:id" element={<Need perm={TRANSFER}><TradeTransferPage side="buy" /></Need>} />
                      {/* The company's invoice of a sale or a bill to this partner, in the supplier format (the page's own permissions, or Money: see). */}
                      <Route path="invoice/transfer/:id" element={<Need perm={[...TRANSFER, 'money.view']}><InvoiceScreen kind="transfer" /></Need>} />
                      <Route path="invoice/bill/:id" element={<Need perm="money.view"><InvoiceScreen kind="bill" /></Need>} />
                      <Route path="stock" element={<Need perm="stock.view"><TradeStock /></Need>} />
                      <Route path="selling" element={<Need perm="selling.view"><TradeSelling /></Need>} />
                      {kind === 'dealer' && <Route path="selling/retail/:id" element={<Need perm="selling.view"><TradeRetailPage /></Need>} />}
                      {kind === 'distributor' && <Route path="selling/:id" element={<Need perm={TRANSFER}><TradeTransferPage side="sell" /></Need>} />}
                      {kind === 'distributor' && <Route path="prices" element={<Need perm="selling.view"><TradeDealerPrices /></Need>} />}
                      <Route path="money" element={<Need perm="money.view"><TradeMoney /></Need>} />
                      <Route path="credit" element={<Need perm="money.view"><TradeCredit /></Need>} />
                      <Route path="warranty" element={<Need perm="warranty.view"><TradeWarranty /></Need>} />
                      <Route path="rewards" element={<Need perm="rewards.view"><TradeRewards /></Need>} />
                      <Route path="reports" element={<Need perm="reports.view"><TradeReports /></Need>} />
                      <Route path="messages" element={<Need perm="messages.view"><PortalMessages /></Need>} />
                      <Route path="team" element={<Need perm="users.manage"><PortalTeam /></Need>} />
                      <Route path="account" element={<><PhonePages /><PortalAccount /></>} />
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
        {kind === 'distributor' || kind === 'dealer' ? <TradeBar /> : <BottomNav />}
        <PortalHelper />
      </div>
    </TipProvider>
  )
}
