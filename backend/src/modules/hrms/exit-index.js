/** The exit area of the HRMS (phase H4), as index.js sees it: its routes, its job and its backup filters. The demo seed is loaded on demand (exit-seed.js). */
export { registerExitRoutes } from './exit-routes.js';
export { exitJobs } from './exit-jobs.js';
export { withExitFilters } from './exit-backup.js';
export { registerExitProvider, unregisterExitProvider } from './exit-registry.js';
