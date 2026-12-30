import { ApiError } from '@/lib/api'
import { API_URL } from '@/lib/utils'

/**
 * The customer pages' own calls: their token (from a sign-in code) for one company's pages, kept in
 * this browser under that company. Never the staff or partner session, and never sent with cookies.
 */
const BASE = `${API_URL}/api/v1/my`
const KEY = (slug: string) => `mangoflo.my.${slug}`
export const tokenOf = (slug: string) => localStorage.getItem(KEY(slug))
export const setToken = (slug: string, t: string | null) => (t ? localStorage.setItem(KEY(slug), t) : localStorage.removeItem(KEY(slug)))
const signedOut = new Set<() => void>()
/** Called when the server ends the session (401): the pages go back to signing in. */
export const onSignedOut = (fn: () => void) => { signedOut.add(fn); return () => { signedOut.delete(fn) } }

type Opts = { method?: string; body?: unknown; form?: FormData; raw?: boolean }

export async function my<T>(slug: string, path: string, opts: Opts = {}): Promise<T> {
  const token = tokenOf(slug)
  const headers: Record<string, string> = {}
  if (token) headers.Authorization = `Bearer ${token}`
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json'
  let res: Response
  try {
    res = await fetch(`${BASE}/${encodeURIComponent(slug)}${path}`, {
      method: opts.method || (opts.body !== undefined || opts.form ? 'POST' : 'GET'),
      headers, credentials: 'omit',
      body: opts.form ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined),
    })
  } catch {
    throw new ApiError(0, 'NETWORK', 'Cannot reach the server. Check your connection and try again.')
  }
  if (res.status === 401 && token) {
    setToken(slug, null)
    signedOut.forEach((fn) => fn())
  }
  if (opts.raw) {
    if (!res.ok) throw new ApiError(res.status, 'ERROR', 'Could not open it')
    return res as unknown as T
  }
  const body = await res.json().catch(() => ({}))
  if (!res.ok) {
    const e = body.error || {}
    throw new ApiError(res.status, e.code || 'ERROR', e.message || `Request failed (${res.status})`, e.details)
  }
  return body.data as T
}
