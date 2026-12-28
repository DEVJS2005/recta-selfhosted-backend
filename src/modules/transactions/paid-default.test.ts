import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultPaid } from './transactions.service.js';

test('card purchase without paid starts unpaid', () => {
  assert.equal(defaultPaid(undefined, 'CREDIT'), false);
});

test('non-card transaction without paid starts paid', () => {
  assert.equal(defaultPaid(undefined, 'CHECKING'), true);
  assert.equal(defaultPaid(undefined, undefined), true);
});

test('explicit paid is respected', () => {
  assert.equal(defaultPaid(true, 'CREDIT'), true);
  assert.equal(defaultPaid(false, 'CHECKING'), false);
});
