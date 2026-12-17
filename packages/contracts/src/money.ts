/**
 * All money is stored and transported as integer minor units (paise for INR).
 * Floating point is never used for currency.
 */
export const CURRENCY = 'INR' as const;

export function formatMinor(amountMinor: number, currency: string = CURRENCY): string {
  const major = amountMinor / 100;
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency,
    minimumFractionDigits: amountMinor % 100 === 0 ? 0 : 2,
  }).format(major);
}
