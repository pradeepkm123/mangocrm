// Amounts in words, Indian system (lakh, crore). Amounts are in paise.

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
const two = (n) => (n < 20 ? ONES[n] : `${TENS[Math.floor(n / 10)]}${n % 10 ? ` ${ONES[n % 10]}` : ''}`);
const three = (n) => `${n >= 100 ? `${ONES[Math.floor(n / 100)]} Hundred${n % 100 ? ' ' : ''}` : ''}${n % 100 ? two(n % 100) : ''}`;

/** A count of crores in words: up to 999 as before ("One Hundred Crore"), beyond that "Ten Thousand Crore" (the scale has no name past it here). */
const croreCount = (n) => (n < 1000 ? three(n) : `${croreCount(Math.floor(n / 1000))} Thousand${n % 1000 ? ` ${three(n % 1000)}` : ''}`);

/** Whole rupees in words: 5900000 paise → "Fifty Nine Thousand"; 0 → "Zero". */
function rupeeWords(paise) {
  let n = Math.floor(Math.abs(paise || 0) / 100);
  if (!n) return 'Zero';
  const parts = [];
  const crore = Math.floor(n / 1e7); n %= 1e7;
  const lakh = Math.floor(n / 1e5); n %= 1e5;
  const thousand = Math.floor(n / 1e3); n %= 1e3;
  if (crore) parts.push(`${croreCount(crore)} Crore`);
  if (lakh) parts.push(`${two(lakh)} Lakh`);
  if (thousand) parts.push(`${two(thousand)} Thousand`);
  if (n) parts.push(three(n));
  return parts.join(' ');
}

/** "Rupees One Lakh Twenty Thousand Only" (paise left out). */
export function rupeesInWords(paise) {
  return `Rupees ${rupeeWords(paise)} Only`;
}

/** Rupees and paise: "Fifty Nine Thousand", "Fifty Nine Thousand and Twenty Paise". */
export function amountWords(paise) {
  const p = Math.abs(Math.round(paise || 0)) % 100;
  return p ? `${rupeeWords(paise)} and ${two(p)} Paise` : rupeeWords(paise);
}

/** The tax-invoice style: "INR Fifty Nine Thousand Only". */
export const inrWords = (paise) => `INR ${amountWords(paise)} Only`;

/**
 * The price sheet's style (quotations and proformas), with "and" before the last two digits as in speech and on cheques:
 * 38881000 paise → "Three Lakh Eighty Eight Thousand Eight Hundred and Ten"; 10500 → "One Hundred and Five"; 1000000 → "Ten Thousand"; 10005 → "One Hundred and Five Paise".
 * Every other amount in words (amountWords, inrWords) stays as it was.
 */
export function priceSheetWords(paise) {
  const rupees = Math.floor(Math.abs(paise || 0) / 100);
  const low = rupees % 100;
  const high = rupees - low;
  const p = Math.abs(Math.round(paise || 0)) % 100;
  const words = high && low ? `${rupeeWords(high * 100)} and ${two(low)}` : rupeeWords(rupees * 100);
  return p ? `${words} and ${two(p)} Paise` : words;
}
