import { ok, ApiError } from '../../utils/errors.js';
import { accountMailStatus } from '../../services/account-mail.js';

/**
 * "Can this company email an invitation now?" The screens that give a login ask it before anyone presses Send, so they can say
 * plainly, up front, that nothing will be emailed (Mail -> Settings connects the company's own mail). It answers
 * { canEmail, via } and nothing else: no host, no address, no password.
 *
 * Asked by whoever may give a login: a staff login with any of the permissions behind the invitation routes (team.create,
 * vendors.edit, customers.view), and a partner's own portal login that may add people (the portal team, a distributor's dealers).
 * The company asked about is always the caller's own (the request's tenant), never one named in the request.
 */
const GIVES_LOGINS = ['team.create', 'vendors.edit', 'customers.view'];
const staffMayGive = (req, _res, next) => (GIVES_LOGINS.some((p) => req.ctx?.permissions?.has(p)) ? next() : next(ApiError.forbidden(`Missing permission: ${GIVES_LOGINS.join(' or ')}`)));
const partnerOnly = (req, _res, next) => (req.ctx?.partner ? next() : next(ApiError.forbidden('This is the partner portal: sign in with a partner login')));

export default {
  key: 'account-mail',
  paths: ['/account-mail', '/portal/account-mail'],
  routes(r) {
    r.get('/account-mail/status', staffMayGive, async (req, res) => ok(res, await accountMailStatus(req.ctx.tenantId)));
    // The same answer for a partner's own portal login (its team page and a distributor's dealer logins). Every portal route has
    // a rule in modules/partners/staff.js RULES.
    r.get('/portal/account-mail/status', partnerOnly, async (req, res) => ok(res, await accountMailStatus(req.ctx.tenantId)));
  },
};
