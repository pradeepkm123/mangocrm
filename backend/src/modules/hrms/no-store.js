/**
 * Middleware for the whole HR module (docs/modules/hrms.md, "Phase H7" and the closing round): mounted ONCE, in index.js, on `/hrms`, before
 * the routes of every area (news, events, feedback and complaints, documents, assets, exits, settlements, reports, policies, access, the
 * overview and the audit). Every JSON answer there holds names, pay, complaints or who holds the HR rights. JSON with no Cache-Control
 * carries an ETag, which a browser stores in its disk cache and asks about again on the next look (If-None-Match): the body of a
 * settlement report or of the list of HR holders would then stay on a shared computer after sign-out. `private, no-store` is what the CSV
 * export and the paper opener already send (they set it again, with their own headers, after this runs). Routes outside `/hrms` are not
 * touched.
 */
export const noStore = (_req, res, next) => {
  res.setHeader('Cache-Control', 'private, no-store');
  next();
};
