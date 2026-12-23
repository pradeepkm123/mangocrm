import { z } from 'zod';
import { requirePerm as P } from '../../middleware/auth.js';
import { validate } from '../../middleware/common.js';
import { ok } from '../../utils/errors.js';
import { fields } from '../../validators/index.js';
import { VACANCY_TYPES, VACANCY_STATUSES } from './model.js';
import * as S from './service.js';

const vacancy = z.object({
  title: fields.str(120).min(2, 'Name the job'),
  department: fields.optStr(80),
  branchId: fields.optId,
  type: z.enum(VACANCY_TYPES, { message: 'Choose the kind of job' }),
  openings: z.coerce.number({ message: 'Enter how many people you need' }).int('Use a whole number').min(1, 'At least 1 opening').max(999, 'At most 999 openings'),
  experience: fields.optStr(60),
  salary: fields.optStr(80),
  skills: z.array(fields.str(40)).max(20, 'Up to 20 skills').optional(),
  description: fields.str(4000).min(10, 'Describe the job in a sentence or two'),
  howToApply: fields.optStr(300),
  closesOn: fields.ymd.nullish().or(z.literal('').transform(() => null)),
  status: z.enum(VACANCY_STATUSES).optional(),
});
const listQuery = z.object({ state: z.enum(S.STATES).optional() });

/**
 * Job Vacancies: the company's open jobs. Everyone sees the open ones (vacancies.view, every role by
 * default); HR and the Super Admin post, edit and delete them and also see those on hold and closed
 * (vacancies.manage, which no other role or personal grant can hold: ROLE_ONLY). Not plan-gated.
 */
export default {
  key: 'vacancies',
  paths: ['/vacancies'],
  routes(r) {
    const view = P('vacancies.view');
    const manage = P('vacancies.manage');
    r.get('/vacancies', view, validate({ query: listQuery }), async (req, res) => ok(res, await S.list(req.ctx, req.valid.query)));
    r.get('/vacancies/:id', view, async (req, res) => ok(res, await S.get(req.ctx, req.params.id)));
    r.post('/vacancies', manage, validate({ body: vacancy }), async (req, res) => ok(res, await S.create(req.ctx, req.body), undefined, 201));
    r.patch('/vacancies/:id', manage, validate({ body: vacancy }), async (req, res) => ok(res, await S.update(req.ctx, req.params.id, req.body)));
    r.delete('/vacancies/:id', manage, async (req, res) => {
      await S.remove(req.ctx, req.params.id);
      res.status(204).end();
    });
  },
  seed: async ({ users, ctxFor }) => {
    const { seedVacancies } = await import('./seed.js');
    const hr = users.team.find((u) => u.email === 'hr@demo.local') || users.admin;
    await seedVacancies({ ctx: await ctxFor(hr), branches: users.branches });
  },
};
