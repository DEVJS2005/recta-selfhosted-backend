import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { dbTest, createFixtureHousehold, testPrisma } from '../../test-support/db.js';

const { getDashboardOverview } = await import('./dashboard.service.js');
const { getSpendingByCategory, getTransactionSummary } = await import('../transactions/transactions.service.js');

after(async () => {
  if (dbTest.skip) return;
  await (await testPrisma()).$disconnect();
});

test('card purchases count in invoice due month; the invoice payment never counts (fdbk #170)', dbTest, async () => {
  const prisma = await testPrisma();
  const f = await createFixtureHousehold('dashboard-card');
  try {
    const householdId = f.household.id;
    const checking = await prisma.account.create({
      data: { householdId, name: 'Checking', type: 'CHECKING', balance: 900, totalBalance: 900, availableBalance: 900 },
    });
    const card = await prisma.account.create({
      data: { householdId, name: 'Card', type: 'CREDIT', balance: 0, totalBalance: 0, availableBalance: 0, creditLimit: 5000, closingDay: 1, dueDay: 10 },
    });
    const day = (d: number) => new Date(Date.UTC(2026, 9, d));
    await prisma.transaction.createMany({
      data: [
        { householdId, accountId: checking.id, type: 'INCOME', categoryName: 'SALARY', amount: 1000, date: day(1) },
        { householdId, accountId: card.id, type: 'EXPENSE', categoryName: 'RESTAURANT', amount: 100, date: new Date(Date.UTC(2026, 8, 5)) },
        // The invoice payment of that purchase, from checking.
        {
          householdId, accountId: checking.id, type: 'EXPENSE', categoryName: 'OTHER_EXPENSES', amount: 100, date: day(10),
          attachmentUrl: `invoice_pay:${card.id}:2026-9`,
        },
      ],
    });

    const overview = await getDashboardOverview({ householdId, month: '2026-10' } as never);
    assert.equal(overview.summary.totalIncome, 1000);
    assert.equal(overview.summary.totalExpense, 100, 'the purchase, once');
    assert.deepEqual(overview.categoryBreakdown.map((c) => [c.name, c.expense]), [['RESTAURANT', 100], ['SALARY', 0]]);
    assert.equal(overview.heatmap.data.find((d) => d.day === 10)?.amount, 100, 'spent on invoice due day');
    assert.equal(overview.heatmap.data.find((d) => d.day === 10)?.amount, 0, 'not on the payment day');
    assert.equal(overview.fixedVsVariable.variable, 100);
    assert.equal(overview.dailyCashFlow.totalIncome, 1000);
    assert.equal(overview.dailyCashFlow.totalExpense, 100, 'purchase once, payment never');
    assert.equal(overview.dailyCashFlow.data.find((d) => d.day === 10)?.expense, 100, 'on the invoice due day');
    assert.equal(overview.dailyCashFlow.balance, 900);
    assert.equal(overview.monthlyComparison.at(-1)?.expense, 100);

    const summary = await getTransactionSummary({ householdId, month: '2026-10' } as never);
    assert.equal(summary.expenses, 100);
    const byCategory = await getSpendingByCategory({ householdId, month: '2026-10' } as never);
    assert.deepEqual(byCategory.map((c) => [c.categoryName, c.total]), [['RESTAURANT', 100]]);
  } finally {
    await f.cleanup();
  }
});

