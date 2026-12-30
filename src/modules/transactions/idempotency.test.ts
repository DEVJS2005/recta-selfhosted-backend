import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  canonicalPayloadJson,
  clientPayloadFingerprint,
  clientPayloadMatches,
  isUniqueViolation,
  withClientId,
} from './idempotency.js';

// The service import pulls in env/prisma; give it a dummy URL first (no connection is made).
process.env.DATABASE_URL ??= 'postgresql://user:pass@localhost:5432/recta_test';
const {
  invoicePaymentClientPayloadFingerprint,
  transactionClientPayloadFingerprint,
} = await import('./transactions.service.js');

const uniqueViolation = Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });

test('creates without lookup when no clientId is given', async () => {
  let lookups = 0;
  const out = await withClientId({
    find: async () => { lookups++; return 'existing'; },
    create: async () => 'created',
  });
  assert.deepEqual(out, { result: 'created', replayed: false });
  assert.equal(lookups, 0);
});

test('returns the existing row without creating when the clientId was seen', async () => {
  let creates = 0;
  const out = await withClientId({
    clientId: 'k',
    find: async () => 'existing',
    create: async () => { creates++; return 'created'; },
  });
  assert.deepEqual(out, { result: 'existing', replayed: true });
  assert.equal(creates, 0);
});

test('creates when the clientId is new', async () => {
  const out = await withClientId({ clientId: 'k', find: async () => null, create: async () => 'created' });
  assert.deepEqual(out, { result: 'created', replayed: false });
});

test('returns the winner when a concurrent request hits the unique constraint', async () => {
  let lookups = 0;
  const out = await withClientId({
    clientId: 'k',
    find: async () => (lookups++ === 0 ? null : 'winner'),
    create: async () => { throw uniqueViolation; },
  });
  assert.deepEqual(out, { result: 'winner', replayed: true });
});

test('rethrows a unique violation that is not about the clientId', async () => {
  await assert.rejects(
    withClientId({ clientId: 'k', find: async () => null, create: async () => { throw uniqueViolation; } }),
    uniqueViolation,
  );
});

test('rethrows other errors', async () => {
  const boom = new Error('boom');
  await assert.rejects(withClientId({ clientId: 'k', find: async () => null, create: async () => { throw boom; } }), boom);
});

test('isUniqueViolation only matches P2002', () => {
  assert.equal(isUniqueViolation(uniqueViolation), true);
  assert.equal(isUniqueViolation({ code: 'P2025' }), false);
  assert.equal(isUniqueViolation(null), false);
});


test('canonical payload json is key-order independent and normalizes dates and -0', () => {
  assert.equal(
    canonicalPayloadJson({ b: 1, a: { d: -0, c: new Date(2026, 11, 30) } }),
    canonicalPayloadJson({ a: { c: new Date(2026, 11, 30, 23, 59), d: 0 }, b: 1 })
  );
});

test('payload fingerprint separates kind, household and payload', () => {
  const base = clientPayloadFingerprint('transaction', 'h1', { amount: 10 });
  assert.equal(base, clientPayloadFingerprint('transaction', 'h1', { amount: 10 }));
  assert.notEqual(base, clientPayloadFingerprint('transfer', 'h1', { amount: 10 }));
  assert.notEqual(base, clientPayloadFingerprint('transaction', 'h2', { amount: 10 }));
  assert.notEqual(base, clientPayloadFingerprint('transaction', 'h1', { amount: 11 }));
  assert.match(base, /^[0-9a-f]{64}$/);
});

test('stored fingerprint matches only the same payload; legacy null stays unverified', () => {
  const expected = clientPayloadFingerprint('transaction', 'h1', { amount: 10 });
  const other = clientPayloadFingerprint('transaction', 'h1', { amount: 11 });
  assert.equal(clientPayloadMatches(expected, expected), true);
  assert.equal(clientPayloadMatches(other, expected), false);
  assert.equal(clientPayloadMatches(null, expected), true);
  assert.equal(clientPayloadMatches(undefined, expected), true);
});

test('transaction fingerprint normalizes representation, not meaning', () => {
  const householdId = '11111111-1111-4111-8111-111111111111';
  const accountId = '22222222-2222-4222-8222-222222222222';
  const base = {
    householdId,
    accountId,
    categoryName: 'FOOD',
    amount: 10.1,
    description: 'Mercado',
    date: new Date(2026, 11, 30),
    paid: true,
    isSplit: false,
  } as never;
  const fingerprint = transactionClientPayloadFingerprint(householdId, base);
  // UUID case, sub-cent float noise and the paid schema default are representation only.
  assert.equal(
    transactionClientPayloadFingerprint(householdId, {
      ...(base as object),
      accountId: accountId.toUpperCase(),
      amount: 10.1000000001,
      paid: undefined,
    } as never),
    fingerprint
  );
  // Amount, description and explicitly sending a type are different payloads.
  assert.notEqual(
    transactionClientPayloadFingerprint(householdId, { ...(base as object), amount: 10.11 } as never),
    fingerprint
  );
  assert.notEqual(
    transactionClientPayloadFingerprint(householdId, { ...(base as object), description: 'Padaria' } as never),
    fingerprint
  );
  assert.notEqual(
    transactionClientPayloadFingerprint(householdId, { ...(base as object), type: 'EXPENSE' } as never),
    fingerprint
  );
});

test('invoice fingerprint keeps omitted amount distinct from an explicit amount', () => {
  const householdId = '11111111-1111-4111-8111-111111111111';
  const cardId = '22222222-2222-4222-8222-222222222222';
  const input = {
    sourceAccountId: '33333333-3333-4333-8333-333333333333',
    month: '2026-12',
  } as never;
  assert.notEqual(
    invoicePaymentClientPayloadFingerprint(householdId, cardId, input),
    invoicePaymentClientPayloadFingerprint(householdId, cardId, { ...(input as object), amount: 100 } as never)
  );
});
