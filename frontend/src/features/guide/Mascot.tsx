import { useId } from 'react'
import { cn } from '@/lib/utils'

/**
 * Mango, the MangoFlo Guide mascot: a drawn mango with a leaf, in the same ink-outline style as the
 * app's line art. Every state is a pose (eyes, mouth, extras) so it reads without motion; the motion
 * on top stops when the person prefers reduced motion (see .mango in index.css).
 */
export type MascotState = 'idle' | 'welcome' | 'thinking' | 'speaking' | 'guidance' | 'loading' | 'success' | 'warning' | 'error' | 'completion' | 'listening'

const SAYS: Record<MascotState, string> = {
  idle: 'ready', welcome: 'saying hello', thinking: 'thinking', speaking: 'speaking', guidance: 'pointing the way', loading: 'loading',
  success: 'happy: done', warning: 'needs your attention', error: 'something went wrong', completion: 'celebrating', listening: 'listening',
}

const INK = '#17173c'

export function Mascot({ state = 'idle', size = 72, className, label }: { state?: MascotState; size?: number; className?: string; label?: string | false }) {
  // A unique gradient id per drawing: a shared id breaks when the first drawing on the page is hidden.
  const skin = `mango-skin-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  const happy = state === 'success' || state === 'completion'
  const worried = state === 'warning' || state === 'error'
  return (
    <svg
      viewBox="0 0 120 120"
      width={size}
      height={size}
      className={cn('mango shrink-0', `mango--${state}`, className)}
      role={label === false ? undefined : 'img'}
      aria-hidden={label === false ? true : undefined}
      aria-label={label === false ? undefined : label || `Mango, your guide: ${SAYS[state]}`}
    >
      <defs>
        <radialGradient id={skin} cx="35%" cy="30%" r="80%">
          <stop offset="0" stopColor="#FFE07A" />
          <stop offset="0.55" stopColor="#FDB022" />
          <stop offset="1" stopColor="#F97316" />
        </radialGradient>
      </defs>
      <ellipse cx="60" cy="112" rx="26" ry="4" fill="rgba(23,23,60,0.14)" />

      {state === 'listening' && (
        <g className="m-rings" fill="none" stroke="var(--accent, #6d5efc)" strokeWidth="2.5">
          <circle className="m-ring" cx="60" cy="64" r="46" />
          <circle className="m-ring m-ring-2" cx="60" cy="64" r="46" />
        </g>
      )}

      <g className="m-body">
        {/* Leaf and stem */}
        <path d="M60 25 q1 -8 5 -11" fill="none" stroke="#7c4a1e" strokeWidth="3.5" strokeLinecap="round" />
        <g className="m-leaf">
          <path d="M64 15 C72 3 90 3 98 9 C90 19 75 23 64 15 Z" fill="#34c26b" stroke={INK} strokeWidth="2.5" strokeLinejoin="round" />
          <path d="M67 15 C76 12 85 10 93 10" fill="none" stroke="#1d7a45" strokeWidth="1.8" strokeLinecap="round" />
        </g>
        {/* Fruit */}
        <path d="M60 24 C88 22 104 46 101 71 C98 95 80 107 57 106 C33 105 19 89 21 65 C23 41 37 25 60 24 Z" fill={`url(#${skin})`} stroke={INK} strokeWidth="3" strokeLinejoin="round" />
        <ellipse cx="42" cy="44" rx="6" ry="11" fill="#fff" opacity="0.38" transform="rotate(28 42 44)" />

        {/* Face */}
        <g className="m-face">
          {happy ? (
            <g fill="none" stroke={INK} strokeWidth="3.2" strokeLinecap="round">
              <path d="M42 62 q6 -8 12 0" />
              <path d="M66 62 q6 -8 12 0" />
            </g>
          ) : (
            <g className={cn('m-eyes', state === 'thinking' && 'm-eyes-up', state === 'guidance' && 'm-eyes-side')}>
              <ellipse cx="48" cy="60" rx="6.2" ry="7.4" fill={INK} />
              <ellipse cx="72" cy="60" rx="6.2" ry="7.4" fill={INK} />
              <circle className="m-glint" cx="50.2" cy="57" r="2.1" fill="#fff" />
              <circle className="m-glint" cx="74.2" cy="57" r="2.1" fill="#fff" />
            </g>
          )}
          {(worried || state === 'thinking') && (
            <g fill="none" stroke={INK} strokeWidth="2.6" strokeLinecap="round">
              <path d={worried ? 'M41 50 l11 -4' : 'M41 49 q6 -4 12 -1'} />
              <path d={worried ? 'M79 50 l-11 -4' : 'M67 48 q6 -3 12 1'} />
            </g>
          )}
          <circle cx="38" cy="73" r="5" fill="#fb7185" opacity="0.45" />
          <circle cx="82" cy="73" r="5" fill="#fb7185" opacity="0.45" />
          {state === 'speaking' ? (
            <ellipse className="m-mouth" cx="60" cy="77" rx="5.5" ry="4.6" fill="#7f1d1d" stroke={INK} strokeWidth="2" />
          ) : worried ? (
            <path d="M52 80 q8 -6 16 0" fill="none" stroke={INK} strokeWidth="3" strokeLinecap="round" />
          ) : happy || state === 'welcome' ? (
            <path d="M50 73 q10 12 20 0 Z" fill="#7f1d1d" stroke={INK} strokeWidth="2.4" strokeLinejoin="round" />
          ) : state === 'listening' ? (
            <circle cx="60" cy="77" r="3.2" fill={INK} />
          ) : (
            <path d="M52 74 q8 8 16 0" fill="none" stroke={INK} strokeWidth="3" strokeLinecap="round" />
          )}
        </g>
      </g>

      {/* Extras per state */}
      {state === 'thinking' && (
        <g className="m-dots" fill={INK}>
          <circle cx="98" cy="34" r="3" />
          <circle cx="106" cy="25" r="3.6" />
          <circle cx="113" cy="14" r="4.2" />
        </g>
      )}
      {(happy || state === 'welcome') && (
        <g className="m-sparks" fill="#fbbf24" stroke={INK} strokeWidth="1.5" strokeLinejoin="round">
          <path className="m-spark" d="M14 30 l3 7 7 3 -7 3 -3 7 -3 -7 -7 -3 7 -3 Z" />
          <path className="m-spark m-spark-2" d="M104 46 l2 5 5 2 -5 2 -2 5 -2 -5 -5 -2 5 -2 Z" />
          {state === 'completion' && <path className="m-spark m-spark-3" d="M24 92 l2 4 4 2 -4 2 -2 4 -2 -4 -4 -2 4 -2 Z" />}
        </g>
      )}
      {worried && (
        <g className="m-badge">
          <circle cx="102" cy="28" r="11" fill={state === 'error' ? 'var(--bad, #e5484d)' : 'var(--warn, #f59e0b)'} stroke={INK} strokeWidth="2.5" />
          {state === 'error' ? (
            <path d="M97.5 23.5 l9 9 M106.5 23.5 l-9 9" stroke="#fff" strokeWidth="3" strokeLinecap="round" />
          ) : (
            <>
              <path d="M102 21.5 v8" stroke="#fff" strokeWidth="3.2" strokeLinecap="round" />
              <circle cx="102" cy="34.5" r="1.9" fill="#fff" />
            </>
          )}
        </g>
      )}
      {state === 'guidance' && <path className="m-point" d="M104 60 l11 8 -11 8" fill="none" stroke="var(--accent, #6d5efc)" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />}
      {state === 'loading' && (
        <g className="m-spinner" fill="none" strokeWidth="3.5" strokeLinecap="round">
          <circle cx="60" cy="64" r="50" stroke="rgba(109,94,252,0.15)" />
          <path d="M60 14 a50 50 0 0 1 50 50" stroke="var(--accent, #6d5efc)" />
        </g>
      )}
    </svg>
  )
}