test('forecast is next month actual+projected by competence, deduplicated (no previous-month double count)', dbTest, async () => {
  const prisma = await testPrisma();
  const f = await createFixtureHousehold('dashboard-forecast');
  // Relative future months: projections floor at today, so fixed past dates would rot.
  const now = new Date();
  const monthAt = (offset: number) => {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  };
  const dayAt = (offset: number, day: number) =>
    new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, day));
  const viewed = monthAt(2);
  const next = monthAt(3);
  try {
    const householdId = f.household.id;
    const checking = await prisma.account.create({
      data: { householdId, name: 'Checking', type: 'CHECKING', balance: 0, totalBalance: 0, availableBalance: 0 },
    });
    // Closing day 1, due day 7: a charge on the 15th/20th of the viewed month is
    // competence of the next month, due on the 7th (the Faculdade case).
    const card = await prisma.account.create({
      data: { householdId, name: 'Card', type: 'CREDIT', balance: 0, totalBalance: 0, availableBalance: 0, creditLimit: 5000, closingDay: 1, dueDay: 7 },
    });
    await prisma.transaction.createMany({
      data: [
        // Previous month actuals must not be added on top of the recurrences.
        { householdId, accountId: checking.id, type: 'EXPENSE', categoryName: 'HOUSING', amount: 5000, date: dayAt(1, 10) },
        // Actual installment already launched on the card, competence next month.
        { householdId, accountId: card.id, type: 'EXPENSE', categoryName: 'OTHER_EXPENSES', amount: 220.35, date: dayAt(2, 20), description: 'Parcela', paid: false },
      ],
    });
    await prisma.recurringTransaction.createMany({
      data: [
        {
          householdId, accountId: checking.id, categoryName: 'HOUSING', amount: 694.57,
          description: 'Recorrentes', frequency: 'MONTHLY', startDate: dayAt(2, 10), nextRunAt: dayAt(3, 10),
        },
        {
          householdId, accountId: card.id, categoryName: 'EDUCATION', amount: 178.01,
          description: 'Faculdade', frequency: 'MONTHLY', startDate: dayAt(1, 15), nextRunAt: dayAt(2, 15),
        },
      ],
    });

    // 220.35 actual + 694.57 projected non-card + 178.01 projected card (due 07th).
    const overview = await getDashboardOverview({ householdId, month: viewed } as never);
    assert.equal(overview.forecast.predictedExpense, 1092.93);
    assert.equal(overview.forecast.next6Months[0]?.month, next);
    assert.equal(overview.forecast.next6Months[0]?.predictedExpense, 1092.93);

    const nextOverview = await getDashboardOverview({ householdId, month: next } as never);
    assert.equal(nextOverview.summary.totalExpense, 220.35);
    assert.equal(nextOverview.projected.expense, 872.58);
    assert.equal(nextOverview.projected.totalExpense, 1092.93);
    // Daily flow and fixed/variable sit on the same actual+projected basis: the
    // pending installment and the projected Faculdade share the invoice due day (7th),
    // the projected non-card recurrence lands on the 10th, nothing counts twice.
    assert.equal(nextOverview.dailyCashFlow.totalExpense, 1092.93);
    assert.equal(nextOverview.dailyCashFlow.data.find((d) => d.day === 7)?.expense, 398.36);
    assert.equal(nextOverview.dailyCashFlow.data.find((d) => d.day === 10)?.expense, 694.57);
    assert.equal(nextOverview.dailyCashFlow.balance, -1092.93);
    assert.equal(nextOverview.dailyCashFlow.minBalance, -1092.93);
    assert.equal(nextOverview.fixedVsVariable.fixed, 872.58);
    assert.equal(nextOverview.fixedVsVariable.variable, 220.35);
    assert.equal(
      nextOverview.projected.transactions.find((t) => t.description === 'Faculdade')?.competenceDate,
      `${next}-07`
    );

    // A recurrence already materialized next month counts once (actual), not twice.
    const materialized = await prisma.recurringTransaction.create({
      data: {
        householdId, accountId: checking.id, categoryName: 'FOOD', amount: 50,
        description: 'Mercado', frequency: 'MONTHLY', startDate: dayAt(2, 12), nextRunAt: dayAt(3, 12),
      },
    });
    await prisma.transaction.create({
      data: {
        householdId, accountId: checking.id, type: 'EXPENSE', categoryName: 'FOOD', amount: 50,
        date: dayAt(3, 12), description: 'Mercado', recurringTransactionId: materialized.id,
      },
    });
    const after = await getDashboardOverview({ householdId, month: viewed } as never);
    assert.equal(after.forecast.predictedExpense, 1142.93);
  } finally {
    await f.cleanup();
  }
});

