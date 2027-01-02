import { ApiError, api, refreshSession } from '@/lib/api'
import { API_URL } from '@/lib/utils'
import { useAuth } from '@/store/auth'
import { useBranch } from '@/store/branch'
import type { FileRef } from '@/lib/types'

/**
 * Upload one file (photo, voice note, document) to /files. `purpose` is a dotted module tag such as
 * 'attendance.selfie' or 'service.photo'; modules check it when attaching the file to a record.
 * Returns the stored file with a signed, time-limited `url`.
 */
export async function uploadFile(file: Blob, purpose: string, name?: string): Promise<FileRef> {
  const form = new FormData()
  form.append('purpose', purpose)
  form.append('file', file, name || (file instanceof File ? file.name : 'upload'))
  const res = await api<{ data: FileRef }>('/files', { method: 'POST', form })
  return res.data
}

/**
 * Downscale and re-encode a photo in the browser before upload (phones produce 4–12 MB images).
 * Non-images and small images pass through unchanged.
 */
export async function shrinkImage(file: File, maxDim = 1600, quality = 0.82): Promise<Blob> {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return file
  const bitmap = await createImageBitmap(file).catch(() => null)
  if (!bitmap) return file
  const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height))
  if (scale === 1 && file.size < 900_000) return file
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(bitmap.width * scale)
  canvas.height = Math.round(bitmap.height * scale)
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', quality))
  return blob && blob.size < file.size ? blob : file
}

/** Shrink (if a photo) and upload. */
export async function uploadPhoto(file: File, purpose: string) {
  const blob = await shrinkImage(file)
  const name = blob === file ? file.name : file.name.replace(/\.\w+$/, '') + '.jpg'
  return uploadFile(blob, purpose, name)
}

export const fmtBytes = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`)

/**
 * Upload one file and report how far it got (0 to 1), for forms that show a progress bar. `fetch` cannot report upload
 * progress, so this uses XMLHttpRequest; it signs in and fails exactly like `uploadFile` (an expired session is refreshed
 * once, the server's refusal comes back as an ApiError with its message). `signal` cancels the upload.
 */
export function uploadFileTracked(file: Blob, purpose: string, name: string | undefined, onProgress: (fraction: number) => void, signal?: AbortSignal): Promise<FileRef> {
  const send = (retry: boolean): Promise<FileRef> =>
    new Promise<FileRef>((resolve, reject) => {
      if (signal?.aborted) return reject(new DOMException('Upload cancelled', 'AbortError'))
      const xhr = new XMLHttpRequest()
      xhr.open('POST', `${API_URL}/api/v1/files`)
      xhr.withCredentials = true
      xhr.setRequestHeader('X-Requested-With', 'crm')
      const token = useAuth.getState().token
      if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`)
      const branch = useBranch.getState().branchId
      if (branch) xhr.setRequestHeader('X-Branch', branch)
      xhr.upload.onprogress = (e) => e.lengthComputable && e.total > 0 && onProgress(Math.min(1, e.loaded / e.total))
      xhr.onerror = () => reject(new ApiError(0, 'NETWORK', 'Cannot reach the server. Check your connection and try again.'))
      xhr.onabort = () => reject(new DOMException('Upload cancelled', 'AbortError'))
      xhr.onload = async () => {
        if (xhr.status === 401 && retry) {
          if (await refreshSession()) return send(false).then(resolve, reject)
          useAuth.getState().clear()
        }
        let body: { data?: FileRef; error?: { code?: string; message?: string; details?: ApiError['details'] } } = {}
        try {
          body = JSON.parse(xhr.responseText)
        } catch {
          /* not JSON: the status below says what happened */
        }
        if (xhr.status >= 200 && xhr.status < 300 && body.data) {
          onProgress(1)
          resolve(body.data)
        } else {
          const e = body.error || {}
          reject(new ApiError(xhr.status, e.code || 'ERROR', e.message || `Upload failed (${xhr.status})`, e.details))
        }
      }
      signal?.addEventListener('abort', () => xhr.abort(), { once: true })
      const form = new FormData()
      form.append('purpose', purpose)
      form.append('file', file, name || (file instanceof File ? file.name : 'upload'))
      xhr.send(form)
    })
  return send(true)
}
