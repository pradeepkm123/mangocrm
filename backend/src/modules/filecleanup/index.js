import { fileCleanupJob } from '../../services/file-cleanup.js';

/**
 * Only a job, no routes: the periodic clean-up of file bytes that no record claims (services/file-cleanup.js). The scheduler runs it
 * for each company under a lease, like the jobs of every other module.
 */
export default {
  key: 'filecleanup',
  jobs: [fileCleanupJob],
};
