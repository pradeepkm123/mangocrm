import { registerPlugin, type PermissionState, type PluginListenerHandle } from '@capacitor/core'
import { PushNotifications } from '@capacitor/push-notifications'
import { toast } from 'sonner'
import { get, post } from '@/lib/api'
import { useAuth } from '@/store/auth'

/**
 * The MangoFlo Android app's native features (frontend/android, docs/modules/android-app.md).
 * Loaded only inside the app — see `isApp()` / `loadNative()` in ./app.
 */

// ---------------- Plugins (Java code in frontend/android/app/src/main/java/com/mangoflo/crm) ----------------

export type AppInfo = { version: string; build: number; apiUrl: string; model: string; android: string; push: boolean }
type SavedFile = { uri: string; folder: string | null; opened: boolean }

interface AppToolsPlugin {
  info(): Promise<AppInfo>
  saveFile(o: { name: string; mime: string; data: string; open?: boolean }): Promise<SavedFile>
  openFile(o: { uri: string; mime?: string }): Promise<{ opened: boolean }>
  print(o: { name: string }): Promise<void>
  reload(): Promise<void>
  openAppSettings(): Promise<void>
  batteryStatus(): Promise<{ restricted: boolean }>
  openBatterySettings(): Promise<void>
}

export type CallSyncStatus = {
  configured: boolean
  revoked: boolean
  deviceId: string | null
  deviceName: string | null
  userName: string | null
  /** `at`: last check. The counts are from the last run that sent calls (`sentAt`), if any. */
  lastSync?: { at: number; sentAt?: number; received?: number; created?: number; callLeads?: number; missed?: number }
  lastError?: string
  lastErrorAt?: number
  /** GET /calls/ingest as the phone last saw it. */
  server?: { user: { id: string; name: string }; minCallSeconds: number; capture: { incoming: boolean; outgoing: boolean; missed: boolean }; track: string; trackSimSlot: number | null }
  uploadUrl: string
  deviceModel: string
}
type CallPermissions = { callLog: PermissionState; phone: PermissionState }

interface CallSyncPlugin {
  status(): Promise<CallSyncStatus>
  configure(o: { token: string; deviceId: string; deviceName: string; userName?: string }): Promise<CallSyncStatus>
  syncNow(): Promise<CallSyncStatus & { ok: boolean; error?: string; sent: number; created: number }>
  clear(): Promise<CallSyncStatus>
  checkPermissions(): Promise<CallPermissions>
  requestPermissions(o?: { permissions: (keyof CallPermissions)[] }): Promise<CallPermissions>
}

export type TrackPoint = { lat: number; lng: number; accuracy: number; at: string }
type TrackerStatus = { running: boolean; intervalSec: number; queued: number; lastFix?: TrackPoint }

interface FieldTrackerPlugin {
  start(o: { intervalSec: number }): Promise<TrackerStatus>
  stop(): Promise<TrackerStatus>
  takePoints(): Promise<{ points: TrackPoint[] }>
  status(): Promise<TrackerStatus>
}

export const AppTools = registerPlugin<AppToolsPlugin>('AppTools')
export const CallSync = registerPlugin<CallSyncPlugin>('CallSync')
export const FieldTracker = registerPlugin<FieldTrackerPlugin>('FieldTracker')

let info: Promise<AppInfo> | null = null
export const appInfo = () => (info ??= AppTools.info())

// ---------------- Files ----------------

const base64 = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result).slice(String(r.result).indexOf(',') + 1))
    r.onerror = () => reject(new Error('Could not read the file'))
    r.readAsDataURL(blob)
  })

/** A download in the app: saved to Downloads/MangoFlo, with "Open" on the message. */
export async function saveDownload(blob: Blob, filename: string) {
  try {
    const mime = blob.type || 'application/octet-stream'
    const saved = await AppTools.saveFile({ name: filename, mime, data: await base64(blob) })
    toast.success(`Saved to ${saved.folder ?? 'Downloads'}`, {
      description: filename,
      action: { label: 'Open', onClick: () => void AppTools.openFile({ uri: saved.uri, mime }).then((r) => r.opened || toast.error('No app on this phone opens this file type')) },
    })
  } catch (e) {
    toast.error((e as Error).message)
  }
}

/** A document (PDF) to look at: opened in the phone's viewer; saved to Downloads when it has none. */
export async function openDocument(blob: Blob, filename: string) {
  const mime = blob.type || 'application/pdf'
  const shown = await AppTools.saveFile({ name: filename, mime, data: await base64(blob), open: true })
  if (!shown.opened) await saveDownload(blob, filename)
}

// ---------------- Push notifications (Firebase Cloud Messaging) ----------------

const PUSH_TOKEN = 'app:pushToken'
const PUSH_USER = 'app:pushUser'
/** Set when the person turned phone alerts off themselves, so signing in again (theirs or another's) does not turn them back on. */
const PUSH_OFF = 'app:pushOff'

