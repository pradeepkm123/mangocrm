import { api } from '@/lib/api'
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
