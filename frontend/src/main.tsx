import { lazy, StrictMode, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Toaster } from 'sonner'
import { ApiError } from '@/lib/api'
import { applyDisplay, applyTheme, useUi } from '@/store/ui'
import { ConfirmProvider } from '@/components/ui/dialog'
import { registerPwa } from '@/lib/pwa'
import { isApp } from '@/lib/app'
import { initSound } from '@/lib/sound'
import App from './App'
import './index.css'

applyTheme(useUi.getState().theme)
applyDisplay(useUi.getState())
registerPwa()
initSound()
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => applyTheme(useUi.getState().theme))

// Android app only: Back button, notification taps, printing (loaded only inside the app).
const NativeBridge = isApp() ? lazy(() => import('@/components/NativeBridge')) : null

const qc = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 20_000,
      refetchOnWindowFocus: true,
      retry: (n, e) => !(e instanceof ApiError && [401, 403, 404, 422].includes(e.status)) && n < 2,
    },
  },
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={qc}>
      <BrowserRouter>
        <ConfirmProvider>
          <App />
        </ConfirmProvider>
        {NativeBridge && (
          <Suspense fallback={null}>
            <NativeBridge />
          </Suspense>
        )}
        {/* On phones, toasts start below the status bar (the inset is 0 in a browser tab). */}
        <Toaster position="top-right" mobileOffset={{ top: 'calc(16px + env(safe-area-inset-top))' }} richColors closeButton toastOptions={{ className: 'glass-frosted', style: { fontFamily: 'inherit', borderRadius: 18 } }} />
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
)
