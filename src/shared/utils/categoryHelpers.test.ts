import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  excludeZeroBalanceAdjustments,
  isZeroBalanceCategoryName,
  normalizeCategoryName,
  zeroBalanceCategoryNames,
} from './categoryHelpers.js';

test('zero-balance category name matches across case, accents and spacing', () => {
  for (const name of [
    'Zerar saldo',
    'ZERAR SALDO',
    '  zerar   saldo  ',
    'Zerar sáldo',
    'zerar-saldo',
    'Zerar_saldo',
  ]) {
    assert.equal(isZeroBalanceCategoryName(name), true, name);
  }
  for (const name of ['Zerar saldos', 'Saldo', 'Zerar', 'Ajuste de saldo', '', null, undefined]) {
    assert.equal(isZeroBalanceCategoryName(name), false, String(name));
  }
  assert.equal(normalizeCategoryName('  Zérar   SÁLDO '), 'zerar saldo');
});

test('both category types match; exclusion is by category, never by description', () => {
  const zero = zeroBalanceCategoryNames([
    { id: 'exp', name: 'Zerar saldo' },
    { id: 'inc', name: 'ZERAR SÁLDO' },
    { id: 'food', name: 'Mercado' },
  ]);
  assert.deepEqual([...zero].sort(), ['CUSTOM:exp', 'CUSTOM:inc']);

  const rows = [
    { categoryName: 'CUSTOM:exp', description: 'Zerar saldo', amount: 1256.82 },
    { categoryName: 'CUSTOM:inc', description: 'Zerar saldo', amount: 300 },
    // A real purchase that merely shares the description still counts.
    { categoryName: 'RESTAURANT', description: 'Zerar saldo', amount: 1200 },
    { categoryName: null, description: 'Sem categoria', amount: 10 },
  ];
  assert.deepEqual(
    excludeZeroBalanceAdjustments(rows, zero).map((r) => r.amount),
    [1200, 10]
  );
  // No adjustment category in the household: rows pass through untouched.
  assert.equal(excludeZeroBalanceAdjustments(rows, new Set()), rows);
});
