import { calendarDay, calendarParts, invoiceDueDate, invoiceMonthOf } from './calendar-range.js';

export interface CardTerms { type?: string | null; closingDay?: number | null; dueDay?: number | null }

/** Cash competence of a card purchase: the invoice due date, not purchase/closing date. */
export function cardCompetenceDate(date: Date, card?: CardTerms | null): Date {
  if (!card || card.type !== 'CREDIT' || !card.dueDay) return date;
  return invoiceDueDate(invoiceMonthOf(date, card.closingDay), card.closingDay, card.dueDay) ?? date;
}
export function competenceMonth(date: Date, card?: CardTerms | null): string {
  const d = cardCompetenceDate(date, card); const p = calendarParts(d);
  return `${p.year}-${String(p.month).padStart(2, '0')}`;
}
export function inCompetenceMonth(date: Date, month: string, card?: CardTerms | null): boolean {
  return competenceMonth(date, card) === month;
}
/** Wide purchase-date window that can contain a competence month (invoice lag). */
export function competenceQueryRange(month: string) {
  const [y, m] = month.split('-').map(Number);
  return { gte: calendarDay(y!, m! - 3, 1), lt: calendarDay(y!, m! + 1, 1) };
}
