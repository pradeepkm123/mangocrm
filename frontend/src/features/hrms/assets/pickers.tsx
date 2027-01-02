import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { FileText, Image as ImageIcon, Loader2, Paperclip, RotateCw, Search, X } from 'lucide-react'
import { api, del, qs } from '@/lib/api'
import { fmtBytes, shrinkImage, uploadFileTracked } from '@/lib/files'
import type { FileRef } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/form'
import { useDebounced } from '../util'
import type { Asset, AssetList, Listed, PickedPerson, Status } from './types'

type Found<T> = { items: T[]; total: number }

/**
 * Choose one record by searching the server (typing asks it, so a company with hundreds of people or assets is searched, not scrolled).
 * The chosen one shows as a chip with a button to change it; the result list is shown only while the box is in use.
 */
function SearchPicker<T extends { id: string }>({ label, value, onChange, keys, search, placeholder, noun, nouns, chip, row, invalid, describedBy, autoFocus }: {
  label: string
  value: T | null
  onChange: (v: T | null) => void
  keys: unknown[]
  search: (q: string) => Promise<Found<T>>
  placeholder: string
  noun: string
  nouns: string
  chip: (v: T) => { title: string; sub: string }
  row: (v: T) => { title: string; sub: string; badge?: ReactNode }
  invalid?: boolean
  describedBy?: string
  autoFocus?: boolean
}) {
  const [text, setText] = useState('')
  const [inside, setInside] = useState(false)
  const q = useDebounced(text.trim())
  const showList = inside || Boolean(text.trim())
  // The list is asked for when the box is used, not when the page opens (a filter left alone asks for nothing).
  const list = useQuery({ queryKey: ['hrms', 'assets', 'pick', ...keys, q], queryFn: () => search(q), placeholderData: keepPreviousData, enabled: !value && showList })
  // Where the keyboard goes when the choice changes under it: to the chip's button after choosing, to the box after "change".
  const input = useRef<HTMLInputElement>(null)
  const change = useRef<HTMLButtonElement>(null)
  const goTo = useRef<'chip' | 'box' | null>(null)
  useEffect(() => {
    if (goTo.current === 'chip' && value) change.current?.focus()
    if (goTo.current === 'box' && !value) input.current?.focus()
    goTo.current = null
  }, [value])
  if (value) {
    const c = chip(value)
    return (
      <div className="flex items-center gap-3 rounded-xl border border-line bg-s2 px-3 py-2">
        <div className="min-w-0 flex-1">
          <b className="block truncate text-[13.5px]">{c.title}</b>
          <span className="block truncate text-xs text-dim">{c.sub}</span>
        </div>
        <button ref={change} type="button" onClick={() => { goTo.current = 'box'; onChange(null) }} className="grid h-10 w-10 shrink-0 place-items-center rounded-lg text-faint hover:bg-hover hover:text-fg" aria-label={`Change the ${noun} (now ${c.title})`}>
          <X className="h-4 w-4" />
        </button>
      </div>
    )
  }
  const found = list.data?.items || []
  const total = list.data?.total || 0
  return (
    <div className="space-y-1.5" onFocus={() => setInside(true)} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setInside(false) }}>
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" />
        <Input ref={input} value={text} onChange={(e) => setText(e.target.value)} placeholder={placeholder} aria-label={label} aria-invalid={invalid || undefined} aria-describedby={describedBy} className="pl-9" autoFocus={autoFocus} autoComplete="off" />
      </div>
      <p className="sr-only" role="status" aria-live="polite">{!showList ? '' : list.isFetching ? 'Searching' : `${total} ${total === 1 ? noun : nouns} found`}</p>
      {!showList ? null : list.error ? (
        <p role="alert" className="text-xs font-semibold text-bad">{(list.error as Error).message}</p>
      ) : !list.data ? (
        <p className="text-xs text-faint">Loading…</p>
      ) : !found.length ? (
        <p className="text-xs text-faint">{q ? `No ${noun} matches that search.` : `There is no ${noun} to choose from.`}</p>
      ) : (
        <>
          <ul className="max-h-48 divide-y divide-line overflow-y-auto rounded-xl border border-line" aria-label={`${label}: matching ${nouns}`}>
            {found.map((p) => {
              const r = row(p)
              return (
                <li key={p.id}>
                  <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => { goTo.current = 'chip'; onChange(p) }} className="flex min-h-11 w-full items-center gap-2 px-3 py-1.5 text-left text-[13px] hover:bg-hover">
                    <span className="min-w-0 flex-1">
                      <b className="block truncate font-semibold">{r.title}</b>
                      <small className="block truncate text-xs text-faint">{r.sub}</small>
                    </span>
                    {r.badge}
                  </button>
                </li>
              )
            })}
          </ul>
          {total > found.length && <p className="text-xs text-faint">Showing {found.length} of {total}: type more to narrow it.</p>}
        </>
      )}
    </div>
  )
}

