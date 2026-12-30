/**
 * Helpers for custom categories.
 * categoryName in Transaction/Budget/Recurring: enum value (e.g. FOOD) or "CUSTOM:<uuid>"
 */

export const CUSTOM_CATEGORY_PREFIX = 'CUSTOM:';

export function isCustomCategoryName(categoryName: string): boolean {
  return typeof categoryName === 'string' && categoryName.startsWith(CUSTOM_CATEGORY_PREFIX);
}

export function toCustomCategoryId(categoryName: string): string | null {
  if (!isCustomCategoryName(categoryName)) return null;
  return categoryName.slice(CUSTOM_CATEGORY_PREFIX.length);
}

export function toCustomCategoryName(categoryId: string): string {
  return `${CUSTOM_CATEGORY_PREFIX}${categoryId}`;
}

/**
 * Balance-adjustment ("zerar saldo") categories.
 *
 * The "zero balance" button records an ordinary paid INCOME/EXPENSE transaction in a
 * custom category named "Zerar saldo" so the account balance lands on zero. That entry
 * is an accounting adjustment, not real income or spending: it must keep moving the
 * account balance and stay visible in the transaction list, but it must not feed
 * insights, alerts, plans or any income/expense statistic (it otherwise shows up as a
 * huge "unusual purchase" and distorts averages, pace, budgets and charts).
 *
 * Identification is by the custom category's name only, normalised for case, accents
 * and spacing/punctuation — never by description alone, so a real purchase described
 * "Zerar saldo" in another category still counts. Both category types match (the
 * adjustment is an expense when zeroing a positive balance, income when zeroing a
 * negative one), and a household may have one of each.
 */
export function normalizeCategoryName(name: string | null | undefined): string {
  return (name ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function isZeroBalanceCategoryName(name: string | null | undefined): boolean {
  return normalizeCategoryName(name) === 'zerar saldo';
}

/** `CUSTOM:<uuid>` names of the household's zero-balance categories (either type). */
export function zeroBalanceCategoryNames(
  categories: Array<{ id: string; name: string }>
): Set<string> {
  return new Set(
    categories.filter((c) => isZeroBalanceCategoryName(c.name)).map((c) => toCustomCategoryName(c.id))
  );
}

/** Whether a row carrying `categoryName` is a balance adjustment, given the set above. */
export function isZeroBalanceAdjustment(
  categoryName: string | null | undefined,
  zeroBalanceNames: Set<string>
): boolean {
  return !!categoryName && zeroBalanceNames.has(categoryName);
}

/** Rows without balance adjustments: the input of every income/expense statistic. */
export function excludeZeroBalanceAdjustments<T extends { categoryName?: string | null }>(
  rows: T[],
  zeroBalanceNames: Set<string>
): T[] {
  if (zeroBalanceNames.size === 0) return rows;
  return rows.filter((r) => !isZeroBalanceAdjustment(r.categoryName, zeroBalanceNames));
}
