import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'
import { isApp, loadNative } from './app'

export const cn = (...c: ClassValue[]) => twMerge(clsx(c))

export const APP_NAME = import.meta.env.VITE_APP_NAME || 'MangoFlo'

/** The API's address (see vite.config.ts): '' when the API is on the address the website is served from. */
export const API_URL = __API_URL__
/** The API's full address, for links people copy: calendar feeds, webhooks, the phone app. */
export const apiOrigin = () => API_URL || window.location.origin

/** Money from the API is integer paise. */
export const inr = (paise?: number | null, opts: { decimals?: boolean } = {}) =>
  '₹' +
  (Number(paise || 0) / 100).toLocaleString('en-IN', {
    minimumFractionDigits: opts.decimals ? 2 : 0,
    maximumFractionDigits: opts.decimals ? 2 : 0,
  })

/** Compact INR: ₹1.2L, ₹3.4Cr */
export const inrShort = (paise?: number | null) => {
  const r = Number(paise || 0) / 100
  if (r >= 1e7) return `₹${(r / 1e7).toFixed(r >= 1e8 ? 0 : 1)}Cr`
  if (r >= 1e5) return `₹${(r / 1e5).toFixed(r >= 1e6 ? 0 : 1)}L`
  if (r >= 1e3) return `₹${(r / 1e3).toFixed(r >= 1e4 ? 0 : 1)}K`
  return `₹${r.toFixed(0)}`
}

export const toRupees = (paise?: number | null) => (paise == null ? '' : String(Number(paise) / 100))

const TZ = 'Asia/Kolkata'
export const fmtDate = (d?: string | Date | null) =>
  d ? new Date(d).toLocaleDateString('en-IN', { timeZone: TZ, day: 'numeric', month: 'short', year: 'numeric' }) : '—'
export const fmtDateTime = (d?: string | Date | null) =>
  d
    ? new Date(d).toLocaleString('en-IN', { timeZone: TZ, day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true })
    : '—'
/** YYYY-MM-DD in IST */
export const ymd = (d: Date = new Date()) => d.toLocaleDateString('en-CA', { timeZone: TZ })
export const addDays = (s: string, n: number) => {
  const d = new Date(`${s}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}
export const fmtYmd = (s?: string | null) =>
  s ? new Date(`${s}T12:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' }) : '—'

export const ago = (d?: string | Date | null) => {
  if (!d) return ''
  const s = Math.round((Date.now() - new Date(d).getTime()) / 1000)
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)}m ago`
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`
  if (s < 86400 * 7) return `${Math.floor(s / 86400)}d ago`
  return fmtDate(d)
}

/**
 * The name a greeting uses: the first name ("Priya" for Priya Raman, without Mr. or Dr.). A name that
 * is a role rather than a person's ("Super Admin", the platform owner's until they set their own in
 * My profile) is used whole, so nobody is greeted as "Super" or "Platform".
 */
export function greetName(name?: string | null) {
  const n = (name || '').trim().replace(/^(mr|ms|mrs|miss|dr|m\/s)\.?\s+/i, '')
  if (!n) return ''
  return /\badmin(istrator)?\b/i.test(n) ? n : n.split(/\s+/)[0]
}

export const initials = (name?: string) =>
  (name || '?')
    .replace(/^(mr|ms|mrs|miss|dr|m\/s)\.?\s+/i, '')
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase())
    .join('')

export const greet = () => {
  const h = Number(new Date().toLocaleString('en-GB', { timeZone: TZ, hour: '2-digit', hour12: false }))
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'
}

export function downloadBlob(blob: Blob, filename: string) {
  // Android WebView ignores <a download>; the app saves the file to Downloads/MangoFlo instead.
  if (isApp()) return void loadNative().then((n) => n.saveDownload(blob, filename))
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
