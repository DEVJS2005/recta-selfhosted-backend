import { test } from 'node:test';
import assert from 'node:assert/strict';
import '../../test-support/db.js';

const Fastify = (await import('fastify')).default;
const { dashboardRoutes } = await import('./dashboard.routes.js');
const { buildDailyCashFlow, calculateFixedVsVariable } = await import('./dashboard.service.js');

const at = (day: number) => new Date(Date.UTC(2027, 0, day));

// January-shaped month: headline receitas 3312.32 / despesas 1636.44 / saldo 1675.88,
// where despesas = 763.86 actual (Inter purchases 503.86 due 07/01 + Nubank 260.00 due
// 20/01) + 872.58 projected recurring (Faculdade 178.01 on the Inter invoice due 07/01,
// so that invoice totals 681.87, + 694.57 due 10/01). Actual entries arrive in every
// paid state: a future month of pending bills must not read as zero cash flow.
const januaryEntries = [
  { competenceDate: at(5), type: 'INCOME', amount: 3312.32, attachmentUrl: null },
  { competenceDate: at(7), type: 'EXPENSE', amount: 503.86, attachmentUrl: null },
  { competenceDate: at(7), type: 'EXPENSE', amount: 178.01, attachmentUrl: null },
  { competenceDate: at(10), type: 'EXPENSE', amount: 694.57, attachmentUrl: null },
  { competenceDate: at(20), type: 'EXPENSE', amount: 260, attachmentUrl: null },
  // Settling the Inter invoice moves money to the card; the purchases above already
  // sit on the due date, so counting the payment too would double-count 681.87.
  { competenceDate: at(7), type: 'EXPENSE', amount: 681.87, attachmentUrl: 'invoice_pay:card-1:2026-12' },
  { competenceDate: at(12), type: 'TRANSFER', amount: 500, attachmentUrl: null },
];

test('daily cash flow reflects pending actuals and projected recurrences on competence days', () => {
  const flow = buildDailyCashFlow('2027-01', januaryEntries);
  assert.equal(flow.data.length, 31);
  assert.equal(flow.totalIncome, 3312.32);
  assert.equal(flow.totalExpense, 1636.44);
  assert.equal(flow.balance, 1675.88);
  assert.equal(flow.data.find((d) => d.day === 7)?.expense, 681.87, 'whole Inter invoice on its due day, once');
  assert.equal(flow.data.find((d) => d.day === 7)?.balance, 2630.45);
  assert.equal(flow.data.find((d) => d.day === 10)?.expense, 694.57, 'projected recurrence on its due day');
  assert.equal(flow.data.find((d) => d.day === 20)?.expense, 260, 'Nubank invoice on its due day');
  assert.equal(flow.data.at(-1)?.balance, 1675.88);
  assert.equal(flow.maxBalance, 3312.32);
  assert.equal(flow.minBalance, 0);
});

test('daily cash flow can go negative mid-month and ignores other months', () => {
  const flow = buildDailyCashFlow('2027-01', [
    { competenceDate: at(7), type: 'EXPENSE', amount: 681.87, attachmentUrl: null },
    { competenceDate: new Date(Date.UTC(2027, 1, 7)), type: 'EXPENSE', amount: 999, attachmentUrl: null },
    { competenceDate: at(20), type: 'INCOME', amount: 1000, attachmentUrl: null },
  ]);
  assert.equal(flow.totalExpense, 681.87);
  assert.equal(flow.minBalance, -681.87);
  assert.equal(flow.maxBalance, 318.13);
  assert.equal(flow.balance, 318.13);
});

test('fixed vs variable reconciles with projected.totalExpense, no purchase-date mix', () => {
  const actual = [
    { type: 'EXPENSE', amount: 503.86, attachmentUrl: null, recurringTransactionId: null },
    { type: 'EXPENSE', amount: 260, attachmentUrl: null, recurringTransactionId: null },
    { type: 'EXPENSE', amount: 681.87, attachmentUrl: 'invoice_pay:card-1:2026-12', recurringTransactionId: null },
    { type: 'INCOME', amount: 3312.32, attachmentUrl: null, recurringTransactionId: null },
  ];
  const projected = [
    { type: 'EXPENSE', amount: 178.01 },
    { type: 'EXPENSE', amount: 694.57 },
  ];
  const result = calculateFixedVsVariable(actual, projected);
  assert.equal(result.fixed, 872.58);
  assert.equal(result.variable, 763.86);
  assert.equal(Math.round((result.fixed + result.variable) * 100) / 100, 1636.44);

  // A recurrence the daily job already materialized is fixed once, as an actual;
  // its projected twin is deduplicated upstream and never reaches this function.
  const materialized = calculateFixedVsVariable(
    [{ type: 'EXPENSE', amount: 50, attachmentUrl: null, recurringTransactionId: 'rule-1' }],
    []
  );
  assert.equal(materialized.fixed, 50);
  assert.equal(materialized.variable, 0);
});

