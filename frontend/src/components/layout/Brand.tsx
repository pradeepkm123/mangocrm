import mangoMark from '@/assets/brand/mangoflo-mark.png'
import { APP_NAME, cn } from '@/lib/utils'

/** The line printed under the name on the sign-in panel. */
export const BRAND_TAGLINE = 'Smarter CRM. Stronger Business.'

/**
 * The MangoFlo mark: the mango wave on a rounded tile.
 * `light` is the white tile used on the violet rail; otherwise the tile follows the theme's surface.
 */
export function BrandMark({ size = 36, light = false, className }: { size?: number; light?: boolean; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn('grid shrink-0 place-items-center rounded-[28%]', light ? 'bg-white' : 'bg-surface ring-1 ring-line', className)}
      style={{ width: size, height: size }}
    >
      <img src={mangoMark} alt="" draggable={false} className="pointer-events-none select-none" style={{ height: Math.round(size * 0.74) }} />
    </span>
  )
}

/**
 * The name as the logo writes it: a two-part name ("MangoFlo") gets its last part in the mango gradient.
 * A name set through VITE_APP_NAME that has no such parts is shown as plain text.
 * `onDark` is for the violet rail and panel, where the first part turns white.
 */
export function Wordmark({ onDark = false, className }: { onDark?: boolean; className?: string }) {
  const parts = /^(.*[a-z])([A-Z][a-z]+)$/.exec(APP_NAME)
  return (
    <span className={cn('font-extrabold tracking-tight', onDark ? 'text-white' : 'text-fg', className)}>
      {parts ? (
        <>
          {parts[1]}
          <span
            className={cn(
              'bg-clip-text text-transparent',
              onDark ? 'bg-[linear-gradient(90deg,#ffe066,#ffb020)]' : 'bg-[linear-gradient(90deg,#ff9a00,#ff5a1f)]',
            )}
          >
            {parts[2]}
          </span>
        </>
      ) : (
        APP_NAME
      )}
    </span>
  )
}
