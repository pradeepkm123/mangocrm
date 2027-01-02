import PDFDocument from 'pdfkit';
import { collect, printable } from './pdf-kit.js';
import { drawLedgerTally } from './pdf-ledger-tally.js';
import { drawLedgerAccount } from './pdf-ledger-account.js';

/**
 * The ledger as a PDF: one LedgerSheet (design B.3, made by the server) drawn in the style it carries,
 *   'tally'   = the two-sided "Ledger Account" of a distributor's or a dealer's account (pdf-ledger-tally.js),
 *   'account' = the boxed "Account Ledger" of a vendor's account (pdf-ledger-account.js).
 * The PDF adds nothing up and formats nothing: every string and amount is in the sheet. Built-in Helvetica draws only Windows-1252, so
 * a name in Tamil or Hindi prints as "?" (the screen shows it as typed).
 *
 *   ledgerPdf(sheet) -> Promise<Buffer>
 *   ledgerFileName(sheet) -> a name made of letters, digits, "_" and "-" only, without ".pdf" (sendPdf adds it)
 *
 * The builder of the sheet caps it at 5,000 entries; this file draws any number (a sheet of 5,000 rows is about 90 pages).
 */

const DRAW = { tally: drawLedgerTally, account: drawLedgerAccount };

export async function ledgerPdf(sheet) {
  const draw = DRAW[sheet?.style];
  if (!draw) throw new Error('This ledger has no known layout.');
  const doc = new PDFDocument({
    size: 'A4',
    margin: 0,
    info: { Title: printable(`${sheet.title} - ${sheet.party?.name ?? ''}`).slice(0, 200), Author: printable(sheet.owner?.name ?? '').slice(0, 200) },
  });
  try {
    draw(doc, sheet);
  } catch (e) {
    doc.end();
    throw e;
  }
  return collect(doc);
}

const part = (s) => String(s ?? '').replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');

/** "Ledger-Account-<party>-<from>-to-<to>" (the title first, the party's name in ASCII only, the days as yyyy-mm-dd). */
export function ledgerFileName(sheet) {
  const title = sheet?.style === 'account' ? 'Account-Ledger' : 'Ledger-Account';
  const days = sheet?.period?.from ? `${sheet.period.from}-to-${sheet.period.to}` : sheet?.period?.to ? `up-to-${sheet.period.to}` : '';
  return [title, part(sheet?.party?.name).slice(0, 40), part(days)].filter(Boolean).join('-').replace(/-{2,}/g, '-');
}
