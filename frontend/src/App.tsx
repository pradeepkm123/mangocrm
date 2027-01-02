import { lazy, Suspense, useEffect, type ReactNode } from 'react'
import { Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { Loader2 } from 'lucide-react'
import { MotionConfig } from 'motion/react'
import { useUi } from '@/store/ui'
import { useAuth } from '@/store/auth'
import { AppShell } from '@/components/layout/AppShell'
import { homePath, allowed, type Access } from '@/components/layout/nav'
import { MODULES } from '@/modules'
import { Empty } from '@/components/ui/misc'
import { useSession } from '@/features/auth/session'
import { LoginPage, RegisterPage, ForgotPage, ResetPage, AcceptInvitePage, VerifyEmailPage } from '@/features/auth/AuthPages'
import { HelpButton } from '@/features/help/HelpButton'
import { GuideHost } from '@/features/guide/GuideHost'
import { LeadSheetHost } from '@/features/leads/LeadSheetHost'
import { TicketSheetHost } from '@/features/services/TicketSheetHost'
import { DocSheetHost } from '@/features/billing/DocSheetHost'
import { CustomerSheetHost } from '@/features/customers/CustomerSheetHost'
import { RequestAlertHost } from '@/components/layout/RequestAlert'
import { TwoFactorRequired } from '@/features/auth/TwoFactor'

const DashboardPage = lazy(() => import('@/features/dashboard/DashboardPage'))
const LeadsPage = lazy(() => import('@/features/leads/LeadsPage'))
const LeadDetail = lazy(() => import('@/features/leads/LeadDetail'))
const CustomersPage = lazy(() => import('@/features/customers/CustomersPage'))
const CustomerDetail = lazy(() => import('@/features/customers/CustomerDetail'))
const ServicesPage = lazy(() => import('@/features/services/ServicesPage'))
const ServiceDetail = lazy(() => import('@/features/services/ServiceDetail'))
const BillingPage = lazy(() => import('@/features/billing/BillingPage'))
const DocEditor = lazy(() => import('@/features/billing/DocEditor'))
const DocView = lazy(() => import('@/features/billing/DocView'))
const PaymentsPage = lazy(() => import('@/features/billing/PaymentsPage'))
const TodoPage = lazy(() => import('@/features/tasks/TodoPage'))
const TeamPage = lazy(() => import('@/features/team/TeamPage'))
const ReportsPage = lazy(() => import('@/features/reports/ReportsPage'))
const SettingsPage = lazy(() => import('@/features/settings/SettingsPage'))
const ProfilePage = lazy(() => import('@/features/settings/ProfilePage'))
const AuditPage = lazy(() => import('@/features/settings/AuditPage'))
const CompaniesPage = lazy(() => import('@/features/platform/CompaniesPage'))
const PublicServiceReport = lazy(() => import('@/features/services/PublicServiceReport'))
const PublicOutreach = lazy(() => import('@/features/outreach/PublicOutreach'))
const SharedProduct = lazy(() => import('@/features/catalogue/SharedProduct'))
const SubscriptionInvoice = lazy(() => import('@/features/plan/InvoicePage').then((m) => ({ default: m.SubscriptionInvoice })))
const PortalApp = lazy(() => import('@/features/portal/PortalApp'))
const CustomerApp = lazy(() => import('@/features/mypages/CustomerApp'))
const StaffHelperPage = lazy(() => import('@/features/helper/StaffHelperPage'))
const PartnerHelperPage = lazy(() => import('@/features/portal/PartnerHelperPage'))

const Spinner = () => (
  <div className="grid min-h-[50vh] place-items-center text-faint">
    <Loader2 className="h-6 w-6 animate-spin" />
  </div>
)

function RequireAuth({ children }: { children: ReactNode }) {
  const profile = useAuth((s) => s.profile)
  const loc = useLocation()
  if (!profile) return <Navigate to={`/login?next=${encodeURIComponent(loc.pathname + loc.search)}`} replace />
  return <>{children}</>
}

/** Route-level permission + plan gate (the API enforces the same rules). */
function Gate({ children, ...access }: Access & { children: ReactNode }) {
  const profile = useAuth((s) => s.profile)
  if (allowed(profile, access)) return <>{children}</>
  if (access.feature && allowed(profile, { perm: access.perm }))
    return <Empty title="Not included in your plan">Upgrade your plan to use this module.</Empty>
  const perm = Array.isArray(access.perm) ? access.perm.join(' or ') : access.perm
  // The Human Resources tools can only ever be held by HR and the Super Admin: no administrator can hand the key out, so do not suggest it.
  if (perm === 'hrms.manage') return <Empty title="This page is for HR only">Only the HR team and the Super Admin can open the Human Resources tools.</Empty>
  return <Empty title="You don’t have access to this page">Ask your administrator for the “{perm || 'platform admin'}” permission.</Empty>
}

const moduleRoutes = MODULES.flatMap((m) => m.routes || [])

/** "/?say=1" (Google Assistant routine, app shortcut) opens “Speak a reminder” on the to-do list. */
function HomeOrSay({ home }: { home: string }) {
  const { search } = useLocation()
  return <Navigate to={new URLSearchParams(search).get('say') === '1' ? '/todo?say=1' : home} replace />
}

/** The pages an end customer is sent or signs in to: their own portal, the service report and the offer page. */
const CUSTOMER_PAGE = /^\/(my|r|c)\//

export default function App() {
  const { restore } = useSession()
  const ready = useAuth((s) => s.ready)
  const profile = useAuth((s) => s.profile)
  const reduceMotion = useUi((s) => s.reduceMotion)
  const { pathname } = useLocation()
  const customerPage = CUSTOMER_PAGE.test(pathname)
  useEffect(() => {
    // Whoever used this browser before (a staff or portal login) is not signed back in behind a customer's page: no live connection of
    // theirs, no pop-ups of their notifications on the customer's screen. Their session starts when the browser opens the app itself.
    if (customerPage) useAuth.getState().setReady()
    else void restore()
  }, [restore, customerPage])
  // An end customer's own pages (/my/<company>): their own sign-in, whatever session this browser has.
  if (pathname.startsWith('/my/')) {
    return (
      <MotionConfig reducedMotion={reduceMotion ? 'always' : 'user'}>
        <Suspense fallback={<Spinner />}>
          <CustomerApp />
        </Suspense>
      </MotionConfig>
    )
  }
  if (!ready) return <Spinner />
  // The company requires two-factor sign-in and it is not set up: that set-up is the only page (the API holds the session to it too).
  if (profile?.twoFactorSetup) return <TwoFactorRequired />
  // A vendor's or dealer's portal login sees the partner portal and nothing of the staff app.
  if (profile?.partner) {
    return (
      <MotionConfig reducedMotion={reduceMotion ? 'always' : 'user'}>
        <Suspense fallback={<Spinner />}>
          <Routes>
            <Route path="/reset-password" element={<ResetPage />} />
            <Route path="/accept-invite" element={<AcceptInvitePage />} />
            <Route path="/verify-email" element={<VerifyEmailPage />} />
            {/* The Helper as a full page of its own (no menu): opened by the Helper button in the portal. */}
            <Route path="/portal/helper" element={<PartnerHelperPage />} />
            <Route path="/portal/*" element={<PortalApp />} />
            <Route path="/p/:token" element={<SharedProduct />} />
            <Route path="*" element={<Navigate to="/portal" replace />} />
          </Routes>
        </Suspense>
      </MotionConfig>
    )
  }

  const guest = (el: ReactNode) => (profile ? <Navigate to={homePath(profile)} replace /> : el)
  const g = (perm: string | undefined, el: ReactNode, feature?: string) => (
    <Gate perm={perm} feature={feature}>
      {el}
    </Gate>
  )
  return (
    // Motion follows the system setting, or stays still when the person turned motion off.
    <MotionConfig reducedMotion={reduceMotion ? 'always' : 'user'}>
    <Suspense fallback={<Spinner />}>
      <Routes>
        <Route path="/login" element={guest(<LoginPage />)} />
        <Route path="/register" element={guest(<RegisterPage />)} />
        <Route path="/forgot-password" element={<ForgotPage />} />
        <Route path="/reset-password" element={<ResetPage />} />
        <Route path="/accept-invite" element={<AcceptInvitePage />} />
        <Route path="/verify-email" element={<VerifyEmailPage />} />
        <Route path="/r/service/:token" element={<PublicServiceReport />} />
        <Route path="/c/:token" element={<PublicOutreach />} />
        <Route path="/p/:token" element={<SharedProduct />} />
        {/* The Helper as a full page of its own (no menu): opened by the Helper button. */}
        <Route
          path="/helper"
          element={
            <RequireAuth>
              <StaffHelperPage />
            </RequireAuth>
          }
        />
        <Route
          element={
            <RequireAuth>
              <AppShell />
              <HelpButton />
              <GuideHost />
            </RequireAuth>
          }
        >
          <Route index element={<HomeOrSay home={homePath(profile)} />} />
          <Route path="/dashboard" element={g('dashboard.view', <DashboardPage />)} />
          <Route path="/todo" element={g('tasks.view', <TodoPage />)} />
          <Route path="/leads" element={g('leads.view', <LeadsPage />, 'leads')} />
          <Route path="/leads/:id" element={g('leads.view', <LeadDetail />, 'leads')} />
          <Route path="/customers" element={g('customers.view', <CustomersPage />)} />
          <Route path="/customers/:id" element={g('customers.view', <CustomerDetail />)} />
          <Route path="/services" element={g('services.view', <ServicesPage />, 'service')} />
          <Route path="/services/:id" element={g('services.view', <ServiceDetail />, 'service')} />
          <Route path="/billing" element={g('billing.view', <BillingPage />, 'billing')} />
          <Route path="/billing/new" element={g('billing.create', <DocEditor />, 'billing')} />
          <Route path="/billing/:id" element={g('billing.view', <DocView />, 'billing')} />
          <Route path="/billing/:id/edit" element={g('billing.edit', <DocEditor />, 'billing')} />
          <Route path="/payments" element={g('payments.view', <PaymentsPage />)} />
          <Route path="/team" element={g('team.view', <TeamPage />)} />
          <Route path="/reports" element={g('reports.view', <ReportsPage />)} />
          <Route path="/settings" element={g('settings.manage', <SettingsPage />)} />
          <Route path="/audit" element={g('audit.view', <AuditPage />)} />
          <Route path="/profile" element={<ProfilePage />} />
          <Route
            path="/companies"
            element={
              <Gate superadmin>
                <CompaniesPage />
              </Gate>
            }
          />
          <Route
            path="/companies/invoices/:id"
            element={
              <Gate superadmin>
                <SubscriptionInvoice platform />
              </Gate>
            }
          />
          {moduleRoutes.map(({ path, perm, feature, when, element: El }) => (
            <Route
              key={path}
              path={path}
              element={
                when && profile && !when(profile) ? (
                  <Navigate to="/" replace />
                ) : (
                  <Gate perm={perm} feature={feature}>
                    <El />
                  </Gate>
                )
              }
            />
          ))}
          <Route path="*" element={<Empty title="Page not found">The page you’re looking for doesn’t exist.</Empty>} />
        </Route>
      </Routes>
      {/* Lead quick view, opened from any page with useLeadSheet.getState().open(id). */}
      {profile && <LeadSheetHost />}
      {/* Service ticket quick view: useTicketSheet.getState().open(id), or open(id, 'assign'). */}
      {profile && <TicketSheetHost />}
      {/* Billing document and customer quick views: useDocSheet / useCustomerSheet .getState().open(id). */}
      {profile && <DocSheetHost />}
      {profile && <CustomerSheetHost />}
      {/* "New request" pop-up for approvers, fed by the realtime notifications (lib/socket.ts). */}
      {profile && <RequestAlertHost />}
    </Suspense>
    </MotionConfig>
  )
}
