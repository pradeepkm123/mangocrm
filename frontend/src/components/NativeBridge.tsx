import { useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { App } from '@capacitor/app'
import { startTracking } from '@/features/field/tracker'
import { AppTools, FieldTracker, onNotificationTap, syncNativePush } from '@/lib/native'
import { useAuth } from '@/store/auth'

/** Open dialogs, sheets, menus and pickers close on Escape (Radix and the app's own panels). */
const OPEN_LAYER = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]'

/**
 * Android app wiring that needs the router (mounted only inside the app, see main.tsx):
 * the phone's Back button, notification taps, printing, and a field day route recorded while the
 * page was closed.
 */
export default function NativeBridge() {
  const navigate = useNavigate()
  const userId = useAuth((s) => (s.token ? s.profile?.user.id : undefined))

  useEffect(() => {
    // WebView has no print dialog of its own; Android's print screen also offers "Save as PDF".
    window.print = () => void AppTools.print({ name: document.title || 'MangoFlo' })
    const subs = [
      App.addListener('backButton', ({ canGoBack }) => {
        if (document.querySelector(OPEN_LAYER)) {
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }))
        } else if (canGoBack) {
          window.history.back()
        } else {
          void App.minimizeApp()
        }
      }),
      onNotificationTap((link) => navigate(link)),
    ]
    return () => subs.forEach((s) => void s.then((h) => h.remove()))
  }, [navigate])

  useEffect(() => {
    if (!userId) return
    void syncNativePush()
    void FieldTracker.status()
      .then((s) => s.running && startTracking(s.intervalSec))
      .catch(() => undefined)
  }, [userId])

  return null
}
