import { useAuth } from '@/store/auth'
import { useBranch } from '@/store/branch'
import { API_URL } from '@/lib/utils'

const BASE = API_URL + '/api/v1'

export class ApiError extends Error {
  status: number
  code: string
  details?: { fieldErrors?: Record<string, string[] | string>; duplicates?: unknown[] } & Record<string, unknown>
  constructor(status: number, code: string, message: string, details?: ApiError['details']) {
    super(message)
    this.status = status
    this.code = code
    this.details = details
  }
  /** First error message per field, for react-hook-form. */
  fieldErrors(): Record<string, string> {
    const fe = this.details?.fieldErrors || {}
    return Object.fromEntries(Object.entries(fe).map(([k, v]) => [k, Array.isArray(v) ? v[0] : String(v)]))
  }
}

let refreshing: Promise<string | null> | null = null

/** Single-flight refresh: concurrent 401s share one refresh request. */
export function refreshSession(): Promise<string | null> {
  refreshing ??= fetch(`${BASE}/auth/refresh`, { method: 'POST', credentials: 'include', headers: { 'X-Requested-With': 'crm' } })
    .then(async (r) => {
      if (!r.ok) return null
      const body = await r.json()
      useAuth.getState().setToken(body.data.accessToken)
      return body.data.accessToken as string
    })
    .catch(() => null)
    .finally(() => setTimeout(() => (refreshing = null), 0))
  return refreshing
}

type Opts = { method?: string; body?: unknown; form?: FormData; raw?: boolean; signal?: AbortSignal }

export async function api<T = unknown>(path: string, opts: Opts = {}, retry = true): Promise<T> {
  const token = useAuth.getState().token
  const headers: Record<string, string> = { 'X-Requested-With': 'crm' }
  if (token) headers.Authorization = `Bearer ${token}`
  const branch = useBranch.getState().branchId
  if (branch) headers['X-Branch'] = branch
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json'
  let res: Response
  try {
    res = await fetch(BASE + path, {
      method: opts.method || (opts.body !== undefined || opts.form ? 'POST' : 'GET'),
      headers,
      credentials: 'include',
      body: opts.form ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined),
      signal: opts.signal,
    })
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e
    throw new ApiError(0, 'NETWORK', 'Cannot reach the server. Check your connection and try again.')
  }
  if (res.status === 401 && retry && !path.startsWith('/auth/login')) {
    const t = await refreshSession()
    if (t) return api<T>(path, opts, false)
    useAuth.getState().clear()
  }
  if (opts.raw) {
    if (!res.ok) throw new ApiError(res.status, 'ERROR', 'Download failed')
    return res as unknown as T
  }
  const method = opts.method || (opts.body !== undefined || opts.form ? 'POST' : 'GET')
  if (res.status === 204) {
    if (method !== 'GET') emitSaved({ method, path, body: opts.body, data: undefined })
    return undefined as T
  }
  const body = await res.json().catch(() => ({}))
  if (!res.ok) {
    const e = body.error || {}
    throw new ApiError(res.status, e.code || 'ERROR', e.message || `Request failed (${res.status})`, e.details)
  }
  if (method !== 'GET') emitSaved({ method, path, body: opts.body, data: body?.data })
  return body as T
}

/** A write the server accepted (2xx): what MangoFlo Guide listens to, so a step counts only once it is really saved. */
export type Saved = { method: string; path: string; body: unknown; data: unknown }
export const SAVED_EVENT = 'mangoflo:saved'
function emitSaved(detail: Saved) {
  window.dispatchEvent(new CustomEvent<Saved>(SAVED_EVENT, { detail }))
}
/** Subscribe to accepted writes; returns the unsubscribe function. */
export function onSaved(fn: (s: Saved) => void) {
  const h = (e: Event) => fn((e as CustomEvent<Saved>).detail)
  window.addEventListener(SAVED_EVENT, h)
  return () => window.removeEventListener(SAVED_EVENT, h)
}

/**
 * A POST whose answer is streamed (Server-Sent Events): the open Response, or the server's error as
 * an ApiError (a refused request answers JSON, as usual).
 */
export async function stream(path: string, body: unknown, signal?: AbortSignal, retry = true): Promise<Response> {
  const token = useAuth.getState().token
  const headers: Record<string, string> = { 'X-Requested-With': 'crm', 'Content-Type': 'application/json', Accept: 'text/event-stream' }
  if (token) headers.Authorization = `Bearer ${token}`
  const branch = useBranch.getState().branchId
  if (branch) headers['X-Branch'] = branch
  let res: Response
  try {
    res = await fetch(BASE + path, { method: 'POST', headers, credentials: 'include', body: JSON.stringify(body), signal })
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e
    throw new ApiError(0, 'NETWORK', 'Cannot reach the server. Check your connection and try again.')
  }
  if (res.status === 401 && retry) {
    const t = await refreshSession()
    if (t) return stream(path, body, signal, false)
    useAuth.getState().clear()
  }
  if (!res.ok) {
    const b = await res.json().catch(() => ({}))
    const e = b.error || {}
    throw new ApiError(res.status, e.code || 'ERROR', e.message || `Request failed (${res.status})`, e.details)
  }
  return res
}

/** The events of a streamed answer, one at a time: { event, data }. */
export async function* events(res: Response): AsyncGenerator<{ event: string; data: unknown }> {
  const reader = res.body?.getReader()
  if (!reader) return
  const dec = new TextDecoder()
  let buf = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (value) buf += dec.decode(value, { stream: true })
    let cut: number
    while ((cut = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, cut)
      buf = buf.slice(cut + 2)
      const event = /^event: (.+)$/m.exec(block)?.[1]
      const data = /^data: (.+)$/m.exec(block)?.[1]
      if (event) yield { event, data: data ? JSON.parse(data) : null }
    }
    if (done) return
  }
}

/** Unwraps `{ data }`. */
export const get = async <T,>(path: string, signal?: AbortSignal) => (await api<{ data: T }>(path, { signal })).data
export const post = async <T,>(path: string, body?: unknown) => (await api<{ data: T }>(path, { method: 'POST', body: body ?? {} })).data
export const patch = async <T,>(path: string, body: unknown) => (await api<{ data: T }>(path, { method: 'PATCH', body })).data
export const put = async <T,>(path: string, body: unknown) => (await api<{ data: T }>(path, { method: 'PUT', body })).data
export const del = (path: string) => api<void>(path, { method: 'DELETE' })

export const qs = (o: Record<string, unknown>) => {
  const p = new URLSearchParams()
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v))
  const s = p.toString()
  return s ? `?${s}` : ''
}

export async function download(path: string, filename: string) {
  const res = await api<Response>(path, { raw: true })
  const blob = await res.blob()
  const { downloadBlob } = await import('./utils')
  downloadBlob(blob, filename)
}
