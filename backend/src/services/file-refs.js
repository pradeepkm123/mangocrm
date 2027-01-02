import mongoose from 'mongoose';
import { logger } from '../utils/logger.js';

/**
 * Who holds a stored file: the registry the clean-up (services/file-cleanup.js) asks before it removes any bytes.
 *
 * A file is "claimed" when some record of the company lists its id. The clean-up must never remove a file a record still lists, and a
 * fixed list of model names would go stale the day a module adds a field, so the answer comes from two places that fill themselves:
 *   1. Every path of every model that is DECLARED as a reference to FileObject (`{ type: ObjectId, ref: 'FileObject' }`, also inside
 *      arrays and sub-documents): found by reading the schemas, so a module that declares its field is covered without doing anything else.
 *   2. Holders a module registers itself with `registerFileHolder(name, find)`, for the places a schema cannot show: a value kept inside a
 *      free-form object (a company's settings hold the price list's file id as text). `find(tenantId, ids)` answers with the ids of
 *      `ids` that the module's records still hold (as strings or ObjectIds).
 * tests/file-cleanup.test.js fails when a model has an ObjectId path named like a file that is neither declared nor registered, so a
 * forgotten field is found by the test suite and not by a customer whose photo disappeared.
 */

const holders = new Map();

/** A module says where else it keeps file ids. `find(tenantId, ids)` → the ids (string or ObjectId) out of `ids` that it still holds. */
export function registerFileHolder(name, find) {
  if (typeof name !== 'string' || typeof find !== 'function') throw new Error('registerFileHolder(name, find)');
  holders.set(name, find);
}
export const registeredFileHolders = () => [...holders.keys()];

const isFileRef = (options) => options?.ref === 'FileObject' || options?.ref?.modelName === 'FileObject';

function walk(schema, prefix, out, seen) {
  if (seen.has(schema)) return;
  seen.add(schema);
  for (const [path, type] of Object.entries(schema.paths)) {
    const element = type.embeddedSchemaType || type.caster;
    if (isFileRef(type.options) || isFileRef(element?.options)) out.push(`${prefix}${path}`);
    const child = type.schema || element?.schema;
    if (child) walk(child, `${prefix}${path}.`, out, seen);
  }
}

/** Every [model name, path] declared as a reference to FileObject, read from the schemas of the models loaded now. */
export function declaredFilePaths() {
  const out = [];
  for (const [name, model] of Object.entries(mongoose.models)) {
    if (name === 'FileObject') continue;
    const paths = [];
    walk(model.schema, '', paths, new Set());
    for (const path of paths) out.push([name, path]);
  }
  return out;
}

const key = (v) => String(v?._id ?? v);

/**
 * Of `ids`, the ones some record of the company still holds (a Set of strings). Records in the recycle bin count: they can come back.
 * A holder that fails makes the whole answer fail: the clean-up then removes nothing, never "nothing is held".
 */
export async function heldFileIds(tenantId, ids) {
  const wanted = new Set(ids.map(key));
  const held = new Set();
  if (!wanted.size) return held;
  const list = ids.map((i) => new mongoose.Types.ObjectId(key(i)));
  const note = (found) => { for (const v of found || []) if (wanted.has(key(v))) held.add(key(v)); };
  const tasks = declaredFilePaths().map(([name, path]) => async () => {
    const model = mongoose.models[name];
    if (!model.schema.path('tenantId')) return;
    // `distinct` sees recycle-bin rows too, and the filter names the company, so no request context is needed.
    note(await model.distinct(path, { tenantId, [path]: { $in: list } }));
  });
  for (const [name, find] of holders) tasks.push(async () => note(await find(tenantId, list).catch((err) => { logger.error({ err, holder: name }, 'a file holder failed'); throw err; })));
  // A few at a time: each is one query on one collection, and a company's run is not in a hurry.
  for (let i = 0; i < tasks.length; i += 8) await Promise.all(tasks.slice(i, i + 8).map((t) => t()));
  return held;
}

// A company's settings are free-form objects (models/platform.js Setting.value): the price list keeps its file id there, the billing
// settings their logo, signature and seal, and a module added tomorrow may keep another. Read as text, so no module has to be listed.
registerFileHolder('Setting values', async (tenantId, ids) => {
  const rows = await mongoose.models.Setting.find({ tenantId }).select('value').lean();
  const text = rows.map((r) => JSON.stringify(r.value ?? {})).join('\n');
  return ids.filter((id) => text.includes(key(id)));
});
