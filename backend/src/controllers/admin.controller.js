import * as team from '../services/team.service.js';
import * as rolesSvc from '../services/roles.service.js';
import * as admin from '../services/admin.service.js';
import * as dashboard from '../services/dashboard.service.js';
import * as searchSvc from '../services/search.service.js';
import * as notifications from '../services/notification.service.js';
import { resolveRange } from '../services/helpers.js';
import { assertId } from '../middleware/auth.js';
import { ok } from '../utils/errors.js';

export const users = {
  list: async (req, res) => ok(res, await team.listUsers(req.ctx)),
  hierarchy: async (req, res) => ok(res, await team.hierarchy(req.ctx)),
  logins: async (req, res) => ok(res, await team.logins(req.ctx)),
  people: async (req, res) => ok(res, await team.people(req.ctx)),
  create: async (req, res) => ok(res, await team.createUser(req.ctx, req.body), undefined, 201),
  update: async (req, res) => ok(res, await team.updateUser(req.ctx, req.params.id, req.body)),
  remove: async (req, res) => { await team.removeUser(req.ctx, req.params.id); res.status(204).end(); },
  resetPassword: async (req, res) => ok(res, await team.resetUserPassword(req.ctx, req.params.id)),
  resendInvite: async (req, res) => ok(res, await team.resendInvite(req.ctx, req.params.id)),
  updateMe: async (req, res) => ok(res, await team.updateMe(req.ctx, req.body)),
  performance: async (req, res) => ok(res, await team.performance(req.ctx, resolveRange(req.valid.query))),
};

export const roles = {
  list: async (req, res) => ok(res, await rolesSvc.listRoles(req.ctx)),
  create: async (req, res) => ok(res, await rolesSvc.createRole(req.ctx, req.body), undefined, 201),
  update: async (req, res) => ok(res, await rolesSvc.updateRole(req.ctx, req.params.id, req.body)),
  remove: async (req, res) => { await rolesSvc.removeRole(req.ctx, req.params.id); res.status(204).end(); },
  saveAll: async (req, res) => ok(res, await rolesSvc.saveRoles(req.ctx, req.body)),
  memberFeatures: async (req, res) => ok(res, await rolesSvc.memberFeatures(req.ctx, req.params.id)),
  setMemberFeatures: async (req, res) => ok(res, await rolesSvc.setMemberFeatures(req.ctx, req.params.id, req.body)),
};

export const misc = {
  dashboard: async (req, res) => ok(res, await dashboard.overview(req.ctx, req.valid.query)),
  reports: async (req, res) => ok(res, await admin.reports(req.ctx, req.valid.query)),
  search: async (req, res) => ok(res, await searchSvc.search(req.ctx, req.query.q)),
  notifications: async (req, res) => ok(res, await notifications.list(req.ctx, { unreadOnly: req.query.unread === '1' })),
  readNotification: async (req, res) => { await notifications.markRead(req.ctx, req.params.id ? assertId(req.params.id) : null); res.status(204).end(); },
  org: async (req, res) => ok(res, await admin.getOrg(req.ctx)),
  updateOrg: async (req, res) => ok(res, await admin.updateOrg(req.ctx, req.body)),
  audit: async (req, res) => res.json(await admin.auditList(req.ctx, req.query)),
};

export const platform = {
  tenants: async (req, res) => res.json(await admin.platformTenants(req.query)),
  updateTenant: async (req, res) => ok(res, await admin.platformUpdateTenant(req.ctx, req.params.id, req.body)),
};
