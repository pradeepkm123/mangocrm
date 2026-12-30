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
/**
 * The trade partner (vendor, distributor, dealer) a portal request is made for, or null for staff:
 * { id, kind, vendorId, customerId, userId }. While it is set, the partner guard (models/plugins.js)
 * narrows every query to the partner's own records and refuses the rest.
 */
export const currentPartner = () => tenantStore.getStore()?.partner || null;
/**
 * Runs fn as the company, without the partner marker: for portal code that must read a company-level
 * record the partner never sees whole (print settings for a PDF, the company name). Portal code only.
 * What fn returns is awaited inside: a Mongoose query runs only when awaited, and it must run here,
 * not back in the partner's context. Always returns a promise.
 */
export const asCompany = (fn) => tenantStore.run({ ...(tenantStore.getStore() || {}), partner: null }, async () => await fn());
