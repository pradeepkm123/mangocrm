import mangoMark from '@/assets/brand/mango-mark.png'
import { cn } from '@/lib/utils'

/**
 * The Mango CRM mark: the mango on a rounded tile.
 * `light` is the white tile used on the violet rail; otherwise the tile follows the theme's surface.
 */
export function BrandMark({ size = 36, light = false, className }: { size?: number; light?: boolean; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn('grid shrink-0 place-items-center rounded-[28%]', light ? 'bg-white' : 'bg-surface ring-1 ring-line', className)}
      style={{ width: size, height: size }}
    >
      <img src={mangoMark} alt="" draggable={false} className="pointer-events-none select-none" style={{ height: Math.round(size * 0.72) }} />
    </span>
  )
}
