import { z } from 'zod';

/**
 * Largest absolute money value accepted from a client. Columns are Decimal(15, 2) (up to
 * 9,999,999,999,999.99); capping single inputs two orders of magnitude lower leaves room for
 * balances that sum many of them.
 */
export const MAX_MONEY_ABS = 99_999_999_999.99;

/**
 * A money amount from a request: finite and within MAX_MONEY_ABS, so `Infinity`, `1e999` or a
 * value that overflows the column is a 400 instead of a database error (500).
 */
export function money() {
  return z.coerce.number().finite().min(-MAX_MONEY_ABS).max(MAX_MONEY_ABS);
}

/**
 * Round a money sum to cents. Amounts are Decimal(15, 2) in the database, but sums done in
 * JS numbers leak binary float noise (1936.8899999999999 instead of 1936.89, fdbk), so every
 * total that leaves the API goes through here.
 */
export function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}
