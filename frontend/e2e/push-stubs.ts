import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import type { BrowserContext } from '@playwright/test'

/**
 * Stand-ins for the parts of push that cannot be had on a test machine, for e2e/notifications-login.spec.ts. What is real in those tests:
 * the web app, the backend's own push routes and the backend's own sending code. What is played by these stand-ins:
 *  - the browsers' push service: a local HTTPS port that takes what the backend sends (web-push, encrypted as RFC 8291 says), reads it
 *    with the subscription's own key, and answers 410 for a subscription the browser has dropped (or closed for good), as a real push
 *    service does;
 *  - Google's Firebase: a local port for its token and message addresses (FCM_API_BASE); it answers 404 UNREGISTERED for a token the phone
 *    has dropped (or closed for good) and for one it never gave out;
 *  - the browser's push manager (headless Chrome has no push service to subscribe to) and the Android app's Capacitor bridge.
 * Nothing here reaches the internet. The backend must be started with the variables of e2e/push-provider-env.mjs.
 */

export type Providers = { port: number; cert: string; key: string; fcm: string }
/** Whether the backend was started with the stand-ins' variables (e2e/push-provider-env.mjs); null when not. */
export function providers(): Providers | null {
  const { E2E_WEBPUSH_PORT, E2E_WEBPUSH_CERT, E2E_WEBPUSH_KEY, FCM_API_BASE } = process.env
  return E2E_WEBPUSH_PORT && E2E_WEBPUSH_CERT && E2E_WEBPUSH_KEY && FCM_API_BASE ? { port: Number(E2E_WEBPUSH_PORT), cert: E2E_WEBPUSH_CERT, key: E2E_WEBPUSH_KEY, fcm: FCM_API_BASE } : null
}

// ---------------- the browsers' push service ----------------

export type WebNotice = { endpoint: string; title: string; body: string; link: string; tag: string }
export type PushService = {
  /** Every notice the backend sent to a live subscription, in the order it arrived, as the browser reads it. */
  hits: WebNotice[]
  /** A new subscription, the way a browser's push manager makes one (its key pair stays here). */
  create: () => { endpoint: string; p256dh: string; auth: string }
  /** The browser dropped this subscription: the service says "gone" to the next send. */
  drop: (endpoint: string) => void
  close: () => Promise<void>
}

/** RFC 8291 (aes128gcm) as a browser would read a push: the notice in clear. */
function readPush(body: Buffer, receiver: crypto.ECDH, auth: Buffer): string {
  const salt = body.subarray(0, 16)
  const idLen = body[20]
  const sender = body.subarray(21, 21 + idLen)
  const cipher = body.subarray(21 + idLen)
  const secret = receiver.computeSecret(sender)
  const ikm = Buffer.from(crypto.hkdfSync('sha256', secret, auth, Buffer.concat([Buffer.from('WebPush: info\0'), receiver.getPublicKey(), sender]), 32))
  const key = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, 'Content-Encoding: aes128gcm\0', 16))
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, 'Content-Encoding: nonce\0', 12))
  const d = crypto.createDecipheriv('aes-128-gcm', key, nonce)
  d.setAuthTag(cipher.subarray(cipher.length - 16))
  const plain = Buffer.concat([d.update(cipher.subarray(0, cipher.length - 16)), d.final()])
  let end = plain.length
  while (end > 0 && plain[end - 1] === 0) end--
  return plain.subarray(0, end - 1).toString('utf8') // the record ends with a 0x02 delimiter
}

export async function startPushService(): Promise<PushService> {
  const p = providers()
  if (!p) throw new Error('Start the backend with the variables of e2e/push-provider-env.mjs')
  const subs = new Map<string, { ecdh: crypto.ECDH; auth: Buffer }>()
  const dropped = new Set<string>()
  const hits: WebNotice[] = []
  const server = https.createServer({ key: fs.readFileSync(p.key), cert: fs.readFileSync(p.cert) }, (req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => {
      const id = /^\/wp\/([\w-]+)$/.exec(req.url || '')?.[1]
      const sub = id ? subs.get(id) : undefined
      if (!id || !sub) return void res.writeHead(404).end()
      if (dropped.has(id)) return void res.writeHead(410).end()
      try {
        hits.push({ endpoint: `/wp/${id}`, ...JSON.parse(readPush(Buffer.concat(chunks), sub.ecdh, sub.auth)) })
      } catch {
        return void res.writeHead(400).end()
      }
      res.writeHead(201).end()
    })
  })
  await new Promise<void>((resolve) => server.listen(p.port, '127.0.0.1', resolve))
  return {
    hits,
    create: () => {
      const id = crypto.randomBytes(9).toString('base64url')
      const ecdh = crypto.createECDH('prime256v1')
      ecdh.generateKeys()
      const auth = crypto.randomBytes(16)
      subs.set(id, { ecdh, auth })
      return { endpoint: `https://127.0.0.1:${p.port}/wp/${id}`, p256dh: ecdh.getPublicKey().toString('base64url'), auth: auth.toString('base64url') }
    },
    drop: (endpoint) => { const id = /\/wp\/([\w-]+)$/.exec(endpoint)?.[1]; if (id) dropped.add(id) },
    close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()) }),
  }
}