test('manual launches of recurrences: salary not duplicated, bills fixed (January divergence)', dbTest, async () => {
  const prisma = await testPrisma();
  const f = await createFixtureHousehold('dashboard-manual-recurring');
  const now = new Date();
  const monthAt = (offset: number) => {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  };
  const dayAt = (offset: number, day: number) =>
    new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, day));
  const viewed = monthAt(2);
  try {
    const householdId = f.household.id;
    const checking = await prisma.account.create({
      data: { householdId, name: 'Checking', type: 'CHECKING', balance: 0, totalBalance: 0, availableBalance: 0 },
    });
    // Rules projected for the 1st/10th/15th of the viewed month...
    await prisma.recurringTransaction.createMany({
      data: [
        { householdId, accountId: checking.id, categoryName: 'SALARY', amount: 2483.2, description: 'Salário', frequency: 'MONTHLY', startDate: dayAt(1, 1), nextRunAt: dayAt(2, 1) },
        { householdId, accountId: checking.id, categoryName: 'EDUCATION', amount: 178.01, description: 'Faculdade', frequency: 'MONTHLY', startDate: dayAt(1, 15), nextRunAt: dayAt(2, 15) },
        { householdId, accountId: checking.id, categoryName: 'HOUSING', amount: 694.57, description: 'Recorrentes', frequency: 'MONTHLY', startDate: dayAt(1, 10), nextRunAt: dayAt(2, 10) },
      ],
    });
    // ...but the month was launched by hand ahead of time, without the rule link:
    // salary on the 27th for a slightly different amount, bills on their days.
    await prisma.transaction.createMany({
      data: [
        { householdId, accountId: checking.id, type: 'INCOME', categoryName: 'SALARY', amount: 2481.32, date: dayAt(2, 27), description: 'Salário', paid: false },
        { householdId, accountId: checking.id, type: 'INCOME', categoryName: 'OTHER_INCOME', amount: 831, date: dayAt(2, 5), description: 'Outros', paid: false },
        { householdId, accountId: checking.id, type: 'EXPENSE', categoryName: 'EDUCATION', amount: 178.01, date: dayAt(2, 15), description: 'Faculdade', paid: false },
        { householdId, accountId: checking.id, type: 'EXPENSE', categoryName: 'HOUSING', amount: 694.57, date: dayAt(2, 10), description: 'Recorrentes', paid: false },
        { householdId, accountId: checking.id, type: 'EXPENSE', categoryName: 'OTHER_EXPENSES', amount: 763.86, date: dayAt(2, 7), description: 'Compras', paid: false },
      ],
    });

    const overview = await getDashboardOverview({ householdId, month: viewed } as never);
    assert.equal(overview.projected.income, 0, 'manual salary materializes the projected one');
    assert.equal(overview.projected.expense, 0, 'manual bills materialize the projected ones');
    assert.equal(overview.projected.totalIncome, 3312.32);
    assert.equal(overview.projected.totalExpense, 1636.44);
    assert.equal(overview.dailyCashFlow.totalIncome, 3312.32, 'salary once, on the 27th');
    assert.equal(overview.dailyCashFlow.data.find((d) => d.day === 1)?.income, 0);
    assert.equal(overview.dailyCashFlow.data.find((d) => d.day === 27)?.income, 2481.32);
    assert.equal(overview.dailyCashFlow.totalExpense, 1636.44);
    assert.equal(overview.fixedVsVariable.fixed, 872.58, 'manual recurring bills are fixed');
    assert.equal(overview.fixedVsVariable.variable, 763.86);
  } finally {
    await f.cleanup();
  }
});
