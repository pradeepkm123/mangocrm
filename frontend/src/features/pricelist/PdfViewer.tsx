import { useEffect, useRef, useState } from 'react'
import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { Skeleton } from '@/components/ui/misc'
import { CannotShow, ScrollBox, ZoomBar } from './ViewerParts'
import { useWidth } from './viewer-kit'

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

/** Fit width never draws a page wider than this, so a wide screen does not blow it up. */
const MAX_FIT = 960
type Size = { w: number; h: number }
type Opened = { pdf: PDFDocumentProxy; sizes: Size[] }

export function PdfViewer({ blob, name, label }: { blob: Blob; name: string; label: string }) {
  const [doc, setDoc] = useState<Opened | null>(null)
  const [failed, setFailed] = useState(false)
  const [zoom, setZoom] = useState(1)
  const [box, setBox] = useState<HTMLDivElement | null>(null)
  const width = useWidth(box)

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

  if (failed) return <CannotShow blob={blob} name={name} what="PDF" />

  const first = doc?.sizes[0]
  const fit = first && width ? Math.min(width - 32, MAX_FIT) / first.w : 1
  const scale = fit * zoom
  const pages = doc?.sizes.length ?? 0
  return (
    <div>
      <ZoomBar status={doc ? `${pages} page${pages === 1 ? '' : 's'}` : 'Opening the PDF…'} zoom={zoom} onZoom={setZoom} ready={!!doc} />
      <ScrollBox label={label} boxRef={setBox}>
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
      </ScrollBox>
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
