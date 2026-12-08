import { z } from 'zod';
import { requirePerm } from '../../middleware/auth.js';
import { validate } from '../../middleware/common.js';
import { ok } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';
import { remindMonthly, status, streamBackup } from './service.js';

/**
 * Organization backup: one ZIP with an Excel workbook (a sheet per table), an exact JSON copy
 * of every table for restoring, and optionally all uploaded files. Month-end reminder status,
 * and a month-end bell notification (job). Only for users who manage the organization's settings.
 */
const admin = requirePerm('settings.manage');

export default {
  key: 'backup',
  paths: ['/backup'],
  routes(r) {
    r.get('/backup/status', admin, async (req, res) => ok(res, await status(req.ctx)));
    r.get('/backup/download', admin, validate({ query: z.object({ files: z.enum(['0', '1']).optional() }) }), async (req, res, next) => {
      try {
        await streamBackup(req.ctx, res, { files: req.valid.query.files === '1' });
      } catch (err) {
        if (!res.headersSent) return next(err);
        logger.error({ err }, 'backup stream failed');
        res.destroy(err);
      }
    });
  },
  jobs: [{ name: 'backup.monthlyReminder', everyMs: 3 * 3600_000, run: ({ tenantId, now }) => remindMonthly(tenantId, now) }],
};
