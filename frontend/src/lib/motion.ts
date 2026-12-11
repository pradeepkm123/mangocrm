import type { Transition } from 'motion/react'

/**
 * MangoFlo motion: the spring and timing presets every animated component uses, so movement
 * feels the same everywhere. Durations follow the design spec (see docs/UI_DESIGN_SYSTEM.md);
 * the CSS side uses the matching --dur-* and --ease-* tokens in index.css.
 * Reduced motion (system or account menu) turns all of these into instant changes through
 * <MotionConfig reducedMotion> in App.tsx.
 */
export const DUR = { press: 0.12, hover: 0.18, tab: 0.23, menu: 0.24, page: 0.32, check: 0.35, progress: 0.55, orb: 15 } as const

export const EASE_OUT = [0.22, 1, 0.36, 1] as const

/** Shared-layout indicators (active tab, sidebar pill): quick, no wobble. */
export const springTab: Transition = { type: 'spring', stiffness: 520, damping: 40, mass: 0.9 }
/** Button and card compression on press. */
export const springPress: Transition = { type: 'spring', stiffness: 700, damping: 30 }
/** Things that arrive: cards, toasts, the assistant. */
export const springSoft: Transition = { type: 'spring', stiffness: 300, damping: 30 }
/** Page content entering. */
export const pageIn: Transition = { duration: DUR.page, ease: EASE_OUT }
/** Progress bars and rings. */
export const progressIn: Transition = { duration: DUR.progress, ease: EASE_OUT }

/** whileTap for anything pressable. */
export const press = { scale: 0.96 }
