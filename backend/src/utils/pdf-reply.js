/**
 * The reply of every PDF route of the supplier-format invoice and the ledgers (modules/invoice-sheets, vendor-invoices,
 * partner-invoices, ledger-sheets): the same headers everywhere, in one place.
 *
 * - `Content-Type: application/pdf`
 * - `Content-Disposition`: `inline` (opened in a tab) or `attachment` (downloaded) with a file name cut down to letters, digits,
 *   `_` and `-` (a document number such as "INV/2026-27/0001" becomes "INV-2026-27-0001.pdf"; a name with nothing left is "document.pdf")
 * - `Cache-Control: private, no-store`: a tax invoice or a ledger is never kept by a shared cache
 */

/** The file name part of a PDF reply: only `[A-Za-z0-9_-]`, never empty, at most 80 characters. */
export function pdfFileName(name) {
  const base = String(name ?? '').replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
  return `${base || 'document'}.pdf`;
}

/**
 * Sends a finished PDF.
 * @param {import('express').Response} res
 * @param {Buffer} buffer the whole PDF
 * @param {string} name a title such as the document number (reduced to a safe file name here)
 * @param {{ download?: boolean }} [opts] `download: true` sends it as an attachment (the Download button), else inline (Print, View)
 */
export function sendPdf(res, buffer, name, { download = false } = {}) {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `${download ? 'attachment' : 'inline'}; filename="${pdfFileName(name)}"`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(buffer);
}
