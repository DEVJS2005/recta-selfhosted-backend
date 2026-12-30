import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { dbTest, createFixtureHousehold, testPrisma } from '../../test-support/db.js';

const { getFinancialHealth, getMonthPlan, previewImport } = await import('./insights.service.js');
const { getDashboardOverview } = await import('../dashboard/dashboard.service.js');
const {
  getTransactionSummary,
  getSpendingByCategory,
  getMonthlyRecap,
  getSpendingHeatmap,
  listTransactions,
} = await import('../transactions/transactions.service.js');
const { getBudgetSummary } = await import('../budgets/budgets.service.js');

after(async () => {
  if (dbTest.skip) return;
  await (await testPrisma()).$disconnect();
});

const day = (s: string) => new Date(`${s}T00:00:00Z`);

/**
 * "Zerar saldo" adjustments (both types, name variants) are balance movements, not
 * income/spending: they leave insights, the plan, the dashboard and every statistic,
 * while the transaction itself and the account balance stay exactly as recorded.
 * A real purchase merely described "Zerar saldo" in another category still counts.
 */
test('zero-balance adjustments leave insights and statistics, not the ledger', dbTest, async () => {
  const prisma = await testPrisma();
  const f = await createFixtureHousehold('zero-balance');
  try {
    const householdId = f.household.id;
    const checking = await prisma.account.create({
      data: { householdId, name: 'Conta', type: 'CHECKING', balance: 0, totalBalance: 0, availableBalance: 0 },
    });
    const zeroExpense = await prisma.category.create({
      data: { householdId, name: '  ZERAR   SALDO ', type: 'EXPENSE' },
    });
    const zeroIncome = await prisma.category.create({
      data: { householdId, name: 'Zerar sáldo', type: 'INCOME' },
    });
    const zeroExpenseName = `CUSTOM:${zeroExpense.id}`;
    const zeroIncomeName = `CUSTOM:${zeroIncome.id}`;

    const rows = [];
    for (const m of ['09', '10', '11']) {
      rows.push(
        { householdId, accountId: checking.id, type: 'INCOME' as const, categoryName: 'SALARY', amount: 5000, date: day(`2026-${m}-05`), paid: true, description: 'Salário' },
        { householdId, accountId: checking.id, type: 'EXPENSE' as const, categoryName: 'GROCERIES', amount: 1000, date: day(`2026-${m}-10`), paid: true, description: 'Mercado' },
      );
    }
    rows.push(
      // Adjustments inside the history window.
      { householdId, accountId: checking.id, type: 'EXPENSE' as const, categoryName: zeroExpenseName, amount: 700, date: day('2026-10-20'), paid: true, description: 'Zerar saldo' },
      { householdId, accountId: checking.id, type: 'INCOME' as const, categoryName: zeroIncomeName, amount: 2000, date: day('2026-11-20'), paid: true, description: 'Zerar saldo' },
      // December: real flow, the reported adjustment, and a homonymous real purchase.
      { householdId, accountId: checking.id, type: 'INCOME' as const, categoryName: 'SALARY', amount: 5000, date: day('2026-12-05'), paid: true, description: 'Salário' },
      { householdId, accountId: checking.id, type: 'EXPENSE' as const, categoryName: 'GROCERIES', amount: 200, date: day('2026-12-06'), paid: true, description: 'Mercado' },
      { householdId, accountId: checking.id, type: 'EXPENSE' as const, categoryName: 'RESTAURANT', amount: 1200, date: day('2026-12-06'), paid: true, description: 'Zerar saldo' },
      { householdId, accountId: checking.id, type: 'EXPENSE' as const, categoryName: zeroExpenseName, amount: 1256.82, date: day('2026-12-06'), paid: true, description: 'Zerar saldo' },
      // Pending adjustments: neither a bill/income to project nor overdue income.
      { householdId, accountId: checking.id, type: 'EXPENSE' as const, categoryName: zeroExpenseName, amount: 999, date: day('2026-12-20'), paid: false, description: 'Zerar saldo' },
      { householdId, accountId: checking.id, type: 'INCOME' as const, categoryName: zeroIncomeName, amount: 888, date: day('2026-11-25'), paid: false, description: 'Zerar saldo' },
    );
    await prisma.transaction.createMany({ data: rows });
    await prisma.budget.createMany({
      data: [
        { householdId, categoryName: 'GENERAL', monthlyLimit: 3000, month: day('2026-12-01'), type: 'EXPENSE' },
        { householdId, categoryName: zeroExpenseName, monthlyLimit: 100, month: day('2026-12-01'), type: 'EXPENSE' },
      ],
    });

    // --- Health / insights ---------------------------------------------------
    const health = await getFinancialHealth(householdId, '2026-12-07');
    assert.ok(!health.categoryPace.some((c) => c.categoryName === zeroExpenseName));
    const unusual = health.insights.find((i) => i.kind === 'unusual_purchases');
    const unusualItems = (unusual?.data.items ?? []) as Array<{ categoryName: string; amount: number }>;
    assert.ok(!unusualItems.some((t) => t.categoryName === zeroExpenseName), 'adjustment is not an unusual purchase');
    assert.ok(unusualItems.some((t) => t.categoryName === 'RESTAURANT' && t.amount === 1200), 'homonymous purchase still counts');
    assert.deepEqual(
      health.months.map((m) => [m.month, m.income, m.expense]),
      [
        ['2026-09', 5000, 1000],
        ['2026-10', 5000, 1000],
        ['2026-11', 5000, 1000],
        ['2026-12', 5000, 1400],
      ]
    );
    assert.deepEqual(health.averages, { income: 5000, expense: 1000, savingsRate: 80 });
    assert.ok(!health.insights.some((i) => i.kind === 'spending_more_than_income'));
    const projectedEvents = health.projection.timeline.flatMap((d) => d.events);
    assert.ok(!projectedEvents.some((e) => e.categoryName === zeroExpenseName || e.categoryName === zeroIncomeName));
    assert.equal(health.overdueIncome.length, 0);
    assert.equal(health.projection.startBalance, 0, 'starting balance is the real (zeroed) balance');

    // --- Month plan ------------------------------------------------------------
    const plan = await getMonthPlan(householdId, '2026-12', '2026-12-07');
    assert.deepEqual(plan.income.byMonth, [5000, 5000, 5000]);
    assert.equal(plan.income.planned, 5000);
    assert.deepEqual(plan.categories.map((c) => c.categoryName), ['GROCERIES']);
    assert.deepEqual(plan.excludedCategories, [], 'adjustment is not listed as plan-excluded');
    assert.equal(plan.totals.currentBudgets, 3000, 'general budget only, no adjustment budget');

    // --- Dashboard ---------------------------------------------------------------
    const overview = await getDashboardOverview({ householdId, month: '2026-12' } as never);
    assert.deepEqual(overview.summary, { totalIncome: 5000, totalExpense: 1400, balance: 3600 });
    assert.ok(!overview.categoryBreakdown.some((c) => c.name === zeroExpenseName || c.name === zeroIncomeName));
    assert.equal(overview.monthlyComparison.at(-1)?.expense, 1400);
    assert.equal(overview.monthlyComparison.at(-2)?.income, 5000);
    assert.equal(overview.balanceEvolution.at(-1)?.balance, 15600, 'running sum of real monthly flows');
    assert.equal(overview.fixedVsVariable.fixed, 0);
    assert.equal(overview.fixedVsVariable.variable, 1400);
    assert.equal(overview.heatmap.total, 1400);
    assert.equal(overview.dailyCashFlow.totalIncome, 5000);
    assert.equal(overview.dailyCashFlow.totalExpense, 1400, 'daily flow reconciles with summary');
    assert.equal(overview.dailyCashFlow.balance, 3600);
    assert.deepEqual(
      overview.budgetVsRealized.map((b) => [b.category, b.spent]),
      [['GENERAL', 1400]]
    );
    assert.equal(overview.projected.totalExpense, 1400);
    assert.equal(overview.forecast.predictedExpense, 0);

    // --- Transaction statistics ----------------------------------------------------
    const summary = await getTransactionSummary({ householdId, month: '2026-12' } as never);
    assert.deepEqual(summary, { income: 5000, expenses: 1400, balance: 3600, transactionCount: 3 });
    const byCategory = await getSpendingByCategory({ householdId, month: '2026-12' } as never);
    assert.deepEqual(
      byCategory.map((c) => [c.categoryName, c.total]),
      [['RESTAURANT', 1200], ['GROCERIES', 200]]
    );
    const recap = await getMonthlyRecap({ householdId, month: '2026-12' });
    assert.equal(recap.summary.expenses, 1400);
    assert.equal(recap.summary.transactionCount, 3);
    assert.equal(recap.comparison.prevIncome, 5000);
    assert.equal(recap.comparison.prevExpenses, 1000);
    assert.equal(recap.topCategory?.categoryName, 'RESTAURANT');
    assert.equal(recap.largestExpense?.amount, 1200);
    assert.ok(!recap.categoryBreakdown.some((c) => c.categoryName === zeroExpenseName));
    const heatmap = await getSpendingHeatmap(householdId, '2026-12');
    assert.equal(heatmap.total, 1400);

    // --- Budget summary ---------------------------------------------------------------
    const budgetSummary = await getBudgetSummary({ householdId, month: '2026-12' } as never);
    assert.deepEqual(
      budgetSummary.budgets.map((b) => [b.categoryName, b.spending]),
      [['GENERAL', 1400]]
    );
    assert.equal(budgetSummary.totalLimit, 3000);

    // --- Category memory never suggests the adjustment --------------------------------
    const preview = await previewImport(householdId, checking.id, [
      { externalId: 'z', date: '2026-12-06', amount: -50, description: 'Zerar saldo' },
    ]);
    assert.notEqual(preview.rows[0]!.suggestedCategory, zeroExpenseName);

    // --- Ledger untouched ----------------------------------------------------------------
    const listed = await listTransactions({ householdId, month: '2026-12', limit: 50 } as never);
    const listedRows = (listed as { data: Array<{ categoryName: string | null; amount: number }> }).data;
    assert.ok(
      listedRows.some((t) => t.categoryName === zeroExpenseName && t.amount === 1256.82),
      'adjustment stays in the transaction list'
    );
    const account = await prisma.account.findUnique({ where: { id: checking.id } });
    assert.equal(account!.availableBalance.toNumber(), 0, 'account balance unchanged');
  } finally {
    await f.cleanup();
  }
});
