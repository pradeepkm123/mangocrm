import { useEffect, useRef, useState } from 'react'
import { ExternalLink, MoveHorizontal, ZoomIn, ZoomOut } from 'lucide-react'
import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/misc'
import { isApp, loadNative } from '@/lib/app'
import { errMsg } from '../shared'

/**
 * Shows a PDF on the page, drawn with PDF.js, so it looks the same in every browser and inside the
 * Android app (whose WebView has no PDF viewer). Pages are drawn when they scroll into view. The
 * legacy build is used so older phones' browsers can draw it too. PDF.js loads only with this page.
 * Give it a `key` per PDF: a new PDF starts from a fresh viewer.
 */
const loadPdfjs = async () => {
  const [pdfjs, worker] = await Promise.all([import('pdfjs-dist/legacy/build/pdf.mjs'), import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url')])
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default
  return pdfjs
}

const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3]
/** Fit width never draws a page wider than this, so a wide screen does not blow it up. */
const MAX_FIT = 960
type Size = { w: number; h: number }
type Opened = { pdf: PDFDocumentProxy; sizes: Size[] }

/** The PDF in the phone's PDF app (Android app) or a new browser tab: when it cannot be drawn here. */
async function openOutside(blob: Blob, name: string) {
  if (isApp()) return (await loadNative()).openDocument(blob, name)
  const url = URL.createObjectURL(blob)
  if (!window.open(url, '_blank')) window.location.href = url
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

export function PdfViewer({ blob, name, label }: { blob: Blob; name: string; label: string }) {
  const [doc, setDoc] = useState<Opened | null>(null)
  const [failed, setFailed] = useState(false)
  const [zoom, setZoom] = useState(1)
  const [width, setWidth] = useState(0)
  const [box, setBox] = useState<HTMLDivElement | null>(null)

  // Open the PDF and read every page's size (cheap), so the pages keep their place before they are drawn.
  useEffect(() => {
    let gone = false
    let task: PDFDocumentLoadingTask | null = null
    void (async () => {
      try {
        const pdfjs = await loadPdfjs()
        // A fresh copy: PDF.js hands the bytes to its worker.
        const data = new Uint8Array(await blob.arrayBuffer())
        if (gone) return
        task = pdfjs.getDocument({ data })
        const pdf = await task.promise
        const sizes: Size[] = []
        for (let n = 1; n <= pdf.numPages; n++) {
          const v = (await pdf.getPage(n)).getViewport({ scale: 1 })
          sizes.push({ w: v.width, h: v.height })
        }
        if (!gone) setDoc({ pdf, sizes })
      } catch {
        if (!gone) setFailed(true)
      }
    })()
    return () => {
      gone = true
      void task?.destroy()
    }
  }, [blob])

  // Fit width follows the box (window resized, phone turned).
  useEffect(() => {
    if (!box) return
    const ro = new ResizeObserver(([e]) => setWidth(Math.floor(e.contentRect.width)))
    ro.observe(box)
    return () => ro.disconnect()
  }, [box])

  if (failed)
    return (
      <div className="flex flex-col items-center gap-3 px-6 py-14 text-center">
        <p className="font-extrabold">This PDF can’t be shown on this screen</p>
        <p className="max-w-sm text-[13px] text-dim">{isApp() ? 'Open it in the phone’s PDF app instead.' : 'Open it in a new tab instead.'}</p>
        <Button variant="secondary" onClick={() => openOutside(blob, name).catch(errMsg)}>
          <ExternalLink className="h-4 w-4" /> Open the PDF
        </Button>
      </div>
    )

  const first = doc?.sizes[0]
  const fit = first && width ? Math.min(width - 32, MAX_FIT) / first.w : 1
  const scale = fit * zoom
  const step = (d: 1 | -1) => setZoom((z) => ZOOMS[Math.min(ZOOMS.length - 1, Math.max(0, ZOOMS.indexOf(z) + d))])
  const pages = doc?.sizes.length ?? 0
  return (
    <div>
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2.5">
        <span className="mr-auto text-[13px] text-dim" role="status">
          {doc ? `${pages} page${pages === 1 ? '' : 's'}` : 'Opening the PDF…'}
        </span>
        <Button size="icon" variant="ghost" onClick={() => step(-1)} disabled={!doc || zoom === ZOOMS[0]} aria-label="Zoom out">
          <ZoomOut className="h-4 w-4" />
        </Button>
        <span className="w-12 text-center text-[13px] font-bold tabular-nums" aria-live="polite" aria-label={`Zoom ${Math.round(zoom * 100)} percent`}>
          {Math.round(zoom * 100)}%
        </span>
        <Button size="icon" variant="ghost" onClick={() => step(1)} disabled={!doc || zoom === ZOOMS[ZOOMS.length - 1]} aria-label="Zoom in">
          <ZoomIn className="h-4 w-4" />
        </Button>
        <Button size="sm" variant="secondary" onClick={() => setZoom(1)} disabled={!doc || zoom === 1}>
          <MoveHorizontal className="h-4 w-4" /> Fit width
        </Button>
      </div>
      <div ref={setBox} tabIndex={0} aria-label={label} className="h-[75vh] min-h-[420px] overflow-auto bg-s2 outline-none focus-visible:ring-2 focus-visible:ring-accent">
        {!doc || !width ? (
          <div className="mx-auto max-w-[720px] p-4">
            <Skeleton className="aspect-[1/1.414] w-full rounded-lg" />
          </div>
        ) : (
          <div className="flex w-max min-w-full flex-col items-center gap-4 p-4">
            {doc.sizes.map((s, i) => (
              <PdfPage key={i} pdf={doc.pdf} n={i + 1} total={pages} size={s} scale={scale} root={box} />
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

/** One page: a sized placeholder, drawn on a canvas once it is near the visible part of the box. */
function PdfPage({ pdf, n, total, size, scale, root }: { pdf: PDFDocumentProxy; n: number; total: number; size: Size; scale: number; root: HTMLElement | null }) {
  const wrap = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const [near, setNear] = useState(n <= 2)
  // The zoom the canvas was last drawn at: a different one shows the blank sheet until it is redrawn.
  const [drawnAt, setDrawnAt] = useState(0)
  const cssW = Math.floor(size.w * scale)
  const cssH = Math.floor(size.h * scale)

  useEffect(() => {
    const el = wrap.current
    if (!el || near) return
    const io = new IntersectionObserver(([e]) => e.isIntersecting && setNear(true), { root, rootMargin: '600px 0px' })
    io.observe(el)
    return () => io.disconnect()
  }, [near, root])

  useEffect(() => {
    if (!near) return
    let task: RenderTask | null = null
    let gone = false
    void (async () => {
      try {
        const page = await pdf.getPage(n)
        const c = canvas.current
        if (gone || !c) return
        // Sharp on high-density screens, but small enough for phones' canvas limits (about 16 million pixels).
        let dpr = Math.min(window.devicePixelRatio || 1, 2)
        while (dpr > 1 && cssW * cssH * dpr * dpr > 16_000_000) dpr -= 0.25
        const viewport = page.getViewport({ scale: scale * dpr })
        c.width = Math.floor(viewport.width)
        c.height = Math.floor(viewport.height)
        task = page.render({ canvas: c, viewport })
        await task.promise
        if (!gone) setDrawnAt(scale)
      } catch {
        // Cancelled by a newer zoom, or this page could not be drawn: it stays a blank sheet.
      }
    })()
    return () => {
      gone = true
      task?.cancel()
    }
  }, [pdf, n, near, scale, cssW, cssH])

  return (
    <div ref={wrap} className="relative shrink-0 overflow-hidden rounded-md bg-white shadow-panel" style={{ width: cssW, height: cssH }}>
      <canvas ref={canvas} role="img" aria-label={`Page ${n} of ${total}`} className="block" style={{ width: cssW, height: cssH }} />
      {drawnAt !== scale && <div className="absolute inset-0 animate-pulse bg-white" aria-hidden />}
    </div>
  )
}