/** Choose one employee (`GET /hrms/employees`, which never lists a partner login). Only active people by default: an asset goes to an active employee. */
export function PersonPicker({ value, onChange, label, onlyActive = true, invalid, describedBy, autoFocus }: {
  value: PickedPerson | null
  onChange: (p: PickedPerson | null) => void
  label: string
  onlyActive?: boolean
  invalid?: boolean
  describedBy?: string
  autoFocus?: boolean
}) {
  return (
    <SearchPicker<PickedPerson>
      label={label}
      value={value}
      onChange={onChange}
      keys={['people', onlyActive]}
      search={async (q) => {
        const r = await api<Listed<{ items: PickedPerson[] }>>(`/hrms/employees${qs({ q, status: onlyActive ? 'active' : '', limit: 8 })}`)
        return { items: r.data.items, total: r.meta.total }
      }}
      placeholder="Search by name, employee code or email"
      noun="person"
      nouns="people"
      chip={(p) => ({ title: p.name, sub: [p.employeeCode, p.title].filter(Boolean).join(' · ') || 'Employee' })}
      row={(p) => ({ title: p.name, sub: [p.employeeCode, p.title].filter(Boolean).join(' · ') || 'Employee' })}
      invalid={invalid}
      describedBy={describedBy}
      autoFocus={autoFocus}
    />
  )
}

/** Choose one asset in a given status (for an assignment: an available one; for a replacement: another available one). `except` leaves one out. */
export function AssetPicker({ value, onChange, label, status = 'available', except, invalid, describedBy, autoFocus }: {
  value: Asset | null
  onChange: (a: Asset | null) => void
  label: string
  status?: Status
  except?: string
  invalid?: boolean
  describedBy?: string
  autoFocus?: boolean
}) {
  return (
    <SearchPicker<Asset>
      label={label}
      value={value}
      onChange={onChange}
      keys={['assets', status, except]}
      search={async (q) => {
        const r = await api<Listed<AssetList>>(`/hrms/assets${qs({ q, status, limit: except ? 9 : 8, sort: 'tag' })}`)
        const items = r.data.items.filter((a) => a.id !== except)
        return { items, total: r.meta.total - (r.data.items.length - items.length) }
      }}
      placeholder="Search by asset number, serial number, brand or model"
      noun="asset"
      nouns="assets"
      chip={(a) => ({ title: `${a.tag}: ${a.name}`, sub: [a.categoryLabel, a.serial, a.conditionLabel].filter(Boolean).join(' · ') })}
      row={(a) => ({ title: `${a.tag}: ${a.name}`, sub: [a.categoryLabel, a.serial && `Serial ${a.serial}`, a.location].filter(Boolean).join(' · ') })}
      invalid={invalid}
      describedBy={describedBy}
      autoFocus={autoFocus}
    />
  )
}

// ---------- One signed scan ----------

const SCAN_MAX = 10 * 1024 * 1024
const SCAN_KINDS = /^(application\/pdf|image\/(jpeg|png|webp))$/

type Waiting = { file: File; progress: number; error?: string; final?: boolean }

/**
 * Choose the signed scan of a handover or return form (a PDF, or a JPEG, PNG or WebP picture, up to 10 MB) and watch it go up. It is
 * uploaded as a confidential `hr.asset` file with the tracked upload and belongs to no record until the form that holds this sends its
 * id. A scan taken off here is deleted from the store (only its uploader may, and only while no record holds it). A scan is never shrunk,
 * which would blur the small print.
 */
