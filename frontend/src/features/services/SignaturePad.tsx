import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState, type PointerEvent as RPointerEvent } from 'react'
import { Eraser } from 'lucide-react'
import { Button } from '@/components/ui/button'

export type SignaturePadHandle = { toBlob: () => Promise<Blob | null>; clear: () => void; isEmpty: () => boolean }

/**
 * Finger / stylus / mouse signature on a canvas. Scales for the screen's pixel density and
 * exports a PNG on a white background.
 */
export const SignaturePad = forwardRef<SignaturePadHandle, { onChange?: (empty: boolean) => void; label?: string }>(({ onChange, label = 'Signature' }, ref) => {
  const canvas = useRef<HTMLCanvasElement>(null)
  const drawing = useRef(false)
  const last = useRef<{ x: number; y: number } | null>(null)
  const [empty, setEmpty] = useState(true)

  const setup = useCallback(() => {
    const c = canvas.current
    if (!c) return
    const ratio = Math.max(1, window.devicePixelRatio || 1)
    // Layout size (not affected by the dialog's open animation transform).
    const width = c.offsetWidth, height = c.offsetHeight
    c.width = Math.round(width * ratio)
    c.height = Math.round(height * ratio)
    const g = c.getContext('2d')!
    g.scale(ratio, ratio)
    g.fillStyle = '#ffffff'
    g.fillRect(0, 0, width, height)
    g.lineWidth = 2.2
    g.lineCap = 'round'
    g.lineJoin = 'round'
    g.strokeStyle = '#111827'
  }, [])
  useEffect(() => {
    setup()
  }, [setup])

  const mark = (v: boolean) => {
    setEmpty(v)
    onChange?.(v)
  }
  const point = (e: RPointerEvent<HTMLCanvasElement>) => {
    const c = e.currentTarget
    const r = c.getBoundingClientRect()
    const k = r.width ? c.offsetWidth / r.width : 1
    return { x: (e.clientX - r.left) * k, y: (e.clientY - r.top) * k }
  }
  const down = (e: RPointerEvent<HTMLCanvasElement>) => {
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    drawing.current = true
    last.current = point(e)
    const g = e.currentTarget.getContext('2d')!
    g.beginPath()
    g.arc(last.current.x, last.current.y, 1.1, 0, Math.PI * 2)
    g.fillStyle = '#111827'
    g.fill()
    if (empty) mark(false)
  }
  const move = (e: RPointerEvent<HTMLCanvasElement>) => {
    if (!drawing.current || !last.current) return
    const p = point(e)
    const g = e.currentTarget.getContext('2d')!
    g.beginPath()
    g.moveTo(last.current.x, last.current.y)
    g.lineTo(p.x, p.y)
    g.stroke()
    last.current = p
  }
  const up = () => {
    drawing.current = false
    last.current = null
  }
  const clear = () => {
    setup()
    mark(true)
  }
  useImperativeHandle(ref, () => ({
    toBlob: () => new Promise((res) => (canvas.current ? canvas.current.toBlob((b) => res(b), 'image/png') : res(null))),
    clear,
    isEmpty: () => empty,
  }))

  return (
    <div>
      <div className="relative overflow-hidden rounded-xl border border-line bg-white">
        <canvas
          ref={canvas}
          role="img"
          aria-label={label}
          className="block h-44 w-full touch-none select-none"
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={up}
          onPointerLeave={up}
        />
        {empty && <span className="pointer-events-none absolute inset-0 grid place-items-center text-xs font-semibold text-gray-400">Sign here</span>}
      </div>
      <div className="mt-1.5 flex justify-end">
        <Button size="sm" variant="ghost" onClick={clear} disabled={empty}>
          <Eraser className="h-4 w-4" /> Clear
        </Button>
      </div>
    </div>
  )
})
SignaturePad.displayName = 'SignaturePad'
