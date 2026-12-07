import { lazy, Suspense, useEffect, type ReactNode } from 'react'
import { Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { Loader2 } from 'lucide-react'
import { useAuth } from '@/store/auth'
import { AppShell } from '@/components/layout/AppShell'
import { homePath } from '@/components/layout/nav'
import { Empty } from '@/components/ui/misc'
import { useSession } from '@/features/auth/session'
import { LoginPage, RegisterPage, ForgotPage, ResetPage, AcceptInvitePage, VerifyEmailPage } from '@/features/auth/AuthPages'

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

/** Route-level permission gate (the API enforces the same permissions). */
function Gate({ perm, superadmin, children }: { perm?: string; superadmin?: boolean; children: ReactNode }) {
  const profile = useAuth((s) => s.profile)
  const ok = superadmin ? profile?.platformRole === 'superadmin' : !perm || profile?.permissions.includes(perm)
  if (!ok) return <Empty title="You don’t have access to this page">Ask your administrator for the “{perm || 'platform admin'}” permission.</Empty>
  return <>{children}</>
}

export default function App() {
  const { restore } = useSession()
  const ready = useAuth((s) => s.ready)
  const profile = useAuth((s) => s.profile)
  useEffect(() => {
    restore()
  }, [restore])
  if (!ready) return <Spinner />

  const guest = (el: ReactNode) => (profile ? <Navigate to={homePath(profile)} replace /> : el)
  const g = (perm: string | undefined, el: ReactNode) => <Gate perm={perm}>{el}</Gate>
  return (
    <Suspense fallback={<Spinner />}>
      <Routes>
        <Route path="/login" element={guest(<LoginPage />)} />
        <Route path="/register" element={guest(<RegisterPage />)} />
        <Route path="/forgot-password" element={<ForgotPage />} />
        <Route path="/reset-password" element={<ResetPage />} />
        <Route path="/accept-invite" element={<AcceptInvitePage />} />
        <Route path="/verify-email" element={<VerifyEmailPage />} />
        <Route
          element={
            <RequireAuth>
              <AppShell />
            </RequireAuth>
          }
        >
          <Route index element={<Navigate to={homePath(profile)} replace />} />
          <Route path="/dashboard" element={g('dashboard.view', <DashboardPage />)} />
          <Route path="/todo" element={g('tasks.view', <TodoPage />)} />
          <Route path="/leads" element={g('leads.view', <LeadsPage />)} />
          <Route path="/leads/:id" element={g('leads.view', <LeadDetail />)} />
          <Route path="/customers" element={g('customers.view', <CustomersPage />)} />
          <Route path="/customers/:id" element={g('customers.view', <CustomerDetail />)} />
          <Route path="/services" element={g('services.view', <ServicesPage />)} />
          <Route path="/services/:id" element={g('services.view', <ServiceDetail />)} />
          <Route path="/billing" element={g('billing.view', <BillingPage />)} />
          <Route path="/billing/new" element={g('billing.create', <DocEditor />)} />
          <Route path="/billing/:id" element={g('billing.view', <DocView />)} />
          <Route path="/billing/:id/edit" element={g('billing.edit', <DocEditor />)} />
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
          <Route path="*" element={<Empty title="Page not found">The page you’re looking for doesn’t exist.</Empty>} />
        </Route>
      </Routes>
    </Suspense>
  )
}
