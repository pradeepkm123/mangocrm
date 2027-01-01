import type { Journey, JourneyKind } from '../types'

/** Each kind's journey is its own chunk: the content downloads when the Helper is first opened. */
export const LOAD: Record<JourneyKind, () => Promise<Journey>> = {
  staff: () => import('./staff').then((m) => m.STAFF),
  vendor: () => import('./vendor').then((m) => m.VENDOR),
  distributor: () => import('./distributor').then((m) => m.DISTRIBUTOR),
  dealer: () => import('./dealer').then((m) => m.DEALER),
  customer: () => import('./customer').then((m) => m.CUSTOMER),
}
