import mongoose from 'mongoose';
import { applyCommon } from '../../models/plugins.js';

const { Schema, model } = mongoose;
const { ObjectId } = Schema.Types;

/**
 * Partner prices (docs/CHANNEL_NETWORK_PLAN.md H1; the brief's 6.3). A price list belongs to a seller:
 * the company (ownerId null) or a distributor, for its own dealers. It is for a kind of buyer
 * (distributors, or dealers buying from that seller) or for one partner; standard, or a campaign
 * between two dates. Each line prices one product (a price, or a discount off the list price) or
 * gives a discount for a brand or a category, with quantity slabs. Money is integer paise.
 */
export const AUDIENCES = ['distributors', 'dealers', 'partner'];
export const LIST_KINDS = ['standard', 'campaign'];
export const TARGETS = ['product', 'brand', 'category'];

const slabSchema = new Schema({
  minQty: { type: Number, required: true, min: 2 },
  price: { type: Number, default: null, min: 0 },
  discountPct: { type: Number, default: null, min: 0, max: 100 },
}, { _id: false });

const lineSchema = new Schema({
  target: { type: String, enum: TARGETS, required: true },
  productId: { type: ObjectId, ref: 'Product', default: null },
  name: String, // the product's name when the line was saved
  brand: { type: String, trim: true, maxlength: 80 },
  category: { type: String, trim: true, maxlength: 80 },
  price: { type: Number, default: null, min: 0 }, // per unit, before GST (a product line only)
  discountPct: { type: Number, default: null, min: 0, max: 100 }, // off the product's list price
  slabs: { type: [slabSchema], default: [] },
}, { _id: false });

const priceListSchema = new Schema({
  name: { type: String, required: true, trim: true, maxlength: 120 },
  ownerId: { type: ObjectId, ref: 'TradePartner', default: null }, // null: the company's; else the distributor's
  audience: { type: String, enum: AUDIENCES, required: true },
  partnerId: { type: ObjectId, ref: 'TradePartner', default: null }, // audience 'partner'
  kind: { type: String, enum: LIST_KINDS, default: 'standard' },
  from: { type: String, match: /^\d{4}-\d{2}-\d{2}$/, default: null }, // a campaign's first and last day
  to: { type: String, match: /^\d{4}-\d{2}-\d{2}$/, default: null },
  active: { type: Boolean, default: true },
  note: { type: String, trim: true, maxlength: 500 },
  lines: { type: [lineSchema], default: [] },
  createdBy: { type: ObjectId, ref: 'User' },
  createdByName: String,
  updatedByName: String,
}, { timestamps: true });
applyCommon(priceListSchema, { soft: false });
priceListSchema.index({ tenantId: 1, ownerId: 1, active: 1 });
priceListSchema.index({ tenantId: 1, partnerId: 1 });
export const PriceList = model('PriceList', priceListSchema);