/** Same shape as the browser's push status, so the existing switches work unchanged. */
export async function nativePushStatus(): Promise<{ supported: boolean; configured: boolean; subscribed: boolean; permission: NotificationPermission | 'unsupported' }> {
  if (!(await appInfo()).push) return { supported: false, configured: false, subscribed: false, permission: 'unsupported' }
  const [server, perm] = await Promise.all([get<{ configured: boolean }>('/push/native'), PushNotifications.checkPermissions()])
  const me = useAuth.getState().profile?.user.id
  const subscribed = Boolean(localStorage.getItem(PUSH_TOKEN)) && localStorage.getItem(PUSH_USER) === me
  return { supported: true, configured: server.configured, subscribed, permission: perm.receive === 'granted' ? 'granted' : perm.receive === 'denied' ? 'denied' : 'default' }
}

/** Ask for permission if needed, get this phone's Firebase token and give it to the server for the signed-in person. */
export async function enableNativePush() {
  if (!(await appInfo()).push) throw new Error('This copy of the app was built without notifications. Ask your administrator for the full app.')
  const server = await get<{ configured: boolean }>('/push/native')
  if (!server.configured) throw new Error('Phone notifications are not set up on the server yet. Ask your administrator.')
  let perm = await PushNotifications.checkPermissions()
  if (perm.receive !== 'granted') perm = await PushNotifications.requestPermissions()
  if (perm.receive !== 'granted') throw new Error('Notifications are off for MangoFlo. Turn them on in the phone’s Settings → Apps → MangoFlo → Notifications.')
  const handles: PluginListenerHandle[] = []
  const token = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('The phone did not answer. Check the internet connection and try again.')), 20_000)
    void (async () => {
      handles.push(await PushNotifications.addListener('registration', (t) => { clearTimeout(timer); resolve(t.value) }))
      handles.push(await PushNotifications.addListener('registrationError', (e) => { clearTimeout(timer); reject(new Error(e.error || 'Could not turn on notifications')) }))
      await PushNotifications.register()
    })().catch(reject)
  }).finally(() => handles.forEach((h) => void h.remove()))
  const { version } = await appInfo()
  await post('/push/native', { token, platform: 'android', appVersion: version })
  localStorage.setItem(PUSH_TOKEN, token)
  localStorage.setItem(PUSH_USER, useAuth.getState().profile?.user.id ?? '')
  localStorage.removeItem(PUSH_OFF)
}

/**
 * Takes this phone off the signed-in person: the server forgets its token (while the sign-in still works) and the Firebase token is
 * dropped. `tellServer` false is for a login the server does not take phones from (a partner's portal login): only the phone lets go,
 * and Firebase then answers "gone" to whatever is still sent for the login before.
 */
async function dropThisPhone(tellServer = true) {
  const token = localStorage.getItem(PUSH_TOKEN)
  localStorage.removeItem(PUSH_TOKEN)
  localStorage.removeItem(PUSH_USER)
  if (!token) return
  if (tellServer) await post('/push/native/unregister', { token }).catch(() => undefined)
  if ((await appInfo()).push) await PushNotifications.unregister().catch(() => undefined)
}

/** The person's own "turn off" in Profile: it stays off on this phone, for whoever signs in next too, until someone turns it on. */
export async function disableNativePush() {
  localStorage.setItem(PUSH_OFF, '1')
  await dropThisPhone()
}

/** Signing out: this phone stops belonging to the person leaving. Whoever signs in next is handed it by syncNativePush. */
export async function leaveNativePush() {
  await dropThisPhone()
}

/** Takes the last login's notifications out of the phone's notification shade, so the next person to pick the phone up does not read them. */
export async function clearShownNotices() {
  if ((await appInfo()).push) await PushNotifications.removeAllDeliveredNotifications()
}

/**
 * After sign-in: if this phone was registered for someone else, or notifications are allowed but
 * not registered yet, register for the current person. Asks for permission once per install.
 */
export async function syncNativePush() {
  // A partner's portal login is not handed a phone (the server refuses it), and what the login before left on it is not theirs to keep.
  if (useAuth.getState().profile?.partner) return dropThisPhone(false).catch(() => undefined)
  if (localStorage.getItem(PUSH_OFF)) return
  try {
    const s = await nativePushStatus()
    if (!s.supported || !s.configured || s.subscribed) return
    const asked = localStorage.getItem('app:pushAsked')
    if (s.permission === 'granted' || (s.permission === 'default' && !asked)) {
      localStorage.setItem('app:pushAsked', '1')
      await enableNativePush()
    }
  } catch {
    // The bell keeps working; the switch in Profile shows the reason when used. A phone that is still the login before's is not left
    // with them: it lets go, and the next sign-in (or the switch) registers it for whoever is signed in.
    if (localStorage.getItem(PUSH_USER) !== useAuth.getState().profile?.user.id) await dropThisPhone().catch(() => undefined)
  }
}

export const onNotificationTap = (go: (link: string) => void) =>
  PushNotifications.addListener('pushNotificationActionPerformed', (a) => {
    const link = (a.notification.data as { link?: unknown } | undefined)?.link
    if (typeof link === 'string' && link.startsWith('/')) go(link)
  })

// A session the server closed (everything signed out, the account switched off, which also makes the server forget the phone) ends
// "this phone is registered for them" as well: the next sign-in registers it again.
useAuth.subscribe((s, prev) => {
  if (prev.token && !s.token) localStorage.removeItem(PUSH_USER)
})
