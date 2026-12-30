/**
 * Who must sign in with two-factor (Tenant.settings.twoFactor): no one, the Super Admins, all staff,
 * or everyone, partner portal logins included. Kept apart so the auth middleware can read it.
 */
export const POLICIES = ['off', 'admins', 'staff', 'everyone'];

/** Whether the company's setting covers this person (`partner`: a portal login; `roleKey`: the staff role). */
export function requiredFor(policy, { partner, roleKey }) {
  if (policy === 'everyone') return true;
  if (partner) return false;
  if (policy === 'staff') return true;
  return policy === 'admins' && roleKey === 'tenant_admin';
}
