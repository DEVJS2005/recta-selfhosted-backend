import { test } from 'node:test';
import assert from 'node:assert/strict';
import { money, MAX_MONEY_ABS, roundMoney } from './money.js';

test('ordinary amounts and numeric strings pass', () => {
  assert.equal(money().parse(12.5), 12.5);
  assert.equal(money().parse('-40.10'), -40.1);
  assert.equal(money().parse(MAX_MONEY_ABS), MAX_MONEY_ABS);
});

test('infinite, NaN and oversized amounts are rejected', () => {
  for (const bad of [Infinity, -Infinity, '1e999', 'abc', MAX_MONEY_ABS * 10, -MAX_MONEY_ABS * 10]) {
    assert.equal(money().safeParse(bad).success, false, String(bad));
  }
});

test('roundMoney kills float noise in card totals', () => {
  assert.equal(roundMoney(1936.8899999999999), 1936.89);
  assert.equal(roundMoney(0.1 + 0.2), 0.3);
  assert.equal(roundMoney(-10.005), -10);
  assert.equal(roundMoney(70), 70);
});
