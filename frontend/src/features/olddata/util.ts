import { useCallback, useEffect, useRef, useState } from 'react'
import { useQuery, type QueryClient } from '@tanstack/react-query'
import { ApiError, get } from '@/lib/api'
import { fmtDate, fmtDateTime } from '@/lib/utils'
import { useAuth } from '@/store/auth'
import type { Tone } from '@/components/ui/misc'
import { errMsg } from '../shared'
import type { FileState, Meta, OpenedFile, StatusKey } from './types'

// ---------- Words and colours ----------

export const STATUS_TONE: Record<StatusKey, Tone> = { received: 'info', in_review: 'warn', filed: 'ok', imported: 'ok', returned: 'bad' }
export const FILE_STATE: Record<FileState, { label: string; tone: Tone }> = {
  pending: { label: 'Waiting', tone: 'warn' },
  filed: { label: 'Filed', tone: 'ok' },
  imported: { label: 'Read into the system', tone: 'ok' },
}

/** "1 file", "3 files". */
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** A day written YYYY-MM-DD, in words. */
export const fmtDay = (d?: string | null) => (d ? fmtDate(`${d}T12:00:00Z`) : '—')
export const when = (d?: string | null) => fmtDateTime(d)

/** Every key of this feature starts with the person, so what one signed-in person loaded is never shown to the next one. */
export function useKey() {
  const uid = useAuth((s) => s.profile?.user.id)
  return useCallback((...rest: unknown[]) => ['olddata', uid ?? 'none', ...rest], [uid])
}

/** What the screens need to know: the kinds, the accepted files, the limits. The server decides all of it. */
export function useOldMeta() {
  const key = useKey()
  return useQuery({ queryKey: key('meta'), queryFn: () => get<Meta>('/old-data/meta'), staleTime: 5 * 60_000 })
}

/**
 * Everything of this feature is read again (its lists, counts and registers), except an upload that is open (a panel keeps what it was just
 * told) and what the server found inside a spreadsheet that is open in the import window: that is a look at the whole file, it does not
 * change while the window is open, and reading it again after a conflict (the upload was returned meanwhile) would turn a window that is
 * working into one that says the spreadsheet cannot be read.
 */
export const refreshOld = (qc: QueryClient, except?: string) => qc.invalidateQueries({ queryKey: ['olddata'], predicate: (q) => q.queryKey[2] !== except && q.queryKey[2] !== 'sheets' })

/** Whether the server's refusal says the thing is not how it was a moment ago (another person changed or took away the upload): the screens read it again. */
export const isStale = (e: unknown) => e instanceof ApiError && (e.status === 409 || e.status === 404)

// ---------- Money, exactly ----------

/**
 * Integer paise as rupees with Indian grouping and two decimals ("₹1,50,000.50"). The digits come from integer arithmetic, never from a
 * fraction: nothing is rounded and nothing is added up here.
 */
export function rupeesText(paise?: number | null): string {
  if (paise === null || paise === undefined || !Number.isFinite(paise)) return '—'
  const n = Math.abs(Math.trunc(paise))
  const rest = n % 100
  const whole = (n - rest) / 100
  return `${paise < 0 ? '−' : ''}₹${whole.toLocaleString('en-IN')}.${String(rest).padStart(2, '0')}`
}

export type Rupees = { ok: true; text: string | null } | { ok: false; error: string }
const INDIAN = /^\d{1,2}(,\d{2})*,\d{3}$/
const WESTERN = /^\d{1,3}(,\d{3})+$/

/**
 * What a person typed as an amount in rupees, read as text (never as a floating point number): plain digits, Indian or western grouping,
 * a point and at most two decimals. "12,50", "1e3", "1.005" and a minus sign are refused with the reason, and nothing is guessed. Returns
 * the amount as exact text ("1500.50") to send, or null when nothing was typed. The server reads it again and has the last word.
 */
