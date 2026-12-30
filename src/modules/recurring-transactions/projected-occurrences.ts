import { TransactionType } from '../../shared/enums/index.js';
import type { CalendarRange } from '../../shared/utils/calendar-range.js';
import { getRecurringProjections } from './recurring-projections.js';

export type ProjectedOccurrence = Awaited<ReturnType<typeof getRecurringProjections>>[number];

export interface ExistingOccurrence {
  date: Date;
  type: string;
  amount: { toNumber: () => number } | number;
  accountId: string | null;
  categoryName: string | null;
  description: string | null;
  recurringTransactionId: string | null;
}

const DAY = 24 * 60 * 60 * 1000;
const amountOf = (v: ExistingOccurrence['amount']) => typeof v === 'number' ? v : v.toNumber();
const dayOf = (d: Date) => d.toISOString().slice(0, 10);
/**
 * Descriptions compare exact after trim/case, except a trailing installment
 * counter: a manual launch "Financiamento Caixa 2/420" is the occurrence of the
 * rule "Financiamento Caixa". Only the counter at the very end is dropped
 * (" 2/420", " (2/420)", " - 2/420"); the rest must still match exactly, so a
 * different purchase in the same category never claims the rule.
 */
export const normDescription = (s: string | null | undefined) =>
  (s ?? '')
    .trim()
    .toLocaleLowerCase('pt-BR')
    .replace(/(?:\s+\(\d+\s*\/\s*\d+\)|\s+[-–—]\s*\d+\s*\/\s*\d+|\s+\d+\s*\/\s*\d+)$/, '')
    .trim();

/**
 * Whether an actual entry can be the materialization of a projected occurrence, by
 * date alone. The entry is rarely dated the projected day: a January salary launched
 * by hand on the 27th is the occurrence projected for the 1st, and a card recurrence
 * projected on the purchase day may be launched on the invoice due day weeks later.
 * So a monthly/yearly occurrence matches an entry in its calendar month, or up to
 * 31 days after it (the due-date launch) — but never an entry from before its month,
 * so last month's manual salary cannot swallow next month's projection. Shorter
 * frequencies keep a window under half their period, so neighbouring occurrences
 * stay distinct. Matching is one-to-one (see withoutMaterialized): one entry
 * materializes at most one occurrence.
 */
function inOccurrenceWindow(p: ProjectedOccurrence, t: ExistingOccurrence): boolean {
  const actualDay = dayOf(t.date);
  const diffDays = Math.round(
    (Date.parse(`${actualDay}T00:00:00Z`) - Date.parse(`${p.date}T00:00:00Z`)) / DAY
  );
  switch (p.frequency) {
    case 'DAILY':
      return diffDays === 0;
    case 'WEEKLY':
      return Math.abs(diffDays) <= 3;
    case 'BIWEEKLY':
      return Math.abs(diffDays) <= 7;
    default: // MONTHLY, YEARLY
      return actualDay.slice(0, 7) === p.date.slice(0, 7) || (diffDays > 0 && diffDays <= 31);
  }
}

/**
 * Amounts of a rule and its manual launch drift a little (a salary's discounts, a
 * bill's cents): exact equality left the January salary projected beside its manual
 * launch. Within 2% (or R$2 on small rules) with the same account, type, category
 * and description it is the same occurrence; further apart it is another entry.
 */
function amountMatches(projectedAmount: number, actualAmount: number): boolean {
  const diff = Math.abs(Math.abs(actualAmount) - Math.abs(projectedAmount));
  return diff <= Math.max(2, Math.abs(projectedAmount) * 0.02);
}

function materializes(p: ProjectedOccurrence, t: ExistingOccurrence): boolean {
  if (!inOccurrenceWindow(p, t)) return false;
  if (t.recurringTransactionId === p.recurringTransactionId) return true;
  const description = normDescription(p.description);
  return (
    description !== '' &&
    normDescription(t.description) === description &&
    t.accountId === p.accountId &&
    t.type === p.type &&
    t.categoryName === p.categoryName &&
    amountMatches(p.amount, amountOf(t.amount))
  );
}

/** Remove projections already materialized (linked, or a manual entry for the same occurrence). */
export function withoutMaterialized(
  projected: ProjectedOccurrence[],
  existing: ExistingOccurrence[],
): ProjectedOccurrence[] {
  const used = new Set<number>();
  const materialized = new Set<ProjectedOccurrence>();
  // Exact-day matches first, then the wider window: with one manual entry and two
  // neighbouring occurrences, the entry belongs to the occurrence on its own day.
  for (const exactDayOnly of [true, false]) {
    for (const p of projected) {
      if (materialized.has(p)) continue;
      const idx = existing.findIndex(
        (t, i) => !used.has(i) && (!exactDayOnly || dayOf(t.date) === p.date) && materializes(p, t)
      );
      if (idx < 0) continue;
      used.add(idx);
      materialized.add(p);
    }
  }
  return projected.filter((p) => !materialized.has(p));
}

export async function projectedInRange(
  householdId: string,
  range: CalendarRange,
  existing: ExistingOccurrence[],
  accountId?: string,
): Promise<ProjectedOccurrence[]> {
  const from = new Date(range.gte.getTime() + 12 * 60 * 60 * 1000);
  const to = new Date(range.lt.getTime() - DAY + 12 * 60 * 60 * 1000);
  const all = await getRecurringProjections({ householdId, from, to });
  return withoutMaterialized(accountId ? all.filter((p) => p.accountId === accountId) : all, existing);
}

export function summarizeProjected(items: ProjectedOccurrence[]) {
  let income = 0;
  let expense = 0;
  for (const p of items) {
    if (p.type === TransactionType.INCOME) income += Math.abs(p.amount);
    else if (p.type === TransactionType.EXPENSE) expense += Math.abs(p.amount);
  }
  return { income, expense, balance: income - expense, count: items.length };
}
