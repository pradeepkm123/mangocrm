/**
 * The confidential file purposes of the HR module (`hr.` + a word), declared by the AREA THAT OWNS EACH ONE, next to the name it uses
 * (documents-catalog.js, assets-catalog.js, exit-catalog.js, grievance-catalog.js, policies-catalog.js). Nothing else names them: the file
 * guard (services/file-guards.js) and the upload rules read this registry, so a new area that declares its purpose is guarded and
 * its upload rule is its own, without anyone editing a list of names in a central file.
 *
 * What a declaration says:
 *  - `area`: who owns the purpose (for the registry page of the documentation and for a clash: two areas cannot take one name);
 *  - `uploadBy`: the permissions of which HOLDING ANY ONE lets a person upload with it (default: `hrms.manage`, HR and the Super Admin;
 *    the complaint attachments are also open to every employee, `hrms.self`);
 *  - `tightQuota`: uploads of it are held to the tight limits of an ordinary employee writing to HR (services/files.service.js).
 *
 * The rule for a purpose nobody declared is the same as for a declared one, and closed: every `hr.` purpose is confidential (no link, audited
 * opener only, the uploader until it is on a record) and is uploaded by HR alone. A declaration only ADDS what an area needs to be different.
 * This file imports nothing, so any catalog can use it.
 */

const DECLARED = new Map();

/** Declares a confidential HR file purpose. Called by the owning area; returns the name, so it may be used where the name is. Declaring it again (same area) changes nothing. */
export function declareHrPurpose(purpose, { area, uploadBy = ['hrms.manage'], tightQuota = false } = {}) {
  if (!/^hr\.[a-z][a-z_]{1,30}$/.test(String(purpose))) throw new Error(`An HR file purpose is "hr." and lower-case words, not "${purpose}"`);
  if (!area) throw new Error(`Say which area owns the file purpose ${purpose}`);
  const had = DECLARED.get(purpose);
  if (had && had.area !== area) throw new Error(`The file purpose ${purpose} is already declared by ${had.area}`);
  DECLARED.set(purpose, Object.freeze({ purpose, area, uploadBy: Object.freeze([...uploadBy]), tightQuota: Boolean(tightQuota) }));
  return purpose;
}

/** Every declared purpose, with its owner and its upload rule. */
export const hrPurposes = () => [...DECLARED.values()];
export const hrPurposeInfo = (purpose) => DECLARED.get(String(purpose ?? '')) || null;
/** The permissions of which one lets a person upload with this purpose: its owner's choice, else HR's alone (a purpose nobody declared is closed). */
export const hrUploadPerms = (purpose) => hrPurposeInfo(purpose)?.uploadBy || ['hrms.manage'];
/** Is this a purpose whose uploads are held to the tight limits? */
export const isTightQuotaPurpose = (purpose) => Boolean(hrPurposeInfo(purpose)?.tightQuota);
