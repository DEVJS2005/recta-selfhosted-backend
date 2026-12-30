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
const norm = (s: string | null | undefined) => (s ?? '').trim().toLocaleLowerCase('pt-BR');

/** Remove projections already materialized (linked, or an identical manual entry). */
export function withoutMaterialized(
  projected: ProjectedOccurrence[],
  existing: ExistingOccurrence[],
): ProjectedOccurrence[] {
  const used = new Set<number>();
  return projected.filter((p) => {
    const idx = existing.findIndex((t, i) => !used.has(i) && dayOf(t.date) === p.date && (
      t.recurringTransactionId === p.recurringTransactionId ||
      (t.accountId === p.accountId && t.type === p.type &&
       Math.abs(Math.abs(amountOf(t.amount)) - Math.abs(p.amount)) < 0.005 &&
       t.categoryName === p.categoryName && norm(t.description) === norm(p.description))
    ));
    if (idx < 0) return true;
    used.add(idx);
    return false;
  });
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
