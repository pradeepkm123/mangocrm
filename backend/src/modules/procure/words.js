/**
 * How the procure texts write an amount and a day, the same everywhere (the order's journey, what the
 * three-way match says does not agree): the sheets show "₹236.00" and "31 Dec 2026".
 */

/** Paise as rupees: whole rupees without decimals ("₹236"), otherwise with two ("₹500.60"). */
export const rupees = (p) => {
  const n = p || 0;
  const whole = n % 100 === 0;
  return `₹${(n / 100).toLocaleString('en-IN', { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2 })}`;
};

/** A YYYY-MM-DD day as "31 Dec 2026" (the day itself, whatever the server's time zone). */
export const dayText = (ymd) => (ymd ? new Date(`${ymd}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '');
