import mongoose from 'mongoose';
import { setSecret, setSetting } from '../../services/settings.service.js';
import { KEY, demoDbName } from './connection.js';
import { sampleInventory } from './sample.js';

/**
 * Demo company only: a sample inventory database (made-up products, warehouses and dispatches; see
 * sample.js) on the CRM's own server, connected as the demo's inventory software. Written once; an
 * existing sample is kept. Real companies connect their own inventory database on the Inventory page.
 */
export async function seedInventory({ ctx }) {
  const db = mongoose.connection.getClient().db(demoDbName());
  if (!(await db.collection('products').countDocuments({}))) {
    for (const [name, docs] of Object.entries(sampleInventory(new Date()))) if (docs.length) await db.collection(name).insertMany(docs);
  }
  await setSecret(ctx, KEY, { demo: true });
  await setSetting(ctx, KEY, { demo: true, database: 'Sample inventory', host: null, user: null, savedAt: new Date(), savedBy: ctx.userName || null }, { merge: false });
}
