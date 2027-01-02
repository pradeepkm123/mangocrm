/**
 * The catalogue a distributor or dealer browses like a product app: shelves of series inside a category,
 * a product's page (pictures, selling points, specifications, description, manuals, accessories,
 * installation documents, favourite, a link to share) and the page that link opens for anyone. The shared
 * page carries no price, stock, reward point or partner: only what describes the product.
 */
import { FileObject, Product } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { sign, safeEqual } from '../../utils/crypto.js';
import { signedUrl } from '../../utils/fileUrl.js';
import { asCompany } from '../../utils/tenantContext.js';
import { ProductFavourite } from './model.js';
import { me } from './common.js';
import { catalogItems, catalogFilter, FIELDS } from './portal.js';

const SHELF = 10; // products on one series' shelf; its "See all" shows the rest
const ON_SALE = { active: true, kind: { $ne: 'service' } };

/** The name a product is shelved under: its series, else its brand. */
export const seriesOf = (x) => x.series || x.brand || 'Other';

export async function shelves(ctx, q) {
  const p = me(ctx, 'distributor', 'dealer');
  const rows = await Product.find(catalogFilter(ctx, q)).sort({ name: 1 }).limit(5000).select(`${FIELDS}`).lean();
  const groups = new Map();
  for (const x of rows) {
    const key = seriesOf(x);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(x);
  }
  const shown = [...groups.entries()].sort(([a], [b]) => (a === 'Other') - (b === 'Other') || a.localeCompare(b)).slice(0, 30);
  const items = await catalogItems(ctx, p, shown.flatMap(([, list]) => list.slice(0, SHELF)));
  const byId = new Map(items.map((i) => [i.id, i]));
  const all = await Product.find({ tenantId: ctx.tenantId, ...ON_SALE }).select('category').limit(5000).lean();
  return {
    categories: [...new Set(all.map((x) => x.category).filter(Boolean))].sort((a, b) => a.localeCompare(b)),
    shelves: shown.map(([series, list]) => ({ series, total: list.length, items: list.slice(0, SHELF).map((x) => byId.get(String(x._id))) })),
  };
}

const docs = (list, names) => (list || []).filter((d) => names.has(String(d.fileId))).map((d) => ({ name: d.name || names.get(String(d.fileId)), url: signedUrl(d.fileId) }));

/** What describes a product, for its page and for the shared one. Read as the company: the files were put on the product by its staff. */
async function describe(row) {
  const ids = [...(row.manuals || []), ...(row.installDocs || [])].map((d) => d.fileId);
  const files = ids.length ? await asCompany(() => FileObject.find({ tenantId: row.tenantId, _id: { $in: ids } }).select('name').lean()) : [];
  const names = new Map(files.map((f) => [String(f._id), f.name]));
  return {
    series: row.series || '',
    photos: [row.photoId, ...(row.photoIds || [])].filter(Boolean).map((id) => signedUrl(id)),
    sellingPoints: row.sellingPoints || '',
    description: row.description || '',
    specs: (row.specs || []).map((s) => ({ group: s.group || '', name: s.name, value: s.value })),
    manuals: docs(row.manuals, names),
    installDocs: docs(row.installDocs, names),
  };
}
const PAGE = `${FIELDS} tenantId description specs series photoIds sellingPoints manuals installDocs accessoryIds`;
const shareToken = (id) => `${id}.${sign(`product-share.${id}`)}`;

/** One product's page, with the one before and after it in its category. */
export async function productPage(ctx, id) {
  const p = me(ctx, 'distributor', 'dealer');
  const row = await Product.findOne({ tenantId: ctx.tenantId, _id: assertId(id), ...ON_SALE }).select(PAGE).lean();
  if (!row) throw ApiError.notFound('Product not found');
  const accessories = row.accessoryIds?.length ? await Product.find({ tenantId: ctx.tenantId, _id: { $in: row.accessoryIds }, ...ON_SALE }).sort({ name: 1 }).select(FIELDS).lean() : [];
  const same = { tenantId: ctx.tenantId, ...ON_SALE, ...(row.category ? { category: row.category } : {}) };
  const neighbour = async (op, dir) => {
    const x = await Product.findOne({ ...same, $or: [{ name: { [op]: row.name } }, { name: row.name, _id: { [op]: row._id } }] }).sort({ name: dir, _id: dir }).select('_id').lean();
    return x ? String(x._id) : null;
  };
  const [items, about, previousId, nextId, favourite, favourites] = await Promise.all([
    catalogItems(ctx, p, [row, ...accessories]),
    describe(row),
    neighbour('$lt', -1),
    neighbour('$gt', 1),
    ProductFavourite.exists({ tenantId: ctx.tenantId, partnerId: p.id, productId: row._id }),
    // How many partners marked it: a number only, never who.
    asCompany(() => ProductFavourite.countDocuments({ tenantId: ctx.tenantId, productId: row._id })),
  ]);
  const [item, ...extra] = items;
  return { ...item, ...about, accessories: extra, previousId, nextId, favourite: Boolean(favourite), favourites, share: shareToken(String(row._id)) };
}

export async function setFavourite(ctx, id, on) {
  const p = me(ctx, 'distributor', 'dealer');
  const row = await Product.findOne({ tenantId: ctx.tenantId, _id: assertId(id), ...ON_SALE }).select('_id').lean();
  if (!row) throw ApiError.notFound('Product not found');
  const key = { tenantId: ctx.tenantId, partnerId: p.id, productId: row._id };
  if (!on) await ProductFavourite.deleteOne(key);
  else if (!(await ProductFavourite.exists(key))) {
    await ProductFavourite.create(key).catch((e) => { if (e?.code !== 11000) throw e; }); // pressed twice at once
  }
  return { favourite: on, favourites: await asCompany(() => ProductFavourite.countDocuments({ tenantId: ctx.tenantId, productId: row._id })) };
}

/** The shared page: anyone with the link, while the product is on sale. */
export async function sharedProduct(token) {
  const [id, sig] = String(token || '').split('.');
  if (!/^[a-f\d]{24}$/.test(id || '') || !safeEqual(sig || '', sign(`product-share.${id}`))) throw ApiError.notFound('This link is not valid');
  const row = await Product.findOne({ _id: id, ...ON_SALE }).setOptions({ crossTenant: true }).select(PAGE).lean();
  if (!row) throw ApiError.notFound('This product is no longer available');
  return { name: row.name, brand: row.brand || '', sku: row.sku || '', category: row.category || '', ...(await describe(row)) };
}