// ---------------- Firebase ----------------

export type PhoneNotice = { token: string; title: string; body: string; link: string; tag: string }
export type Fcm = {
  /** Every message Firebase was asked to deliver, in order. */
  messages: PhoneNotice[]
  /** A phone was given this token (it asked to register): Firebase knows no other, and says UNREGISTERED to any it never gave. */
  born: (token: string) => void
  /** The phone dropped this token: Firebase says UNREGISTERED to the next send. */
  drop: (token: string) => void
  close: () => Promise<void>
}

export async function startFcm(): Promise<Fcm> {
  const p = providers()
  if (!p) throw new Error('Start the backend with the variables of e2e/push-provider-env.mjs')
  const known = new Set<string>()
  const dropped = new Set<string>()
  const messages: PhoneNotice[] = []
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (c: Buffer) => (raw += c))
    req.on('end', () => {
      const json = (status: number, o: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(o))
      if (req.url === '/token') return json(200, { access_token: 'e2e-google-token', expires_in: 3600 })
      if (!/^\/v1\/projects\/[^/]+\/messages:send$/.test(req.url || '') || req.headers.authorization !== 'Bearer e2e-google-token') return json(401, {})
      const m = JSON.parse(raw).message as { token: string; notification: { title: string; body: string }; data: { link: string; tag: string } }
      if (dropped.has(m.token) || !known.has(m.token)) return json(404, { error: { status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] } })
      messages.push({ token: m.token, title: m.notification.title, body: m.notification.body, link: m.data.link, tag: m.data.tag })
      json(200, { name: `projects/e2e/messages/${messages.length}` })
    })
  })
  await new Promise<void>((resolve) => server.listen(Number(new URL(p.fcm).port), '127.0.0.1', resolve))
  return { messages, born: (t) => void known.add(t), drop: (t) => void dropped.add(t), close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()) }) }
}

// ---------------- the browser's push manager ----------------

/**
 * A browser that lets the site show notifications and has a push manager of its own: a subscription lives in the page's storage (so it
 * survives a reload, as a real one does), is made by the push service above, and is dropped at the service when the page unsubscribes.
 */
export async function installBrowserPush(ctx: BrowserContext, service: PushService) {
  const made = new Set<string>()
  await ctx.exposeFunction('e2ePushCreate', () => {
    const sub = service.create()
    made.add(sub.endpoint)
    return sub
  })
  await ctx.exposeFunction('e2ePushDrop', (endpoint: string) => service.drop(endpoint))
  // A browser that is closed for good (the context ends) takes its subscriptions with it: the push service says "gone" from then on.
  ctx.on('close', () => made.forEach((endpoint) => service.drop(endpoint)))
  // Granted for the app's own address. (Needs Playwright's full Chromium, `channel: 'chromium'`: the headless shell answers "denied".)
  await ctx.grantPermissions(['notifications'], { origin: new URL(process.env.BASE_URL || 'http://localhost:5173').origin })
  await ctx.addInitScript(() => {
    const w = window as unknown as Record<string, any>
    if (!w.PushManager) return
    const KEY = 'e2e:push:sub'
    type Sub = { endpoint: string; p256dh: string; auth: string }
    const read = (): Sub | null => { try { return JSON.parse(localStorage.getItem(KEY) || 'null') } catch { return null } }
    const wrap = (s: Sub) => ({
      endpoint: s.endpoint,
      expirationTime: null,
      toJSON: () => ({ endpoint: s.endpoint, expirationTime: null, keys: { p256dh: s.p256dh, auth: s.auth } }),
      unsubscribe: async () => { localStorage.removeItem(KEY); await w.e2ePushDrop(s.endpoint); return true },
    })
    w.PushManager.prototype.getSubscription = async () => { const s = read(); return s ? wrap(s) : null }
    w.PushManager.prototype.subscribe = async () => { const s: Sub = await w.e2ePushCreate(); localStorage.setItem(KEY, JSON.stringify(s)); return wrap(s) }
    w.PushManager.prototype.permissionState = async () => 'granted'
  })
}

// ---------------- the Android app ----------------

export type PhoneCall = { plugin: string; method: string; options?: unknown }
export type Phone = { calls: PhoneCall[] }

