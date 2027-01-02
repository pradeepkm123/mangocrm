import { create } from 'zustand'
import { api, get, post } from '@/lib/api'
import { isApp, loadNative } from '@/lib/app'
import { useAuth } from '@/store/auth'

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
  // "On" means this browser's subscription is the signed-in login's. One the last login left behind is not theirs until it is handed over
  // (at sign-in, or by turning alerts on), so the switch never says "on" for alerts that would go to someone else.
  const mine = Boolean(sub) && localStorage.getItem(WEB_PUSH_USER) === useAuth.getState().profile?.user.id
  return { supported: true, configured: key.configured, subscribed: mine, permission: Notification.permission }
}

/** Set when the person turned alerts off on this browser themselves, so signing in again does not turn them back on. */
const WEB_PUSH_OFF = 'push:web:off'
/** Whose login this browser's subscription was last handed to, so a page load does not hand it over again. */
const WEB_PUSH_USER = 'push:web:user'

/** Gives this browser's subscription (made if there is none yet) to the signed-in login: the server keeps it for that login alone. */
async function subscribeThisBrowser(publicKey: string) {
  const reg = (await navigator.serviceWorker.getRegistration()) || (await navigator.serviceWorker.register('/sw.js'))
  await navigator.serviceWorker.ready
  const sub = (await reg.pushManager.getSubscription()) || (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToUint8(publicKey) }))
  const json = sub.toJSON()
  await post('/push/subscribe', { endpoint: json.endpoint, keys: json.keys })
  localStorage.setItem(WEB_PUSH_USER, useAuth.getState().profile?.user.id ?? '')
  localStorage.removeItem(WEB_PUSH_OFF)
}

export async function enablePush() {
  if (isApp()) return (await loadNative()).enableNativePush()
  const key = await get<{ configured: boolean; publicKey: string | null }>('/push/key')
  if (!key.configured || !key.publicKey) throw new Error('Push notifications are not set up on the server yet. Ask your administrator.')
  const permission = await Notification.requestPermission()
  if (permission !== 'granted') throw new Error('Notifications are blocked for this site. Allow them in your browser settings.')
  await subscribeThisBrowser(key.publicKey)
}

/** Takes this browser's subscription off the signed-in login (the server forgets it) and drops it from the browser. */
async function dropWebSubscription() {
  localStorage.removeItem(WEB_PUSH_USER)
  const reg = await navigator.serviceWorker.getRegistration()
  const sub = await reg?.pushManager.getSubscription()
  if (!sub) return
  await api('/push/unsubscribe', { method: 'POST', body: { endpoint: sub.endpoint } }).catch(() => {})
  await sub.unsubscribe()
}

/**
 * Lets go of this browser's subscription without the server's help: for a login that cannot hold one (a partner's portal login: push is
 * the staff's), or one it could not be handed to. The push service then answers "gone" to anything still sent for the login before, and
 * the server forgets the browser at that answer, so that login's notices stop arriving where someone else is signed in.
 */
async function releaseBrowser() {
  localStorage.removeItem(WEB_PUSH_USER)
  const reg = await navigator.serviceWorker.getRegistration()
  await (await reg?.pushManager.getSubscription())?.unsubscribe()
}

export async function disablePush() {
  if (isApp()) return (await loadNative()).disableNativePush()
  await dropWebSubscription()
  localStorage.setItem(WEB_PUSH_OFF, '1')
}

/**
 * Before signing out: stop this browser's (or, in the Android app, this phone's) notifications for the person leaving, while the
 * sign-in still works. Whoever signs in next on this device is handed it again by syncWebPush / syncNativePush, never the last login's.
 */
export async function beforeSignOut() {
  if (isApp()) {
    const native = await loadNative()
    await native.leaveNativePush().catch(() => undefined)
    await native.clearShownNotices().catch(() => undefined)
    return
  }
  if (!pushSupported()) return
  await dropWebSubscription().catch(() => undefined)
  // What this browser already shows of the last login's notifications (the system's notification list) goes with them.
  const reg = await navigator.serviceWorker.getRegistration().catch(() => undefined)
  for (const n of (await reg?.getNotifications().catch(() => [])) ?? []) n.close()
}

/**
 * After signing in on a browser: when it already allows notifications and the person did not turn them off here, subscribe it for this
 * login (a browser belongs to one login at a time: the server moves the subscription to whoever signed in last). The Android app does
 * the same in NativeBridge. Quiet when push is not set up, and never asks for permission.
 */
export async function syncWebPush() {
  if (isApp() || !pushSupported()) return
  try {
    // A partner's portal login is not handed a browser (the server refuses it), and what the login before left here is not theirs to keep.
    if (useAuth.getState().profile?.partner) return await releaseBrowser()
    if (Notification.permission !== 'granted' || localStorage.getItem(WEB_PUSH_OFF)) return
    const me = useAuth.getState().profile?.user.id
    const reg = await navigator.serviceWorker.getRegistration()
    if (me && localStorage.getItem(WEB_PUSH_USER) === me && (await reg?.pushManager.getSubscription())) return
    const key = await get<{ configured: boolean; publicKey: string | null }>('/push/key')
    if (key.configured && key.publicKey) await subscribeThisBrowser(key.publicKey)
  } catch {
    // It could not be handed to this login (the server or the connection failed): the login before does not keep it either. The bell keeps
    // working; the switch in Profile says Off, and turning it on tries again.
    await releaseBrowser().catch(() => undefined)
  }
}

// Whatever ends a login also ends "this browser was handed to them", including a session the server closed (everything signed out, the
// account switched off, which also makes the server forget the browser): the next sign-in hands the browser over again.
useAuth.subscribe((s, prev) => {
  if (prev.token && !s.token) localStorage.removeItem(WEB_PUSH_USER)
})
