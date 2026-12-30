import { test } from 'node:test';
import assert from 'node:assert/strict';
import { competenceMonth } from './card-competence.js';

test('card purchase counts in invoice due month', () => {
  const inter = { type: 'CREDIT', closingDay: 31, dueDay: 7 };
  assert.equal(competenceMonth(new Date(Date.UTC(2026, 11, 29)), inter), '2027-01');
  assert.equal(competenceMonth(new Date(Date.UTC(2026, 11, 31)), inter), '2027-02');
  assert.equal(competenceMonth(new Date(Date.UTC(2027, 0, 2)), { type: 'CHECKING' }), '2027-01');
});
