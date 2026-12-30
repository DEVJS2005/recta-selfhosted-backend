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
