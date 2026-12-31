import { useMemo, useRef, type KeyboardEvent, type TextareaHTMLAttributes } from 'react'
import { toast } from 'sonner'
import { ApiError, get, qs } from '@/lib/api'
import { Textarea } from '@/components/ui/form'
import type { ProductX } from './lib'

/**
 * Barcodes (backend utils/barcode.js) and the scanning that uses them. Keyboard-wedge scanners type the
 * code and press Enter. A product picker adds the product of a scanned barcode; a serial-number box
 * refuses one, so a product's barcode never counts as a unit's serial number.
 */

const GTIN: Record<number, string> = { 8: 'EAN-8', 12: 'UPC-A', 13: 'EAN-13' }

/** The check digit the digits before it call for (weights 3 and 1 from the right). */
export function checkDigit(body: string) {
  let sum = 0
  for (let i = 0; i < body.length; i += 1) sum += Number(body[body.length - 1 - i]) * (i % 2 === 0 ? 3 : 1)
  return (10 - (sum % 10)) % 10
}

/**
 * A barcode in the one form the server keeps it in (backend normalBarcode): a number that is a GTIN with
 * a right check digit loses the spaces and hyphens it was typed with, a GTIN-14 or EAN-13 that starts
 * with 0 is the EAN-13 or UPC-A after it, and a UPC-E the UPC-A it stands for. Anything else (a numbered
 * label such as "2024-0001" too) is only trimmed.
 */
export function normalBarcode(raw: string) {
  const s = raw.trim()
  const digits = s.replace(/[\s-]/g, '')
  if (!/^\d+$/.test(digits)) return s
  return gtinForm(digits) || s
}

/** Digits that are a GTIN with a right check digit, in the form normalBarcode keeps; '' when they are not one. */
function gtinForm(digits: string) {
  let d = digits
  if (d.length === 14 && d[0] === '0') d = d.slice(1)
  if (d.length === 13 && d[0] === '0') d = d.slice(1)
  if (!GTIN[d.length]) return ''
  const last = Number(d.at(-1))
  if (checkDigit(d.slice(0, -1)) === last) return d
  if (d.length === 8 && (d[0] === '0' || d[0] === '1') && checkDigit(upcABody(d)) === last) return `${upcABody(d)}${last}`
  return ''
}

/** The 11 digits before the check digit of the UPC-A a UPC-E stands for. */
function upcABody(e: string) {
  const [ns, a, b, c, d, f, g] = e
  if (g <= '2') return `${ns}${a}${b}${g}0000${c}${d}${f}`
  if (g === '3') return `${ns}${a}${b}${c}00000${d}${f}`
  if (g === '4') return `${ns}${a}${b}${c}${d}00000${f}`
  return `${ns}${a}${b}${c}${d}${f}0000${g}`
}

/** The UPC-E forms (8 digits) a UPC-A can be written as (backend upcEForms): the inverse of upcABody, one or more ways. */
function upcEForms(a: string) {
  const ns = a[0]
  const m = a.slice(1, 6)
  const p = a.slice(6, 11)
  const check = a[11]
  const out: string[] = []
  if ('012'.includes(m[2]) && m.slice(3) === '00' && p.slice(0, 2) === '00') out.push(`${ns}${m[0]}${m[1]}${p.slice(2)}${m[2]}${check}`)
  if (m.slice(3) === '00' && p.slice(0, 3) === '000') out.push(`${ns}${m.slice(0, 3)}${p.slice(3)}3${check}`)
  if (m[4] === '0' && p.slice(0, 4) === '0000') out.push(`${ns}${m.slice(0, 4)}${p[4]}4${check}`)
  if (p.slice(0, 4) === '0000' && p[4] >= '5') out.push(`${ns}${m}${p[4]}${check}`)
  return out
}

/**
 * The other way a number reads, in its kept form (backend otherReadings): a code that is right as an EAN-8
 * and as a UPC-E is kept as the EAN-8, yet a scanner may send the UPC-A it stands for, and the other way round.
 */
export function otherReadings(raw: string) {
  const s = normalBarcode(raw)
  if (!/^\d+$/.test(s) || (s[0] !== '0' && s[0] !== '1')) return []
  if (s.length === 8) {
    const last = Number(s[7])
    return checkDigit(s.slice(0, 7)) === last && checkDigit(upcABody(s)) === last ? [`${upcABody(s)}${last}`] : []
  }
  if (s.length === 12 && checkDigit(s.slice(0, 11)) === Number(s[11])) return upcEForms(s).filter((e) => checkDigit(e.slice(0, 7)) === Number(e[7]))
  return []
}

/** Why a barcode would be refused (the server's rule), or '' when it is fine or empty. */
export function barcodeProblem(raw: string) {
  const s = normalBarcode(raw)
  if (!s) return ''
  if (/^\d+(\.\d+)?E\+\d+$/i.test(s)) return `A spreadsheet turned this barcode into a number (${s}): format the column as Text and type the barcode again`
  if (/^\d+$/.test(s) && GTIN[s.length]) {
    const last = Number(s.at(-1))
    const want = checkDigit(s.slice(0, -1))
    if (last === want) return ''
    if (s.length === 8 && (s[0] === '0' || s[0] === '1')) {
      const upcE = checkDigit(upcABody(s))
      if (last === upcE) return ''
      return `Not a valid EAN-8 or UPC-E barcode: its last digit (the check digit) should be ${want === upcE ? want : `${want} for an EAN-8 or ${upcE} for a UPC-E`}. Check the number.`
    }
    return `Not a valid ${GTIN[s.length]} barcode: its last digit (the check digit) should be ${want}. Check the number.`
  }
  if (/^0\d{13}$/.test(s)) return `Not a valid GTIN-14 barcode: its last digit (the check digit) should be ${checkDigit(s.slice(0, -1))}. Check the number.`
  if (s.length < 4 || s.length > 48) return 'A barcode has 4 to 48 characters'
  if (!/^[\x20-\x7E]+$/.test(s)) return 'A barcode has only letters, digits, spaces and keyboard symbols'
  return ''
}

