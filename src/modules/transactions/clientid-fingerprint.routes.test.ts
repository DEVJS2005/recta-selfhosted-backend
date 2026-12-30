import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { dbTest, createFixtureHousehold, testPrisma } from '../../test-support/db.js';

// Local auth mode: the test signs its own token (no Firebase involved).
process.env.AUTH_MODE = 'local';
process.env.AUTH_JWT_SECRET = 'clientid-fingerprint-test-secret-0123456789';

const { buildApp } = await import('../../app.js');
const { signJwt } = await import('../../shared/auth/local-auth.js');

after(async () => {
  if (dbTest.skip) return;
  await (await testPrisma()).$disconnect();
});

test('clientId replay returns the original only for the same payload, otherwise 409', dbTest, async () => {
  const f = await createFixtureHousehold('clientid-fingerprint');
  const prisma = await testPrisma();
  const app = await buildApp();
  try {
    const householdId = f.household.id;
    const account = await prisma.account.create({
      data: {
        householdId,
        name: 'Checking',
        type: 'CHECKING',
        balance: 1000,
        totalBalance: 1000,
        availableBalance: 1000,
      },
    });
    const otherAccount = await prisma.account.create({
      data: {
        householdId,
        name: 'Savings',
        type: 'SAVINGS',
        balance: 0,
        totalBalance: 0,
        availableBalance: 0,
      },
    });
    const token = signJwt(
      { sub: f.user.firebaseUid, email: f.user.email, email_verified: true, tv: f.user.tokenVersion },
      process.env.AUTH_JWT_SECRET as string,
      600
    );
    const headers = { authorization: `Bearer ${token}` };
    const post = (url: string, payload: unknown) =>
      app.inject({ method: 'POST', url, headers, payload: payload as never });
    const countByClientId = (clientId: string) =>
      prisma.transaction.count({ where: { householdId, clientId } });

    // Single create: same payload replays, different payload conflicts, balance moves once.
    const clientId = randomUUID();
    const payload = {
      householdId,
      accountId: account.id,
      type: 'EXPENSE',
      categoryName: 'FOOD',
      amount: 10,
      description: 'Mercado',
      date: '2026-12-30',
      paid: true,
      clientId,
    };
    let res = await post('/transactions', payload);
    assert.equal(res.statusCode, 201, res.body);
    const created = res.json().data;
    assert.equal(created.clientPayloadFingerprint, undefined, 'fingerprint must not be serialized');

    const stored = await prisma.transaction.findUnique({
      where: { householdId_clientId: { householdId, clientId } },
      select: { clientPayloadFingerprint: true },
    });
    assert.match(stored?.clientPayloadFingerprint ?? '', /^[0-9a-f]{64}$/);

    res = await post('/transactions', payload);
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json().data.id, created.id);
    assert.equal(res.json().data.clientPayloadFingerprint, undefined);

    res = await post('/transactions', { ...payload, amount: 11 });
    assert.equal(res.statusCode, 409, res.body);
    assert.equal(await countByClientId(clientId), 1);
    const afterSingle = await prisma.account.findUnique({ where: { id: account.id } });
    assert.equal(afterSingle?.availableBalance.toNumber(), 990);

    // Batch: an existing row with a different payload rejects the whole batch before
    // the new row in the same request is created.
    const batchClientId = randomUUID();
    const batchRow = {
      accountId: account.id,
      categoryName: 'FOOD',
      amount: 5,
      description: 'Padaria',
      date: '2026-12-30',
      paid: true,
      clientId: batchClientId,
    };
    res = await post('/transactions/batch', { householdId, transactions: [batchRow] });
    assert.equal(res.statusCode, 201, res.body);

    res = await post('/transactions/batch', { householdId, transactions: [batchRow] });
    assert.equal(res.statusCode, 200, res.body);
    assert.deepEqual(res.json().data, { count: 0, replayed: 1 });

    const newRowClientId = randomUUID();
    res = await post('/transactions/batch', {
      householdId,
      transactions: [
        { ...batchRow, description: 'Outra padaria' },
        { ...batchRow, clientId: newRowClientId, description: 'Nova linha' },
      ],
    });
    assert.equal(res.statusCode, 409, res.body);
    assert.equal(await countByClientId(newRowClientId), 0);

    // Transfer: same rule on the other clientId endpoints.
    const transferClientId = randomUUID();
    const transfer = {
      householdId,
      fromAccountId: account.id,
      toAccountId: otherAccount.id,
      amount: 25,
      date: '2026-12-30',
      clientId: transferClientId,
    };
    res = await post('/transactions/transfers', transfer);
    assert.equal(res.statusCode, 201, res.body);
    const transferId = res.json().data.id;
    assert.equal(res.json().data.clientPayloadFingerprint, undefined);

    res = await post('/transactions/transfers', transfer);
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json().data.id, transferId);

    res = await post('/transactions/transfers', { ...transfer, amount: 26 });
    assert.equal(res.statusCode, 409, res.body);
    assert.equal(await countByClientId(transferClientId), 1);

    // Allocation, deallocation and invoice payment follow the same rule.
    const card = await prisma.account.create({
      data: {
        householdId,
        name: 'Card',
        type: 'CREDIT',
        balance: 100,
        totalBalance: 100,
        availableBalance: 100,
        creditLimit: 1000,
        totalLimit: 1000,
        availableLimit: 900,
        closingDay: 31,
        dueDay: 7,
      },
    });
    for (const [url, amount] of [
      ['/transactions/allocations', 50],
      ['/transactions/deallocations', 20],
    ] as const) {
      const allocationClientId = randomUUID();
      const allocation = {
        householdId,
        accountId: account.id,
        creditCardId: card.id,
        amount,
        date: '2026-12-30',
        clientId: allocationClientId,
      };
      res = await post(url, allocation);
      assert.equal(res.statusCode, 201, res.body);
      assert.equal(res.json().data.clientPayloadFingerprint, undefined);
      res = await post(url, allocation);
      assert.equal(res.statusCode, 200, res.body);
      res = await post(url, { ...allocation, amount: amount + 1 });
      assert.equal(res.statusCode, 409, res.body);
      assert.equal(await countByClientId(allocationClientId), 1);
    }

    const invoiceClientId = randomUUID();
    const invoicePayment = {
      householdId,
      sourceAccountId: account.id,
      amount: 40,
      month: '2026-12',
      description: 'Pagamento fatura',
      clientId: invoiceClientId,
    };
    res = await post(`/transactions/credit-cards/${card.id}/pay-invoice`, invoicePayment);
    assert.equal(res.statusCode, 201, res.body);
    assert.equal(res.json().data.paymentTransaction.clientPayloadFingerprint, undefined);
    res = await post(`/transactions/credit-cards/${card.id}/pay-invoice`, invoicePayment);
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json().data.paymentTransaction.clientPayloadFingerprint, undefined);
    res = await post(`/transactions/credit-cards/${card.id}/pay-invoice`, { ...invoicePayment, amount: 41 });
    assert.equal(res.statusCode, 409, res.body);
    assert.equal(await countByClientId(invoiceClientId), 1);

    // Legacy row without a fingerprint: its original payload is unknown, so a replay
    // stays unverified instead of guessing from fields that may have been edited.
    const legacyClientId = randomUUID();
    await prisma.transaction.create({
      data: {
        householdId,
        accountId: account.id,
        type: 'EXPENSE',
        categoryName: 'FOOD',
        amount: 7,
        description: 'Legado',
        date: new Date(Date.UTC(2026, 11, 30)),
        paid: true,
        clientId: legacyClientId,
      },
    });
    res = await post('/transactions', { ...payload, clientId: legacyClientId, amount: 8 });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(await countByClientId(legacyClientId), 1);
  } finally {
    await app.close();
    await f.cleanup();
  }
});
