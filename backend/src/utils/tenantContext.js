import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Request-scoped tenant context. Set once the access token is verified; read by the tenant
 * guard so that queries lacking an explicit tenantId (e.g. Mongoose populate) are automatically
 * restricted to the current tenant instead of reading across tenants.
 */
export const tenantStore = new AsyncLocalStorage();
export const currentTenantId = () => tenantStore.getStore()?.tenantId;
/** Branch the user is viewing (topbar switcher); null = all branches. */
export const currentBranchId = () => tenantStore.getStore()?.branchId || null;
/** Branch given to records created in this request: the viewed branch, else the user's own branch. */
export const creationBranchId = () => tenantStore.getStore()?.createBranchId || null;
/** True for someone held to their home branch (role scope 'branch'): branchId is then always that branch. */
export const branchLocked = () => Boolean(tenantStore.getStore()?.branchLocked);
export const runWithTenant = (tenantId, fn) => tenantStore.run({ tenantId }, fn);
