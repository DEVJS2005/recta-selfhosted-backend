import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarizeProjected, withoutMaterialized, type ProjectedOccurrence } from './projected-occurrences.js';

const p = (over: Partial<ProjectedOccurrence> = {}): ProjectedOccurrence => ({
  id: 'r1:2027-01-27', projected: true, isNext: true, recurringTransactionId: 'r1',
  date: '2027-01-27', type: 'INCOME' as never, amount: 2483.2, categoryName: 'SALARY',
  description: 'Salário', accountId: 'a1', account: { id: 'a1', name: 'Nubank', type: 'CHECKING' as never, closingDay: null, dueDay: null },
  frequency: 'MONTHLY' as never, ...over,
});

test('projected summary separates income and expense', () => {
  assert.deepEqual(summarizeProjected([p(), p({ type: 'EXPENSE' as never, amount: 99 })]),
    { income: 2483.2, expense: 99, balance: 2384.2, count: 2 });
});

test('materialized linked or identical manual entry is not duplicated', () => {
  const existing = [{ date: new Date('2027-01-27T00:00:00Z'), type: 'INCOME', amount: 2483.2,
    accountId: 'a1', categoryName: 'SALARY', description: 'salário', recurringTransactionId: null }];
  assert.equal(withoutMaterialized([p()], existing).length, 0);
  assert.equal(withoutMaterialized([p({ date: '2027-02-27' })], existing).length, 1);
});

test('manual January salary dedupes the occurrence projected for the 1st, not February', () => {
  // January 2027 as deployed: the salary rule (2483.20) projected on 01/01 beside
  // the manual launch of 2481.32 on 27/01 — different day and amount, same account,
  // category and description. The daily cash flow showed the salary twice.
  const manual = [{ date: new Date('2027-01-27T00:00:00Z'), type: 'INCOME', amount: 2481.32,
    accountId: 'a1', categoryName: 'SALARY', description: 'Salário', recurringTransactionId: null }];
  const january = p({ id: 'r1:2027-01-01', date: '2027-01-01' });
  const february = p({ id: 'r1:2027-02-01', date: '2027-02-01', isNext: false });
  assert.deepEqual(withoutMaterialized([january], manual), []);
  // Next month's projection is a different occurrence: the January launch must not
  // swallow it, and with both projected the launch materializes January only.
  assert.deepEqual(withoutMaterialized([february], manual), [february]);
  assert.deepEqual(withoutMaterialized([january, february], manual), [february]);
});

test('manual match needs the same account, category, description and a close amount', () => {
  const projected = p({ id: 'r1:2027-01-01', date: '2027-01-01' });
  const base = { date: new Date('2027-01-27T00:00:00Z'), type: 'INCOME', amount: 2481.32,
    accountId: 'a1', categoryName: 'SALARY', description: 'Salário', recurringTransactionId: null };
  for (const other of [
    { ...base, accountId: 'a2' },
    { ...base, categoryName: 'OTHER_INCOME' },
    { ...base, description: 'Adiantamento' },
    { ...base, description: null },
    { ...base, amount: 2000 },
    { ...base, type: 'EXPENSE' },
    // Launched before the projected month: December's salary, not January's.
    { ...base, date: new Date('2026-12-27T00:00:00Z') },
  ]) {
    assert.equal(withoutMaterialized([projected], [other]).length, 1, JSON.stringify(other));
  }
});

test('linked entry on another day of the month dedupes; weekly window stays tight', () => {
  const linked = [{ date: new Date('2027-01-27T00:00:00Z'), type: 'INCOME', amount: 999,
    accountId: 'a9', categoryName: 'OTHER_INCOME', description: 'outro', recurringTransactionId: 'r1' }];
  assert.equal(withoutMaterialized([p({ date: '2027-01-01' })], linked).length, 0);

  const weekly = p({ id: 'r1:2027-01-04', date: '2027-01-04', frequency: 'WEEKLY' as never });
  const manualOn = (date: string) => [{ date: new Date(`${date}T00:00:00Z`), type: 'INCOME',
    amount: 2483.2, accountId: 'a1', categoryName: 'SALARY', description: 'Salário',
    recurringTransactionId: null }];
  assert.equal(withoutMaterialized([weekly], manualOn('2027-01-06')).length, 0);
  assert.equal(withoutMaterialized([weekly], manualOn('2027-01-11')).length, 1, 'next week is another occurrence');
});
