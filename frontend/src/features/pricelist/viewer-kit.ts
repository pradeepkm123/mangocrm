import { useEffect, useState } from 'react'
import { isApp, loadNative } from '@/lib/app'
import { downloadBlob } from '@/lib/utils'

/** Zoom steps every price list viewer uses (1 = fit the screen). */
export const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3]
export const stepZoom = (z: number, d: 1 | -1) => ZOOMS[Math.min(ZOOMS.length - 1, Math.max(0, ZOOMS.indexOf(z) + d))]

/** A browser tab shows these itself; other types (Excel, Word, CSV) are downloaded instead. */
const TAB_SHOWS = /^(application\/pdf|image\/|text\/plain)/

/** What the "open it elsewhere" button does here: the phone's app, a new tab, or a download. */
export const outsideLabel = (mime: string) => (isApp() ? 'Open in another app' : TAB_SHOWS.test(mime) ? 'Open in a new tab' : 'Download the file')

/** The file in the phone's own app (Android app), a new browser tab, or the Downloads folder. */
export async function openOutside(blob: Blob, name: string) {
  if (isApp()) return (await loadNative()).openDocument(blob, name)
  if (!TAB_SHOWS.test(blob.type)) return downloadBlob(blob, name)
  const url = URL.createObjectURL(blob)
  if (!window.open(url, '_blank')) window.location.href = url
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

/** The width of a scroll box, kept up to date (window resized, phone turned). */
export function useWidth(box: HTMLElement | null) {
  const [width, setWidth] = useState(0)
  useEffect(() => {
    if (!box) return
    const ro = new ResizeObserver(([e]) => setWidth(Math.floor(e.contentRect.width)))
    ro.observe(box)
    return () => ro.disconnect()
  }, [box])
  return width
}

/** Reads a file in the background (`read` must be a stable function). `failed`: it could not be read. */
export function useRead<T>(blob: Blob, read: (b: Blob) => Promise<T>) {
  const [state, setState] = useState<{ blob: Blob; data?: T; failed?: boolean } | null>(null)
  useEffect(() => {
    let gone = false
    read(blob).then(
      (data) => !gone && setState({ blob, data }),
      () => !gone && setState({ blob, failed: true }),
    )
    return () => {
      gone = true
    }
  }, [blob, read])
  return state?.blob === blob ? state : null
}
