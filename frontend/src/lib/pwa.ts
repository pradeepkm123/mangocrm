import { create } from 'zustand'
import { api, get, post } from '@/lib/api'
import { isApp, loadNative } from '@/lib/app'

type InstallEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }> }

/** Holds the browser's deferred install prompt so a button can show it later. */
export const usePwa = create<{ installEvent: InstallEvent | null; installed: boolean }>(() => ({
  installEvent: null,
  installed: typeof window !== 'undefined' && window.matchMedia?.('(display-mode: standalone)').matches,
}))

/** Register the service worker (production builds only; the dev server serves modules that must not be cached). */
export function registerPwa() {
  // The Android app is already installed and opens the live site itself; a service worker would only keep old pages.
  if (isApp()) return usePwa.setState({ installEvent: null, installed: true })
  if (!('serviceWorker' in navigator) || !import.meta.env.PROD) return
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}))
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault()
    usePwa.setState({ installEvent: e as InstallEvent })
  })
  window.addEventListener('appinstalled', () => usePwa.setState({ installEvent: null, installed: true }))
}

export async function promptInstall() {
  const e = usePwa.getState().installEvent
  if (!e) return false
  await e.prompt()
  const { outcome } = await e.userChoice
  usePwa.setState({ installEvent: null })
  return outcome === 'accepted'
}

const b64ToUint8 = (b64: string) => {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4)
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'))
  return Uint8Array.from(raw, (c) => c.charCodeAt(0))
}

export const pushSupported = () => isApp() || 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window

/** Current push state for this browser (or, in the Android app, this phone). */
export async function pushStatus(): Promise<{ supported: boolean; configured: boolean; subscribed: boolean; permission: NotificationPermission | 'unsupported' }> {
  if (isApp()) return (await loadNative()).nativePushStatus()
  if (!pushSupported()) return { supported: false, configured: false, subscribed: false, permission: 'unsupported' }
  const key = await get<{ configured: boolean; publicKey: string | null }>('/push/key')
  const reg = await navigator.serviceWorker.getRegistration()
  const sub = await reg?.pushManager.getSubscription()
  return { supported: true, configured: key.configured, subscribed: Boolean(sub), permission: Notification.permission }
}

export async function enablePush() {
  if (isApp()) return (await loadNative()).enableNativePush()
  const key = await get<{ configured: boolean; publicKey: string | null }>('/push/key')
  if (!key.configured || !key.publicKey) throw new Error('Push notifications are not set up on the server yet. Ask your administrator.')
  const reg = (await navigator.serviceWorker.getRegistration()) || (await navigator.serviceWorker.register('/sw.js'))
  await navigator.serviceWorker.ready
  const permission = await Notification.requestPermission()
  if (permission !== 'granted') throw new Error('Notifications are blocked for this site. Allow them in your browser settings.')
  const sub = (await reg.pushManager.getSubscription()) || (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToUint8(key.publicKey) }))
  const json = sub.toJSON()
  await post('/push/subscribe', { endpoint: json.endpoint, keys: json.keys })
}

export async function disablePush() {
  if (isApp()) return (await loadNative()).disableNativePush()
  const reg = await navigator.serviceWorker.getRegistration()
  const sub = await reg?.pushManager.getSubscription()
  if (!sub) return
  await api('/push/unsubscribe', { method: 'POST', body: { endpoint: sub.endpoint } }).catch(() => {})
  await sub.unsubscribe()
}

/** Before signing out in the Android app: stop this phone's notifications for the person leaving. */
export async function beforeSignOut() {
  if (isApp()) await (await loadNative()).disableNativePush().catch(() => undefined)
}
