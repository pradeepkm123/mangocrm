import { z } from 'zod';
import { ApiError } from '../../utils/errors.js';

/**
 * The shape of a saved dashboard arrangement, and nothing more. The backend keeps no list of widgets: the
 * screen owns them, so an id the screen does not know is simply ignored there, and the arrangement can
 * never give access to anything. Only the form is checked here: how many entries, what an id may look
 * like, whether it is hidden, and how wide it is on a 12-column grid.
 */
export const LAYOUT_VERSION = 1;
export const MAX_WIDGETS = 80;
export const ID_MAX = 48;
export const ID_RE = /^[a-z0-9][a-z0-9._-]{0,47}$/;
/** Column spans of a 12-column row: full, three quarters, two thirds, half, one third, one quarter, one sixth. */
export const SPANS = [2, 3, 4, 6, 8, 9, 12];
/** A layout is a few kilobytes at most (80 entries of about 60 bytes); anything bigger is not one. */
export const MAX_BODY_BYTES = 16 * 1024;

const widget = z.strictObject({
  id: z.string().regex(ID_RE),
  hidden: z.boolean(),
  span: z.literal(SPANS),
});

export const layoutBody = z.strictObject({
  widgets: z.array(widget).min(1).max(MAX_WIDGETS).superRefine((list, ctx) => {
    const seen = new Set();
    list.forEach((w, i) => {
      if (seen.has(w.id)) ctx.addIssue({ code: 'custom', path: [i, 'id'], message: 'duplicate' });
      seen.add(w.id);
    });
  }),
});

const FIELD = {
  id: `the id must be 1 to ${ID_MAX} characters: lower-case letters, digits, dots, dashes or underscores, starting with a letter or digit`,
  hidden: 'hidden must be true or false',
  span: `the width (span) must be one of ${SPANS.slice(0, -1).join(', ')} or ${SPANS.at(-1)} columns`,
};

/** The first problem of a refused body in plain words (it never repeats what the caller sent). */
function reason(issue) {
  const [head, index, field] = issue.path;
  if (!issue.path.length) return issue.code === 'unrecognized_keys' ? 'Send only a "widgets" list' : 'Send { "widgets": [ { "id", "hidden", "span" } ] }';
  if (head !== 'widgets') return 'Send only a "widgets" list';
  if (issue.path.length === 1) {
    if (issue.code === 'too_small') return 'Send at least one widget';
    if (issue.code === 'too_big') return `Send at most ${MAX_WIDGETS} widgets`;
    return 'Send a "widgets" list';
  }
  const at = `Widget ${Number(index) + 1}: `;
  if (issue.code === 'custom' && field === 'id') return `${at}this id is already used by an earlier widget`;
  if (issue.path.length === 2) return `${at}send only id, hidden and span`;
  return `${at}${FIELD[field] || 'it is not valid'}`;
}

/**
 * validate() for the layout body: a refused layout answers 400 with the reason in its message, which the
 * screen shows as it is. The schema stays on the middleware for the OpenAPI document.
 */
export function layoutValidation(req, _res, next) {
  const size = req.rawBody?.length || 0;
  if (size > MAX_BODY_BYTES) return next(new ApiError(413, 'PAYLOAD_TOO_LARGE', 'That arrangement is too large to be a dashboard layout'));
  const parsed = layoutBody.safeParse(req.body ?? {});
  if (!parsed.success) return next(ApiError.badRequest(reason(parsed.error.issues[0])));
  req.body = parsed.data;
  return next();
}
layoutValidation.schemas = { body: layoutBody }; // read by the OpenAPI generator
