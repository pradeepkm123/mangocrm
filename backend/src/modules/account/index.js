import { z } from 'zod';
import { User } from '../../models/index.js';
import { requirePerm as P, assertId } from '../../middleware/auth.js';
import { validate } from '../../middleware/common.js';
import { assertFiles, linkFiles } from '../../services/files.service.js';
import { audit } from '../../services/audit.service.js';
import { ApiError, ok } from '../../utils/errors.js';
import { emitToTenant } from '../../realtime/socket.js';
import { fields } from '../../validators/index.js';

/** Profile photos: the client uploads to /files (purpose user.photo), then sets it here. */
const photoBody = z.object({ fileId: fields.id });

async function setPhoto(ctx, userId, fileId) {
  const u = await User.findOne({ tenantId: ctx.tenantId, _id: assertId(String(userId)) });
  if (!u) throw ApiError.notFound('User not found');
  if (fileId) {
    const [f] = await assertFiles(ctx, [fileId], { purpose: 'user.photo' });
    if (!f.mime.startsWith('image/')) throw ApiError.badRequest('A profile photo must be an image');
    await linkFiles(ctx, [f._id], { kind: 'User', id: u._id });
  }
  u.photoFileId = fileId || null;
  await u.save();
  if (String(userId) !== String(ctx.userId)) await audit(ctx, 'user.photo', { entity: 'User', entityId: u._id, summary: `Changed the profile photo of ${u.name}` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'people' });
  return { id: String(u._id), photoUrl: u.photoUrl };
}

export default {
  key: 'account',
  routes(r) {
    r.put('/users/me/photo', validate({ body: photoBody }), async (req, res) => ok(res, await setPhoto(req.ctx, req.ctx.userId, req.body.fileId)));
    r.delete('/users/me/photo', async (req, res) => ok(res, await setPhoto(req.ctx, req.ctx.userId, null)));
    r.put('/users/:id/photo', P('team.edit'), validate({ body: photoBody }), async (req, res) => ok(res, await setPhoto(req.ctx, req.params.id, req.body.fileId)));
    r.delete('/users/:id/photo', P('team.edit'), async (req, res) => ok(res, await setPhoto(req.ctx, req.params.id, null)));
  },
};