test('fixed vs variable: recurring bills launched by hand are fixed without the rule link', () => {
  // January 2027 as deployed: the whole month was launched ahead of time, so the
  // recurring bills sit as actuals with recurringTransactionId null and their
  // projected twins are deduplicated away — fixed read 0, variable 1636.44.
  const actual = [
    { type: 'EXPENSE', amount: 503.86, attachmentUrl: null, recurringTransactionId: null, accountId: 'inter', categoryName: 'OTHER_EXPENSES', description: 'Compras Inter' },
    { type: 'EXPENSE', amount: 260, attachmentUrl: null, recurringTransactionId: null, accountId: 'nubank', categoryName: 'OTHER_EXPENSES', description: 'Compras Nubank' },
    { type: 'EXPENSE', amount: 178.01, attachmentUrl: null, recurringTransactionId: null, accountId: 'inter', categoryName: 'EDUCATION', description: 'Faculdade' },
    { type: 'EXPENSE', amount: 629, attachmentUrl: null, recurringTransactionId: null, accountId: 'checking', categoryName: 'HOUSING', description: 'Recorrentes' },
    // Launched with its installment counter: the rule is "Financiamento Caixa",
    // and the " 2/420" suffix alone read this bill as variable (fixed 807.01).
    { type: 'EXPENSE', amount: 65.57, attachmentUrl: null, recurringTransactionId: null, accountId: 'checking', categoryName: 'HOUSING', description: 'Financiamento Caixa 2/420' },
    { type: 'INCOME', amount: 2481.32, attachmentUrl: null, recurringTransactionId: null, accountId: 'checking', categoryName: 'SALARY', description: 'Salário' },
  ];
  const rules = [
    { id: 'r-faculdade', accountId: 'inter', categoryName: 'EDUCATION', description: 'Faculdade', amount: 178.01, frequency: 'MONTHLY' },
    { id: 'r-recorrentes', accountId: 'checking', categoryName: 'HOUSING', description: 'Recorrentes', amount: 629, frequency: 'MONTHLY' },
    { id: 'r-financiamento', accountId: 'checking', categoryName: 'HOUSING', description: 'Financiamento Caixa', amount: 65.57, frequency: 'MONTHLY' },
    { id: 'r-salario', accountId: 'checking', categoryName: 'SALARY', description: 'Salário', amount: 2483.2, frequency: 'MONTHLY' },
  ];
  const result = calculateFixedVsVariable(actual, [], rules);
  assert.equal(result.fixed, 872.58);
  assert.equal(result.variable, 763.86);

  // One occurrence per monthly rule: a second identical launch stays variable, and
  // a same-category purchase with another description never claims the rule.
  const second = calculateFixedVsVariable(
    [...actual, { type: 'EXPENSE', amount: 178.01, attachmentUrl: null, recurringTransactionId: null, accountId: 'inter', categoryName: 'EDUCATION', description: 'Faculdade' }],
    [],
    rules
  );
  assert.equal(second.fixed, 872.58);
  assert.equal(second.variable, 941.87);
  const otherDescription = calculateFixedVsVariable(
    [{ type: 'EXPENSE', amount: 178.01, attachmentUrl: null, recurringTransactionId: null, accountId: 'inter', categoryName: 'EDUCATION', description: 'Livros' }],
    [],
    rules
  );
  assert.equal(otherDescription.fixed, 0);
  assert.equal(otherDescription.variable, 178.01);
});

test('overview response schema keeps dailyCashFlow and competenceDate through the serializer', async () => {
  // Same trap as `projected`: fast-json-stringify strips undeclared fields, so a
  // field the service returns but the route schema omits never reaches the client.
  let routeSchema: { response?: Record<string, unknown> } | undefined;
  const capture = Fastify();
  capture.addHook('onRoute', (route) => {
    if (route.url === '/overview') routeSchema = route.schema as typeof routeSchema;
  });
  await capture.register(dashboardRoutes);
  await capture.close();
  assert.ok(routeSchema?.response?.[200], 'overview route declares a 200 response schema');

  const flow = buildDailyCashFlow('2027-01', januaryEntries);
  const app = Fastify();
  app.get('/overview', { schema: { response: routeSchema.response } }, async () => ({
    success: true,
    data: {
      projected: {
        income: 0, expense: 872.58, balance: -872.58, count: 2,
        totalIncome: 3312.32, totalExpense: 1636.44, totalBalance: 1675.88,
        transactions: [{
          id: 'r2:2026-12-15', projected: true, recurringTransactionId: 'r2',
          date: '2026-12-15', competenceDate: '2027-01-07', type: 'EXPENSE', amount: 178.01,
          categoryName: 'EDUCATION', description: 'Faculdade', accountId: 'a2',
        }],
      },
      fixedVsVariable: { fixed: 872.58, variable: 763.86, fixedPercentage: 53.32, variablePercentage: 46.68 },
      dailyCashFlow: flow,
    },
  }));
  const res = await app.inject({ method: 'GET', url: '/overview' });
  await app.close();
  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.equal(body.data.dailyCashFlow.totalExpense, 1636.44);
  assert.equal(body.data.dailyCashFlow.balance, 1675.88);
  assert.equal(body.data.dailyCashFlow.data.length, 31);
  assert.equal(body.data.dailyCashFlow.data[6].expense, 681.87);
  assert.equal(body.data.projected.transactions[0].competenceDate, '2027-01-07');
  assert.equal(body.data.fixedVsVariable.fixed, 872.58);
});