export function ScanPicker({ label, purpose, value, onChange, onBusy }: { label: string; purpose: string; value: FileRef | null; onChange: (f: FileRef | null) => void; onBusy?: (busy: boolean) => void }) {
  const input = useRef<HTMLInputElement>(null)
  const uid = useId()
  const [waiting, setWaiting] = useState<Waiting | null>(null)
  const busy = Boolean(waiting && !waiting.error)
  useEffect(() => {
    onBusy?.(busy)
  }, [busy, onBusy])

  const upload = async (item: Waiting) => {
    setWaiting({ ...item, error: undefined, progress: 0 })
    try {
      let blob: Blob = item.file
      let name = item.file.name
      if (blob.size > SCAN_MAX && /^image\//.test(item.file.type)) {
        blob = await shrinkImage(item.file)
        name = blob === item.file ? name : name.replace(/\.\w+$/, '') + '.jpg'
      }
      if (blob.size > SCAN_MAX) throw new Error(`${item.file.name} is larger than 10 MB`)
      const stored = await uploadFileTracked(blob, purpose, name, (p) => setWaiting((w) => (w ? { ...w, progress: p } : w)))
      setWaiting(null)
      onChange(stored)
    } catch (e) {
      setWaiting({ ...item, progress: 0, error: (e as Error).message || 'The upload failed' })
    }
  }

  const choose = (list: FileList | null) => {
    const file = list?.[0]
    if (input.current) input.current.value = ''
    if (!file) return
    if (!SCAN_KINDS.test(file.type)) return setWaiting({ file, progress: 0, final: true, error: `${file.name} is not a PDF or a picture (JPEG, PNG or WebP)` })
    if (file.size > SCAN_MAX && !/^image\//.test(file.type)) return setWaiting({ file, progress: 0, final: true, error: `${file.name} is larger than 10 MB` })
    if (value) del(`/files/${value.id}`).catch(() => undefined)
    onChange(null)
    void upload({ file, progress: 0 })
  }

  const take = () => {
    if (value) del(`/files/${value.id}`).catch(() => undefined)
    onChange(null)
  }

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="secondary" size="sm" className="min-h-9" onClick={() => input.current?.click()} disabled={busy}>
          <Paperclip className="h-4 w-4" aria-hidden /> {value ? 'Choose another file' : 'Choose the signed copy'}
        </Button>
        <input ref={input} type="file" className="sr-only" tabIndex={-1} aria-label={label} accept="application/pdf,image/jpeg,image/png,image/webp" onChange={(e) => choose(e.target.files)} />
        <span className="text-xs text-faint">A PDF or a picture, up to 10 MB.</span>
      </div>
      {value && (
        <ul className="mt-2.5" aria-label={`${label}: the file`}>
          <li className="flex items-center gap-3 rounded-xl border border-line bg-surface p-2">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-s2 text-accent" aria-hidden>{/^image\//.test(value.mime) ? <ImageIcon className="h-5 w-5" /> : <FileText className="h-5 w-5" />}</span>
            <span className="min-w-0 flex-1">
              <b className="block truncate text-[13px]">{value.name}</b>
              <small className="text-xs text-faint">{fmtBytes(value.size)} · uploaded</small>
            </span>
            <button type="button" onClick={take} className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-faint hover:bg-hover hover:text-fg" aria-label={`Remove ${value.name}`}>
              <X className="h-4 w-4" />
            </button>
          </li>
        </ul>
      )}
      {waiting && (
        <div className={`mt-2.5 rounded-xl border p-2.5 ${waiting.error ? 'border-bad/40 bg-bad-d' : 'border-line bg-surface'}`}>
          <div className="flex items-center gap-3">
            <span className="grid h-6 w-6 shrink-0 place-items-center text-accent" aria-hidden>{waiting.error ? null : <Loader2 className="h-4 w-4 animate-spin" />}</span>
            <span className="min-w-0 flex-1">
              <b className="block truncate text-[13px]">{waiting.file.name}</b>
              {waiting.error ? <small role="alert" className="block text-xs font-semibold text-bad">{waiting.error}</small> : <small className="text-xs text-faint" role="status">Uploading… {Math.round(waiting.progress * 100)}%</small>}
            </span>
            {waiting.error && !waiting.final && <Button type="button" size="sm" variant="secondary" className="min-h-9" onClick={() => void upload(waiting)}><RotateCw className="h-3.5 w-3.5" aria-hidden /> Try again</Button>}
            {waiting.error && (
              <button type="button" onClick={() => setWaiting(null)} className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-faint hover:bg-hover hover:text-fg" aria-label={`Dismiss ${waiting.file.name}`}>
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
          {!waiting.error && (
            <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-s2" role="progressbar" aria-labelledby={`${uid}-p`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(waiting.progress * 100)}>
              <span id={`${uid}-p`} className="sr-only">Uploading {waiting.file.name}</span>
              <div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${Math.round(waiting.progress * 100)}%` }} />
            </div>
          )}
        </div>
      )}
    </div>
  )
}
