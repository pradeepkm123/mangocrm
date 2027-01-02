import { useRef, useState } from 'react'
import { ImageIcon, Trash2, Upload } from 'lucide-react'
import { ApiError } from '@/lib/api'
import { fmtBytes, uploadFile } from '@/lib/files'
import type { FileRef } from '@/lib/types'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'

/** What the printed documents can hold: the PDF library embeds a PNG or a JPEG, nothing else. */
const PICTURE_REFUSAL = 'Use a PNG or JPG picture'
const UNREADABLE = `This picture could not be read. ${PICTURE_REFUSAL}`
/** The longest side a company picture is kept at: a phone scan is shrunk to this, so it does not make every PDF and e-mail heavy. 1000 pixels is sharp at the size it is printed. */
const MAX_SIDE = 1000

type Kind = 'png' | 'jpeg'

/** The kind of picture a file really is, from its first bytes (a WEBP named ".png" is not a PNG). */
async function kindOf(file: Blob): Promise<Kind | null> {
  const b = new Uint8Array(await file.slice(0, 8).arrayBuffer())
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return 'png'
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg'
  return null
}

/** The most a picture may weigh once it is drawn again: the server takes up to 2 MB, and every PDF and e-mail carries the picture. */
const MAX_BYTES = 1_800_000
const TOO_LARGE = `This picture is too large. ${PICTURE_REFUSAL} of up to 2 MB`

/**
 * A PNG or JPG made ready to upload: drawn again at no more than MAX_SIDE pixels on its longest side (a 6000 x 4000 phone photo of 5 MB
 * becomes a few hundred KB), keeping its kind: a PNG stays a PNG, so a seal or signature on a transparent background stays transparent.
 * A PNG that is still heavy (a photo kept as a PNG) goes as a JPG when nothing in it is see-through, else it is drawn smaller until it fits.
 * Drawing it again also bakes in the phone's rotation and leaves out the odd kinds of PNG and JPEG the PDF library cannot read.
 * Anything that is not a PNG or a JPEG is refused here, with the words the server uses.
 */
async function preparePicture(file: File): Promise<{ blob: Blob; name: string }> {
  const kind = await kindOf(file)
  if (!kind) throw new Error(PICTURE_REFUSAL)
  // A phone photo held upright is stored turned, with a note of how to turn it: draw it the right way up (older browsers do it without being asked).
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
    .catch(() => createImageBitmap(file))
    .catch(() => null)
  if (!bitmap) throw new Error(UNREADABLE)
  try {
    const canvas = document.createElement('canvas')
    const g = canvas.getContext('2d', { willReadFrequently: true })
    if (!g) throw new Error(UNREADABLE)
    /** The picture drawn with its longest side at `side` pixels (never larger than it is). */
    const draw = (side: number) => {
      const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height))
      canvas.width = Math.max(1, Math.round(bitmap.width * scale))
      canvas.height = Math.max(1, Math.round(bitmap.height * scale))
      g.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    }
    const encode = (type: string, quality: number) => new Promise<Blob | null>((done) => canvas.toBlob(done, type, quality))
    const seeThrough = () => {
      const px = g.getImageData(0, 0, canvas.width, canvas.height).data
      for (let i = 3; i < px.length; i += 4) if (px[i] < 255) return true
      return false
    }
    let side = MAX_SIDE
    let type = kind === 'png' ? 'image/png' : 'image/jpeg'
    draw(side)
    let blob = await encode(type, 0.92)
    if (blob && blob.size > MAX_BYTES && type === 'image/png' && !seeThrough()) {
      type = 'image/jpeg'
      blob = await encode(type, 0.9)
    }
    while (blob && blob.size > MAX_BYTES && side > 300) {
      side = Math.round(side * 0.75)
      draw(side)
      blob = await encode(type, 0.85)
    }
    if (!blob) throw new Error(UNREADABLE)
    if (blob.size > MAX_BYTES) throw new Error(TOO_LARGE)
    const base = file.name.replace(/\.[^.]*$/, '').replace(/[^\w .-]+/g, '_').trim() || 'picture'
    return { blob, name: `${base}.${type === 'image/png' ? 'png' : 'jpg'}` }
  } finally {
    bitmap.close()
  }
}

/**
 * One of the company's pictures printed on its documents (the logo, the signature or the round seal), uploaded by the owner: says which pictures
 * are accepted, shows the picture as it prints (on white), and can replace or remove it. Only PNG and JPG are taken: anything else is refused
 * here and by the server with the same words, so it is never accepted and then missing from the invoice. The parent keeps the file and sends
 * its id with the billing settings.
 */
export function BrandImage({ value, onChange, purpose, noun, label, hint, narrow, className }: { value: FileRef | null; onChange: (f: FileRef | null) => void; purpose: string; noun: string; label: string; hint?: string; /** A smaller picture box, for two boxes side by side: the buttons then stay beside the picture. */ narrow?: boolean; className?: string }) {
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const pick = async (f: File | undefined) => {
    if (!f) return
    setBusy(true)
    setError('')
    try {
      const { blob, name } = await preparePicture(f)
      onChange(await uploadFile(blob, purpose, name))
    } catch (e) {
      // The server's own words when it refused (a picture too large, the wrong kind); ours when the picture never left the browser.
      setError(e instanceof ApiError || e instanceof Error ? e.message : PICTURE_REFUSAL)
    } finally {
      setBusy(false)
      if (input.current) input.current.value = ''
    }
  }
  return (
    <div className={className}>
      <div className="flex flex-wrap items-center gap-3">
        <div className={cn('grid h-24 shrink-0 place-items-center overflow-hidden rounded-xl border border-line bg-white', narrow ? 'w-28' : 'w-36', !value && 'border-dashed')}>
          {value ? (
            <img src={value.url} alt={`The ${noun} as it prints`} className="max-h-full max-w-full object-contain" />
          ) : (
            <span className="flex flex-col items-center gap-1 text-[11px] font-bold text-neutral-600">
              <ImageIcon className="h-5 w-5" aria-hidden /> No {noun} yet
            </span>
          )}
        </div>
        <div className="flex min-w-0 flex-col items-start gap-1.5">
          <Button type="button" variant="secondary" size="sm" loading={busy} onClick={() => input.current?.click()}>
            <Upload className="h-4 w-4" /> {value ? `Replace ${noun}` : label}
          </Button>
          {value && (
            <Button type="button" variant="ghost" size="sm" onClick={() => (setError(''), onChange(null))}>
              <Trash2 className="h-4 w-4" /> Remove {noun}
            </Button>
          )}
          {value && (
            <span className="max-w-full truncate text-xs text-faint" title={value.name}>
              {value.name} · {fmtBytes(value.size)}
            </span>
          )}
        </div>
      </div>
      <p className="mt-1.5 text-xs text-faint">{hint ? `PNG or JPG. ${hint}` : 'PNG or JPG'}</p>
      {error && (
        <p role="alert" className="mt-1 text-xs font-semibold text-bad">
          {error}
        </p>
      )}
      <input ref={input} type="file" accept="image/png,image/jpeg,.png,.jpg,.jpeg" hidden aria-label={label} onChange={(e) => pick(e.target.files?.[0])} />
    </div>
  )
}