/**
 * The page as the Android app runs it: Capacitor's native bridge is there before the app loads, with the plugins the app asks for.
 * The push plugin gives the phone one Firebase token (kept in the page's storage), tells the app about it when asked to register, and
 * drops it (as Firebase does) when asked to unregister. `localStorage['e2e:phone:keep']` makes unregister a no-op: a phone whose sign-out
 * could not finish. Every plugin call is logged in `phone.calls`; `window.__phone.emit(event, data)` plays a tap on a notification.
 */
export async function installPhone(ctx: BrowserContext, fcm: Fcm, phone: Phone) {
  const born = new Set<string>()
  await ctx.exposeFunction('e2ePhoneLog', (c: PhoneCall) => void phone.calls.push(c))
  await ctx.exposeFunction('e2ePhoneBorn', (token: string) => {
    fcm.born(token)
    born.add(token)
  })
  await ctx.exposeFunction('e2ePhoneDrop', (token: string) => fcm.drop(token))
  // An app that is closed for good (the context ends) is one Firebase no longer knows.
  ctx.on('close', () => born.forEach((token) => fcm.drop(token)))
  await ctx.addInitScript(() => {
    const w = window as unknown as Record<string, any>
    const TOKEN = 'e2e:phone:token'
    const token = () => {
      let t = localStorage.getItem(TOKEN)
      if (!t) {
        t = `e2e-phone-${Array.from(crypto.getRandomValues(new Uint8Array(20)), (b) => b.toString(16).padStart(2, '0')).join('')}`
        localStorage.setItem(TOKEN, t)
      }
      return t
    }
    const listeners = new Map<string, { plugin: string; event: string; cb: (d: unknown) => void }>()
    let seq = 0
    const emit = (plugin: string, event: string, data: unknown) => listeners.forEach((l) => { if (l.plugin === plugin && l.event === event) l.cb(data) })
    w.__phone = { emit: (event: string, data: unknown) => emit('PushNotifications', event, data) }
    const header = (name: string, ...methods: [string, ('callback' | 'promise')?][]) => ({ name, methods: methods.map(([n, r]) => ({ name: n, rtype: r ?? 'promise' })) })
    w.androidBridge = { postMessage() { /* the bridge is answered by nativePromise below */ } }
    w.Capacitor = {
      // What Capacitor's own bridge script defines before the app loads (the app asks `isNativePlatform()` at start).
      getPlatform: () => 'android',
      isNativePlatform: () => true,
      PluginHeaders: [
        header('AppTools', ['info'], ['saveFile'], ['openFile'], ['print'], ['reload'], ['openAppSettings'], ['batteryStatus'], ['openBatterySettings']),
        header('CallSync', ['status'], ['configure'], ['syncNow'], ['clear'], ['checkPermissions'], ['requestPermissions']),
        header('FieldTracker', ['start'], ['stop'], ['takePoints'], ['status']),
        header('App', ['addListener', 'callback'], ['removeListener'], ['minimizeApp'], ['exitApp'], ['getInfo'], ['getState'], ['getLaunchUrl']),
        header('PushNotifications', ['checkPermissions'], ['requestPermissions'], ['register'], ['unregister'], ['removeAllDeliveredNotifications'], ['getDeliveredNotifications'], ['addListener', 'callback'], ['removeListener']),
      ],
      nativeCallback(plugin: string, method: string, options: { eventName?: string }, callback: (d: unknown) => void) {
        if (method !== 'addListener') return ''
        const id = String(++seq)
        listeners.set(id, { plugin, event: String(options?.eventName), cb: callback })
        return id
      },
      async nativePromise(plugin: string, method: string, options: { callbackId?: string }) {
        void w.e2ePhoneLog({ plugin, method, options })
        if (method === 'removeListener') { listeners.delete(String(options?.callbackId)); return undefined }
        if (plugin === 'AppTools' && method === 'info') return { version: '1.0.0', build: 1, apiUrl: location.origin, model: 'E2E phone', android: '14', push: true }
        if (plugin === 'FieldTracker') return { running: false, intervalSec: 0, queued: 0, points: [] }
        if (plugin === 'PushNotifications') {
          if (method === 'checkPermissions' || method === 'requestPermissions') return { receive: 'granted' }
          if (method === 'register') {
            const t = token()
            await w.e2ePhoneBorn(t)
            setTimeout(() => emit('PushNotifications', 'registration', { value: t }), 10)
            return undefined
          }
          if (method === 'unregister') {
            if (!localStorage.getItem('e2e:phone:keep')) { const t = localStorage.getItem(TOKEN); localStorage.removeItem(TOKEN); if (t) await w.e2ePhoneDrop(t) }
            return undefined
          }
          if (method === 'getDeliveredNotifications') return { notifications: [] }
        }
        return {}
      },
    }
  })
}
