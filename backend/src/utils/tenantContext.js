import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Request-scoped tenant context. Set once the access token is verified; read by the tenant
 * guard so that queries lacking an explicit tenantId (e.g. Mongoose populate) are automatically
 * restricted to the current tenant instead of reading across tenants.
 */
export const tenantStore = new AsyncLocalStorage();
export const currentTenantId = () => tenantStore.getStore()?.tenantId;
export const runWithTenant = (tenantId, fn) => tenantStore.run({ tenantId }, fn);