/** An EAN-8 / UPC-E / UPC-A / EAN-13 with a right check digit: certainly a barcode, never a typed name. */
export const isGtin = (raw: string) => {
  const s = normalBarcode(raw)
  return /^\d+$/.test(s) && !!GTIN[s.length] && !barcodeProblem(s)
}

/** Could be a product's barcode, so it is worth looking up (in its kept form, 4 to 48 printable characters, as the server takes). */
export const maybeBarcode = (s: string) => {
  const n = normalBarcode(s)
  return /^[\x20-\x7E]{4,48}$/.test(n) && !barcodeProblem(n)
}

/**
 * Two codes are the same barcode: in the form barcodes are kept, exactly or in another case (a camera reads
 * letters as capitals), or the two readings of one number (an EAN-8 that is also a UPC-E, and its UPC-A).
 */
export const sameCode = (a: string | undefined, b: string) => {
  if (!a) return false
  const x = normalBarcode(a).toUpperCase()
  const y = normalBarcode(b).toUpperCase()
  return x === y || otherReadings(x).includes(y)
}

/** What a serial-number box says when a product's barcode is scanned into it. */
export const barcodeNotSerial = (name: string) => `That is the barcode of ${name}; scan the unit's serial number`

export type BarcodeHit = { id: string; name: string; barcode?: string; active?: boolean }
export type BarcodeLookup = (code: string) => Promise<BarcodeHit | null>

/** The company's product with this barcode (products.view), or null: none has it, or it may not be looked up here. */
export async function productByBarcode(code: string): Promise<ProductX | null> {
  try {
    return await get<ProductX>(`/products/barcode${qs({ code })}`)
  } catch (e) {
    if (e instanceof ApiError && (e.status === 404 || e.status === 403)) return null
    throw e
  }
}

/** A lookup through a product search that returns barcodes (the portal's catalogue, the staff product list). */
export const lookupIn =
  (search: (q: string) => Promise<BarcodeHit[]>): BarcodeLookup =>
  async (code) =>
    (await search(code)).find((p) => sameCode(p.barcode, code)) || null

/** The partner portal: the catalogue search finds an exact barcode first (distributors and dealers). */
export const portalBarcode: BarcodeLookup = lookupIn(async (q) => (await get<{ items: BarcodeHit[] }>(`/portal/trade/catalog${qs({ q, limit: 5 })}`)).items)

/** Serials as the servers match them: capitals, no spaces. */
const norm = (s: string) => s.trim().toUpperCase().replace(/\s+/g, '')

/** Serial numbers already known on the line (a dispatch's list, what a warehouse should hold), or a test for one. */
export type KnownSerials = readonly string[] | ((serial: string) => boolean)

/**
 * Guards a serial-number box. On Enter the line just typed is checked: a serial already known on the
 * line is kept at once (no lookup, so normal scanning stays fast); any other code is looked up once,
 * and a product's barcode is taken back out of the box with a message. `check` does the same for a
 * code read another way (the camera) and says whether it was a barcode.
 */
export function useSerialGuard({ value, onChange, known, lookup = productByBarcode }: { value: string; onChange: (v: string) => void; known?: KnownSerials; lookup?: BarcodeLookup }) {
  const latest = useRef({ value, onChange, lookup })
  latest.current = { value, onChange, lookup }
  const asked = useRef(new Map<string, Promise<BarcodeHit | null>>())
  const knownSet = useMemo(() => (Array.isArray(known) ? new Set(known.map(norm)) : null), [known])
  const isKnown = (s: string) => (typeof known === 'function' ? known(s) : !!knownSet?.has(s))

  const check = async (raw: string) => {
    const code = raw.trim()
    const n = norm(code)
    if (!n || isKnown(n) || !maybeBarcode(code)) return false
    let p = asked.current.get(n)
    if (!p) {
      // A failed lookup never blocks scanning: the code stays as a serial number.
      p = latest.current.lookup(code).catch(() => null)
      asked.current.set(n, p)
    }
    const hit = await p
    if (!hit) return false
    // Let the Enter's own new line land first, then take the code's line out.
    await new Promise((r) => setTimeout(r, 0))
    const { value: now, onChange: set } = latest.current
    const lines = now.split('\n')
    const at = lines.findLastIndex((l) => norm(l) === n)
    if (at >= 0) {
      lines.splice(at, 1)
      set(lines.join('\n'))
    }
    toast.warning(barcodeNotSerial(hit.name))
    return true
  }
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== 'Enter') return
    const el = e.currentTarget
    const end = el.selectionStart ?? el.value.length
    const start = el.value.lastIndexOf('\n', end - 1) + 1
    void check(el.value.slice(start, end))
  }
  return { check, onKeyDown }
}

/** A serial-number textarea with the barcode guard above (value in, onValue out). */
export function SerialTextarea({ value, onValue, known, lookup, onKeyDown, ...p }: Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'value' | 'onChange'> & { value: string; onValue: (v: string) => void; known?: KnownSerials; lookup?: BarcodeLookup }) {
  const guard = useSerialGuard({ value, onChange: onValue, known, lookup })
  return (
    <Textarea
      {...p}
      value={value}
      onChange={(e) => onValue(e.target.value)}
      onKeyDown={(e) => {
        guard.onKeyDown(e)
        onKeyDown?.(e)
      }}
    />
  )
}
