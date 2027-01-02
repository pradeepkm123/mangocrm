import { BillingDoc } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { findScoped } from '../../services/helpers.js';
import { SHEET_TYPES, SHEET_TYPES_MESSAGE, sheetFromBillingDoc } from '../billing-plus/invoice-sheet-doc.js';
import { forBrowser } from '../billing-plus/invoice-sheet-images.js';
import { SheetMismatch, sheetFailure } from '../billing-plus/invoice-sheet.js';

/**
 * The supplier-format sheet of one of the company's own documents, for a staff browser: the same sheet the PDF draws.
 * A purchase bill is not a BillingDoc, so it is a 404; a quotation or a pro forma has no such format (409).
 * A sheet whose amounts do not add up is never sent: 500 with the detail in the log.
 */
export async function docSheet(ctx, id) {
  let doc;
  try {
    doc = await findScoped(BillingDoc, ctx, id);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) throw ApiError.notFound('Document not found');
    throw err;
  }
  if (!SHEET_TYPES.includes(doc.type)) throw ApiError.conflict(SHEET_TYPES_MESSAGE);
  try {
    return await forBrowser(await sheetFromBillingDoc(ctx, doc), ctx);
  } catch (err) {
    if (err instanceof SheetMismatch) throw sheetFailure(err, { docId: String(doc._id) });
    throw err;
  }
}
