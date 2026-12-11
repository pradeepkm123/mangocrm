import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Toaster } from 'sonner'
import { ApiError } from '@/lib/api'
import { applyDisplay, applyTheme, useUi } from '@/store/ui'
import { ConfirmProvider } from '@/components/ui/dialog'
import { registerPwa } from '@/lib/pwa'
import { initSound } from '@/lib/sound'
import App from './App'
import './index.css'

applyTheme(useUi.getState().theme)
applyDisplay(useUi.getState())
registerPwa()
initSound()
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => applyTheme(useUi.getState().theme))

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
        <Toaster position="top-right" richColors closeButton toastOptions={{ className: 'glass-frosted', style: { fontFamily: 'inherit', borderRadius: 18 } }} />
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
)