export function parseRupees(raw: string): Rupees {
  let s = raw.replace(/[\u00a0\u2007\u202f]/g, ' ').trim()
  if (!s) return { ok: true, text: null }
  s = s.replace(/^(?:₹|rs\.?|inr)\s*/i, '').trim()
  if (/^[-(−+]/.test(s)) return { ok: false, error: 'Enter the amount without a sign. It is an amount of rupees, zero or more.' }
  if (/^\d+,\d{1,2}$/.test(s)) return { ok: false, error: `"${raw.trim().slice(0, 40)}" uses a comma as the decimal point. Write it with a point, for example 12.50` }
  const parts = s.split('.')
  if (parts.length > 2) return { ok: false, error: `"${raw.trim().slice(0, 40)}" is not an amount` }
  const [whole, frac = ''] = parts
  if (!/^\d+$/.test(whole) && !INDIAN.test(whole) && !WESTERN.test(whole)) return { ok: false, error: `"${raw.trim().slice(0, 40)}" is not a plain amount (digits, with a point and at most two decimals)` }
  if (parts.length === 2 && !/^\d{1,2}$/.test(frac)) {
    return { ok: false, error: /^\d+$/.test(frac) ? `"${raw.trim().slice(0, 40)}" has more than two decimals` : `"${raw.trim().slice(0, 40)}" is not a plain amount (digits, with a point and at most two decimals)` }
  }
  return { ok: true, text: `${BigInt(whole.replace(/,/g, ''))}.${frac.padEnd(2, '0')}` }
}

/** The import engine words an empty cell that is needed as a programmer's sentence; it is said here the way a person reads a sheet. */
export const plainProblem = (m: string) => m.replace(/Invalid input: expected (?:string|number|boolean), received (?:undefined|null)/g, 'this cell is empty, and a value is needed')

// ---------- Buttons that act once ----------

/**
 * Sends a mutation once however fast the button is pressed: a press that comes before the first request is answered is dropped. The
 * button's own busy state shows only after a repaint, and two requests would make two of a thing.
 */
export function useSingle<V>(mutateAsync: (v: V) => Promise<unknown>) {
  const sent = useRef(false)
  return useCallback(
    (v: V) => {
      if (sent.current) return
      sent.current = true
      // The failure is shown by the mutation's own onError; here it only has to end the wait.
      mutateAsync(v)
        .catch(() => undefined)
        .finally(() => {
          sent.current = false
        })
    },
    [mutateAsync],
  )
}

/** A link the browser may be sent to: the app's own address or an https / http one. Anything else (javascript:, data:) is refused. */
export const safeUrl = (u?: string | null) => (u && /^(https?:\/\/|\/(?!\/))/i.test(u.trim()) ? u.trim() : undefined)

export type Blocked = { url: string; title: string; seconds: number }

/**
 * Opens a file of an upload in a new tab through the audited opener. The short-lived link is asked for only when the button is pressed (the
 * server records the look before it answers) and is never stored. The tab is opened on the press itself, so a pop-up blocker lets it
 * through, and is sent to the link when the server answers. When the browser still refuses a new tab, `blocked` holds the link to offer
 * on the page for its few minutes, and it is dropped when they are over.
 */
export function useOpenFile() {
  const [busy, setBusy] = useState<string | null>(null)
  const [blocked, setBlocked] = useState<Blocked | null>(null)
  const running = useRef(false)
  useEffect(() => {
    if (!blocked) return
    const timer = setTimeout(() => setBlocked(null), Math.max(1, blocked.seconds) * 1000)
    return () => clearTimeout(timer)
  }, [blocked])
  const open = async (uploadId: string, fileId: string) => {
    if (running.current) return
    running.current = true
    setBlocked(null)
    const tab = window.open('', '_blank')
    if (tab) {
      tab.opener = null
      tab.document.title = 'Opening…'
    }
    setBusy(fileId)
    try {
      const r = await get<OpenedFile>(`/old-data/${uploadId}/files/${fileId}/open`)
      const url = safeUrl(r.url)
      if (!url) throw new Error('The server gave a link that cannot be opened.')
      if (tab) tab.location.href = url
      else setBlocked({ url, title: r.name, seconds: r.expiresInSeconds })
    } catch (e) {
      tab?.close()
      errMsg(e)
    } finally {
      running.current = false
      setBusy(null)
    }
  }
  return { open, busy, blocked, clearBlocked: () => setBlocked(null) }
}

// ---------- Files ----------

export const extOf = (name: string) => {
  const i = name.lastIndexOf('.')
  return i > 0 && i < name.length - 1 ? name.slice(i + 1).toLowerCase() : ''
}

/** Which group of the accepted list an extension is in ("PDF", "Excel", "Picture"…), or null. */
export const groupOf = (meta: Meta | undefined, ext: string | null | undefined) => (ext ? meta?.formats.groups.find((g) => g.extensions.includes(ext.toLowerCase()))?.label ?? null : null)

/** A name as the server keeps it: no folder part, no control characters. The server cleans it again; this is the name to show. */
// eslint-disable-next-line no-control-regex -- removing control characters is the point
export const cleanName = (raw: string) => (raw.split(/[\\/]/).pop() || '').replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '').trim() || 'file'

const byteAt = (b: Uint8Array, at: number, ...want: number[]) => want.every((w, i) => b[at + i] === w)
const asText = (b: Uint8Array, at: number, len: number) => String.fromCharCode(...b.subarray(at, at + len))

