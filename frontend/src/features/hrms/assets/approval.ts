import { useAuth } from '@/store/auth'
import type { Assignment } from './types'

/**
 * Why the person using the page cannot approve this return, or null when they can. It is the server's own rule (assets-assign.js): the
 * person who recorded the return cannot approve it, nor can the employee who is giving the asset back (an HR person can hold an asset),
 * unless they are the Super Admin. The server checks it again; this only keeps the button honest.
 */
export function approvalBlock(a: Assignment, me: { id: string; superAdmin: boolean }): string | null {
  if (me.superAdmin) return null
  if (a.return?.recordedBy?.id === me.id) return 'You recorded this return, so another HR person or the Super Admin must approve it.'
  if (a.employee?.id === me.id) return 'You hold this asset yourself, so you cannot approve its return. Ask another HR person or the Super Admin.'
  return null
}

/** The signed-in person, as the approval rule needs them. */
export function useMe() {
  const p = useAuth((s) => s.profile)
  return { id: p?.user.id || '', superAdmin: p?.role.key === 'tenant_admin' }
}
