import { test } from 'node:test';
import assert from 'node:assert/strict';
import '../../test-support/db.js';

const Fastify = (await import('fastify')).default;
const { dashboardRoutes } = await import('./dashboard.routes.js');
const { buildForecast } = await import('./dashboard.service.js');

test('forecast headline is next month actual+projected, not previous month + recurring', () => {
  // Feb/2027 expense: 220.35 actual installments + 694.57 projected non-card recurring
  // + 178.01 projected card recurring (Faculdade, competence 07/02).
  const febExpense = 220.35 + 694.57 + 178.01;
  const forecast = buildForecast(
    '2027-01',
    [
      { income: 3000, expense: febExpense },
      { income: 3000, expense: 872.58 },
      { income: 3000, expense: 872.58 },
      { income: 3000, expense: 872.58 },
      { income: 3000, expense: 872.58 },
      { income: 3000, expense: 872.58 },
    ],
    1000
  );
  assert.equal(forecast.predictedExpense, 1092.93);
  assert.equal(forecast.predictedIncome, 3000);
  assert.equal(forecast.predictedBalance, 1907.07);
  assert.deepEqual(
    forecast.next6Months.map((m) => m.month),
    ['2027-02', '2027-03', '2027-04', '2027-05', '2027-06', '2027-07']
  );
  assert.equal(forecast.next6Months[0]?.predictedExpense, 1092.93);
  // Running balance accumulates from the current month's balance.
  assert.equal(forecast.next6Months[0]?.predictedBalance, 2907.07);
  assert.equal(forecast.next6Months[1]?.predictedBalance, 5034.49);
});

test('overview response schema keeps projected through the Fastify serializer', async () => {
  // Capture the real route schema (auth/DB would block a live inject), then serve a
  // sample payload through that exact schema: undeclared fields are stripped by
  // fast-json-stringify, which is how `projected` used to vanish from the response.
  let routeSchema: { response?: Record<string, unknown> } | undefined;
  const capture = Fastify();
  capture.addHook('onRoute', (route) => {
    if (route.url === '/overview') routeSchema = route.schema as typeof routeSchema;
  });
  await capture.register(dashboardRoutes);
  await capture.close();
  assert.ok(routeSchema?.response?.[200], 'overview route declares a 200 response schema');

  const app = Fastify();
  app.get('/overview', { schema: { response: routeSchema.response } }, async () => ({
    success: true,
    data: {
      summary: { totalIncome: 3000, totalExpense: 220.35, balance: 2779.65 },
      projected: {
        income: 0,
        expense: 872.58,
        balance: -872.58,
        count: 2,
        totalIncome: 3000,
        totalExpense: 1092.93,
        totalBalance: 1907.07,
        transactions: [
          {
            id: 'r1:2027-02-10', projected: true, recurringTransactionId: 'r1',
            date: '2027-02-10', type: 'EXPENSE', amount: 694.57,
            categoryName: 'HOUSING', description: null, accountId: 'a1',
          },
          {
            id: 'r2:2027-01-15', projected: true, recurringTransactionId: 'r2',
            date: '2027-01-15', type: 'EXPENSE', amount: 178.01,
            categoryName: 'EDUCATION', description: 'Faculdade', accountId: 'a2',
          },
        ],
      },
      forecast: { predictedIncome: 3000, predictedExpense: 1092.93, predictedBalance: 1907.07, next6Months: [] },
    },
  }));
  const res = await app.inject({ method: 'GET', url: '/overview' });
  await app.close();
  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.equal(body.data.projected.totalExpense, 1092.93);
  assert.equal(body.data.projected.count, 2);
  assert.deepEqual(
    body.data.projected.transactions.map((t: { description: string | null }) => t.description),
    [null, 'Faculdade']
  );
});