/** What the first bytes of a file say it is: the same look the server takes (it is the one that decides). */
function sniff(b: Uint8Array): string {
  if (byteAt(b, 0, 0x25, 0x50, 0x44, 0x46, 0x2d)) return 'pdf'
  if (byteAt(b, 0, 0xff, 0xd8, 0xff)) return 'jpeg'
  if (byteAt(b, 0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'png'
  if (asText(b, 0, 6) === 'GIF87a' || asText(b, 0, 6) === 'GIF89a') return 'gif'
  if (asText(b, 0, 4) === 'RIFF' && asText(b, 8, 4) === 'WEBP') return 'webp'
  if (asText(b, 0, 2) === 'BM' && b.length > 18) return 'bmp'
  if (byteAt(b, 0, 0x49, 0x49, 0x2a, 0x00) || byteAt(b, 0, 0x4d, 0x4d, 0x00, 0x2a)) return 'tiff'
  if (asText(b, 4, 4) === 'ftyp') return 'heic'
  if (byteAt(b, 0, 0x50, 0x4b, 0x03, 0x04) || byteAt(b, 0, 0x50, 0x4b, 0x05, 0x06)) return 'zip'
  if (byteAt(b, 0, 0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1)) return 'ole'
  if (asText(b, 0, 2) === 'MZ' || byteAt(b, 0, 0x7f, 0x45, 0x4c, 0x46) || byteAt(b, 0, 0xcf, 0xfa, 0xed, 0xfe) || byteAt(b, 0, 0xca, 0xfe, 0xba, 0xbe)) return 'program'
  if (asText(b, 0, 2) === '#!') return 'script'
  if (asText(b, 0, 6) === 'Rar!\x1a\x07') return 'rar'
  if (byteAt(b, 0, 0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c)) return '7z'
  if (byteAt(b, 0, 0x1f, 0x8b)) return 'gzip'
  return looksLikeText(b)
}

function looksLikeText(b: Uint8Array): string {
  const utf16 = (b[0] === 0xff && b[1] === 0xfe) || (b[0] === 0xfe && b[1] === 0xff)
  let odd = 0
  for (const v of b) {
    if (v === 0) {
      if (!utf16) return 'binary'
      continue
    }
    if ((v < 9 || (v > 13 && v < 32)) && v !== 0x1b) odd += 1
  }
  if (b.length && odd / b.length > 0.01) return 'binary'
  const head = utf16 ? '' : new TextDecoder().decode(b.subarray(0, 1024)).replace(/^\uFEFF/, '').trimStart()
  return head.startsWith('<') || head.startsWith('#!') ? 'markup' : 'text'
}

const WHAT: Record<string, string> = {
  pdf: 'a PDF', jpeg: 'a JPEG picture', png: 'a PNG picture', gif: 'a GIF picture', webp: 'a WebP picture', bmp: 'a BMP picture', tiff: 'a TIFF picture', heic: 'a HEIC picture',
  zip: 'a zip archive', ole: 'an old Microsoft Office file', text: 'plain text', program: 'a program', script: 'a script', markup: 'a web page or markup', rar: 'a rar archive',
  '7z': 'a 7z archive', gzip: 'a compressed archive', binary: 'a file of a kind that is not accepted',
}
/** What the first bytes of a file of this extension must be (the extension's family). Zip-based files are checked deeper by the server. */
const FAMILY: Record<string, string> = {
  pdf: 'pdf', jpg: 'jpeg', jpeg: 'jpeg', png: 'png', gif: 'gif', webp: 'webp', bmp: 'bmp', tif: 'tiff', tiff: 'tiff', heic: 'heic', heif: 'heic',
  xlsx: 'zip', xlsm: 'zip', docx: 'zip', ods: 'zip', xls: 'ole', doc: 'ole', csv: 'text', txt: 'text',
}

const megabytes = (n: number) => Number((n / 1024 / 1024).toFixed(1))

/**
 * Looks at a chosen file before it is sent and says, in the server's own words, why it would be refused (null: it looks fine). The name,
 * the size and the first bytes are looked at; the server looks again at the whole file and has the last word. Nothing is uploaded here.
 */
export async function checkFile(file: File, meta: Meta): Promise<string | null> {
  const name = cleanName(file.name)
  const ext = extOf(name)
  if (!file.size) return `The file "${name}" is empty`
  if (file.size > meta.limits.fileBytes) return `"${name}" is larger than ${megabytes(meta.limits.fileBytes)} MB. Send a smaller file, or split it.`
  const word = (w: string) => new RegExp(`\\b${w.replace(/[^a-z0-9]/g, '')}\\b`, 'i').test(meta.formats.refused)
  if (!ext || !meta.formats.extensions.includes(ext)) {
    // The list of what is accepted (and what never is) is written above the files, so it is not repeated on every file.
    return `"${name}" is not a kind of file Old Data accepts${ext ? ` (.${ext})` : ' (it has no extension)'}.${ext && word(ext) ? ' It is on the list of kinds that are never accepted, above.' : ' The accepted kinds are listed above.'}`
  }
  const inner = name.split('.').slice(1, -1).map((p) => p.toLowerCase())
  if (inner.some((p) => p && word(p))) return `"${name}" has a program, script, web page or archive extension in its name. Rename the file (for example ${name.split('.')[0]}.${ext}) and send it again.`
  const real = sniff(new Uint8Array(await file.slice(0, 65_536).arrayBuffer()))
  const want = FAMILY[ext]
  if (want && real !== want) return `"${name}" says it is a .${ext} file, but its content is ${WHAT[real] || 'a different kind of file'}. Send the real file.`
  return null
}
