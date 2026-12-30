import { prisma } from '../../shared/db/prisma.js';
import { addMonthsToMonth, monthRange, previousMonth } from '../../shared/utils/calendar-range.js';
import { TransactionType, CategoryType, GENERAL_BUDGET_CATEGORY } from '../../shared/enums/index.js';
import {
  bucketMonthlyTotals,
  monthWindowDateRange,
  type MonthlyTotals,
  type MonthlyTypeSumRow,
} from './monthly-aggregates.js';
import type {
  DashboardOverviewQuery,
  DashboardOverviewResponse,
  DashboardSummary,
  DashboardTrend,
  DashboardForecast,
  ForecastMonthItem,
  CategoryBreakdown,
  MonthlyComparisonItem,
  BalanceEvolutionItem,
  FixedVsVariable,
  BudgetVsRealized,
  DashboardHeatmapDay,
  DashboardDailyCashFlow,
} from './dashboard.schema.js';
import { isInvoicePayment, notInvoicePaymentSql } from '../transactions/invoice-payment.js';
import { normDescription, projectedInRange, summarizeProjected } from '../recurring-transactions/projected-occurrences.js';
import { cardCompetenceDate, competenceQueryRange, inCompetenceMonth } from '../../shared/utils/card-competence.js';
import {
  excludeZeroBalanceAdjustments,
  zeroBalanceCategoryNames,
} from '../../shared/utils/categoryHelpers.js';

/**
 * Columns the month summaries actually read (summary, category breakdown, fixed vs
 * variable, budget vs realized): not the full row with notes, attachments, etc.
 */
const summaryTransactionSelect = {
  type: true,
  amount: true,
  accountId: true,
  categoryName: true,
  recurringTransactionId: true,
  attachmentUrl: true,
  date: true,
  description: true,
} as const;

/**
 * Whether a row counts as income or expense in the dashboard. Card purchases count in their invoice due month, like any expense; the invoice payment only moves money to the card and would
 * count them twice (fdbk #170). Transfers and allocations never count. "Zerar saldo"
 * balance adjustments never count either: callers drop them with
 * excludeZeroBalanceAdjustments before any summary/chart below (the adjustment still
 * moved the account balance and stays in the transaction list). Consequently
 * summary/trend/categoryBreakdown/monthlyComparison/balanceEvolution/fixedVsVariable/
 * heatmap/budgetVsRealized/forecast and dailyCashFlow all describe real income and
 * spending only, and dailyCashFlow still reconciles with summary/projected totals.
 * balanceEvolution is the running sum of those monthly flows, not the account
 * balance, so an adjustment does not appear in it.
 */
function isReportable(t: { type: string; attachmentUrl: string | null }): boolean {
  if (t.type === TransactionType.TRANSFER || t.type === TransactionType.ALLOCATION) return false;
  return !isInvoicePayment(t.attachmentUrl);
}

/**
 * Get complete dashboard overview with all aggregated data
 */
export async function getDashboardOverview(query: DashboardOverviewQuery): Promise<DashboardOverviewResponse> {
  const { householdId, month } = query;
  const monthDates = monthRange(month);
  // Previous month for trends
  const prevMonthDates = monthRange(previousMonth(month));

  // Fetch all data in parallel
  const [
    currentMonthTransactionsRaw,
    previousMonthTransactionsRaw,
    accounts,
    budgets,
    last12MonthsData,
    heatmap,
    recurringRules,
    customCategories,
  ] = await Promise.all([
    // Current month transactions
    prisma.transaction.findMany({
      where: {
        householdId,
        date: competenceQueryRange(month),
      },
      select: summaryTransactionSelect,
    }),
    // Previous month transactions
    prisma.transaction.findMany({
      where: {
        householdId,
        date: competenceQueryRange(previousMonth(month)),
      },
      select: summaryTransactionSelect,
    }),
    prisma.account.findMany({ where: { householdId }, select: { id: true, type: true, closingDay: true, dueDay: true } }),
    // Budgets for current month
    prisma.budget.findMany({
      where: {
        householdId,
        month: monthDates,
      },
    }),
    // Last 12 months aggregated (balance evolution); the last 6 feed the monthly comparison
    getMonthlyAggregates(householdId, 12, month),
    // Heatmap (daily spending)
    Promise.resolve(null),
    // Active rules, so a recurring bill launched by hand (no recurringTransactionId)
    // still classifies as fixed in fixedVsVariable.
    prisma.recurringTransaction.findMany({
      where: { householdId, isActive: true },
      select: { id: true, accountId: true, categoryName: true, description: true, amount: true, frequency: true },
    }),
    prisma.category.findMany({ where: { householdId }, select: { id: true, name: true } }),
  ]);
  const zeroBalanceNames = zeroBalanceCategoryNames(customCategories);
  const last6MonthsData = last12MonthsData.slice(-6);
  const cardById = new Map(accounts.map((a) => [a.id, a]));
  const currentMonthTransactions = excludeZeroBalanceAdjustments(
    currentMonthTransactionsRaw.filter((t) => inCompetenceMonth(t.date, month, t.accountId ? cardById.get(t.accountId) : null)),
    zeroBalanceNames
  );
  const previousMonthTransactions = excludeZeroBalanceAdjustments(
    previousMonthTransactionsRaw.filter((t) => inCompetenceMonth(t.date, previousMonth(month), t.accountId ? cardById.get(t.accountId) : null)),
    zeroBalanceNames
  );

  const projectedTransactions = excludeZeroBalanceAdjustments(
    (await projectedInRange(householdId, competenceQueryRange(month), currentMonthTransactionsRaw)).filter((t) => inCompetenceMonth(new Date(`${t.date}T00:00:00Z`), month, t.account)),
    zeroBalanceNames
  );
  const projectedTotals = summarizeProjected(projectedTransactions);
  // Calculate summary
  const summary = calculateSummary(currentMonthTransactions);
  const previousSummary = calculateSummary(previousMonthTransactions);

  // Calculate trend
  const trend = calculateTrend(summary, previousSummary);

  // Forecast: each of the next 6 months is that month's actuals plus its projected
  // recurring occurrences (deduplicated, card competence by invoice due date).
  const forecast = await calculateForecast(householdId, month, summary.balance, cardById, zeroBalanceNames);

  // Calculate category breakdown
  const categoryBreakdown = calculateCategoryBreakdown(currentMonthTransactions);
  const heatmapData = buildHeatmap(currentMonthTransactions, month, cardById);

  // Monthly comparison (last 6 months)
  const monthlyComparison = formatMonthlyComparison(last6MonthsData);

  // Balance evolution (last 12 months)
  const balanceEvolution = formatBalanceEvolution(last12MonthsData);

  // Fixed vs Variable, on the headline basis (actual + projected): a projected
  // recurring expense is fixed even before the daily job materializes it, a manual
  // launch of a recurring bill is fixed even without the rule link, and the
  // projected list is already deduplicated against the actuals, so nothing counts twice.
  const fixedVsVariable = calculateFixedVsVariable(
    currentMonthTransactions,
    projectedTransactions,
    excludeZeroBalanceAdjustments(recurringRules, zeroBalanceNames).map((r) => ({ ...r, amount: r.amount.toNumber() }))
  );

  // Daily cash flow on that same basis (see buildDailyCashFlow).
  const dailyCashFlow = buildDailyCashFlow(month, [
    ...currentMonthTransactions.map((t) => ({
      competenceDate: cardCompetenceDate(t.date, t.accountId ? cardById.get(t.accountId) : null),
      type: t.type,
      amount: t.amount.toNumber(),
      attachmentUrl: t.attachmentUrl,
    })),
    ...projectedTransactions.map((t) => ({
      competenceDate: cardCompetenceDate(new Date(`${t.date}T00:00:00Z`), t.account),
      type: t.type,
      amount: t.amount,
      attachmentUrl: null,
    })),
  ]);

  // Budget vs Realized
  const budgetVsRealized = calculateBudgetVsRealized(
    excludeZeroBalanceAdjustments(budgets, zeroBalanceNames),
    currentMonthTransactions,
    summary
  );

  return {
    summary,
    projected: {
      ...projectedTotals,
      totalIncome: summary.totalIncome + projectedTotals.income,
      totalExpense: summary.totalExpense + projectedTotals.expense,
      totalBalance: summary.balance + projectedTotals.balance,
      // `date` is the occurrence (purchase) day; `competenceDate` is when it counts:
      // the invoice due date for a card recurrence, the same day otherwise.
      transactions: projectedTransactions.map(({ account, frequency: _frequency, isNext: _isNext, ...item }) => ({
        ...item,
        competenceDate: cardCompetenceDate(new Date(`${item.date}T00:00:00Z`), account).toISOString().slice(0, 10),
      })),
    },
    trend,
    forecast,
    categoryBreakdown,
    monthlyComparison,
    balanceEvolution,
    fixedVsVariable,
    dailyCashFlow,
    budgetVsRealized,
    heatmap: heatmapData,
  };
}

/**
 * Calculate income/expense summary from transactions
 */
function calculateSummary(
  transactions: Array<{
    type: string;
    amount: { toNumber: () => number } | number;
    attachmentUrl: string | null;
  }>
): DashboardSummary {
  let totalIncome = 0;
  let totalExpense = 0;

  for (const t of transactions) {
    if (!isReportable(t)) continue;

    const amount = typeof t.amount === 'number' ? t.amount : t.amount.toNumber();

    if (t.type === TransactionType.INCOME) {
      totalIncome += amount;
    } else if (t.type === TransactionType.EXPENSE) {
      totalExpense += Math.abs(amount);
    }
  }

  return {
    totalIncome,
    totalExpense,
    balance: totalIncome - totalExpense,
  };
}

/**
 * Calculate trend comparing current and previous month
 */
function calculateTrend(current: DashboardSummary, previous: DashboardSummary): DashboardTrend {
  const incomeChange = previous.totalIncome > 0
    ? ((current.totalIncome - previous.totalIncome) / previous.totalIncome) * 100
    : (current.totalIncome > 0 ? 100 : 0);

  const expenseChange = previous.totalExpense > 0
    ? ((current.totalExpense - previous.totalExpense) / previous.totalExpense) * 100
    : (current.totalExpense > 0 ? 100 : 0);

  const previousBalance = previous.totalIncome - previous.totalExpense;
  const currentBalance = current.totalIncome - current.totalExpense;
  const balanceChange = previousBalance !== 0
    ? ((currentBalance - previousBalance) / Math.abs(previousBalance)) * 100
    : (currentBalance !== 0 ? (currentBalance > 0 ? 100 : -100) : 0);

  return {
    incomeChange,
    expenseChange,
    balanceChange,
    incomeTrend: incomeChange > 0 ? 'up' : incomeChange < 0 ? 'down' : 'stable',
    expenseTrend: expenseChange > 0 ? 'up' : expenseChange < 0 ? 'down' : 'stable',
  };
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Forecast for the next month, plus a 6-month-forward projection.
 *
 * Each forecast month is that month's own actual transactions plus its projected
 * recurring occurrences, deduplicated against the actuals and bucketed by competence
 * (card purchases/recurrences count in their invoice due month). The previous month's
 * actuals are NOT added on top of the recurrences: a recurring bill already sits in
 * last month's total, so summing both counted it twice.
 */
async function calculateForecast(
  householdId: string,
  currentMonth: string,
  currentBalance: number,
  cardById: Map<string, { type: string; closingDay: number | null; dueDay: number | null }>,
  zeroBalanceNames: Set<string> = new Set()
): Promise<DashboardForecast> {
  // One wide purchase-date window covering every actual/projected row whose competence
  // can fall in months +1..+6 (same lag window the current-month projected uses).
  const range = {
    gte: competenceQueryRange(addMonthsToMonth(currentMonth, 1)).gte,
    lt: competenceQueryRange(addMonthsToMonth(currentMonth, 6)).lt,
  };
  const raw = await prisma.transaction.findMany({
    where: { householdId, date: range },
    select: summaryTransactionSelect,
  });
  const projected = excludeZeroBalanceAdjustments(await projectedInRange(householdId, range, raw), zeroBalanceNames);
  const actuals = excludeZeroBalanceAdjustments(raw, zeroBalanceNames);

  const monthly = Array.from({ length: 6 }, (_, i) => {
    const target = addMonthsToMonth(currentMonth, i + 1);
    const actual = calculateSummary(
      actuals.filter((t) => inCompetenceMonth(t.date, target, t.accountId ? cardById.get(t.accountId) : null))
    );
    const proj = summarizeProjected(
      projected.filter((t) => inCompetenceMonth(new Date(`${t.date}T00:00:00Z`), target, t.account))
    );
    return {
      income: round2(actual.totalIncome + proj.income),
      expense: round2(actual.totalExpense + proj.expense),
    };
  });

  return buildForecast(currentMonth, monthly, currentBalance);
}

/**
 * Shape the forecast response from per-month actual+projected totals (months +1..+6):
 * the headline prediction is next month (+1); each next6Months entry accumulates the
 * predicted balance starting from the current month's balance. Pure.
 */
export function buildForecast(
  currentMonth: string,
  monthly: Array<{ income: number; expense: number }>,
  currentBalance: number
): DashboardForecast {
  const next = monthly[0] ?? { income: 0, expense: 0 };
  let runningBalance = currentBalance;
  const next6Months: ForecastMonthItem[] = monthly.map((m, i) => {
    runningBalance = round2(runningBalance + m.income - m.expense);
    return {
      month: addMonthsToMonth(currentMonth, i + 1),
      predictedIncome: m.income,
      predictedExpense: m.expense,
      predictedBalance: runningBalance,
    };
  });
  return {
    predictedIncome: next.income,
    predictedExpense: next.expense,
    predictedBalance: round2(next.income - next.expense),
    next6Months,
  };
}

/**
 * Calculate spending by category
 */
function calculateCategoryBreakdown(
  transactions: Array<{
    type: string;
    amount: { toNumber: () => number } | number;
    categoryName: string | null;
    attachmentUrl: string | null;
  }>
): CategoryBreakdown[] {
  const categoryMap = new Map<string, { income: number; expense: number }>();

  for (const t of transactions) {
    if (!t.categoryName || !isReportable(t)) continue;

    const amount = typeof t.amount === 'number' ? t.amount : t.amount.toNumber();

    if (!categoryMap.has(t.categoryName)) {
      categoryMap.set(t.categoryName, { income: 0, expense: 0 });
    }

    const cat = categoryMap.get(t.categoryName)!;
    if (t.type === TransactionType.INCOME) {
      cat.income += amount;
    } else if (t.type === TransactionType.EXPENSE) {
      cat.expense += Math.abs(amount);
    }
  }

  return Array.from(categoryMap.entries())
    .map(([name, data]) => ({
      name,
      income: data.income,
      expense: data.expense,
      total: data.income - data.expense,
    }))
    .filter(c => c.income !== 0 || c.expense !== 0)
    .sort((a, b) => b.expense - a.expense);
}

/**
 * Monthly income/expense for the last N months (current month included), oldest first.
 *
 * One grouped query over the whole window instead of a findMany per month. Same filters
 * as the per-month loads: income/expense only (transfers and allocations excluded), all
 * paid states, card purchases included and invoice payments excluded (fdbk #170).
 */
async function getMonthlyAggregates(householdId:string, months:number, currentMonth:string): Promise<MonthlyTotals[]> {
  const { start, endExclusive } = monthWindowDateRange(currentMonth, months);
  const [rows, accounts, customCategories] = await Promise.all([
    prisma.transaction.findMany({ where:{householdId,date:{gte:new Date(new Date(`${start}T00:00:00Z`).getTime()-92*86400000),lt:new Date(`${endExclusive}T00:00:00Z`)},type:{in:[TransactionType.INCOME,TransactionType.EXPENSE]}}, select:{date:true,type:true,amount:true,accountId:true,attachmentUrl:true,categoryName:true} }),
    prisma.account.findMany({where:{householdId},select:{id:true,type:true,closingDay:true,dueDay:true}}),
    prisma.category.findMany({where:{householdId},select:{id:true,name:true}}),
  ]);
  const zeroBalanceNames = zeroBalanceCategoryNames(customCategories);
  const cards=new Map(accounts.map(a=>[a.id,a])); const grouped=new Map<string,MonthlyTypeSumRow>();
  for(const t of rows){ if(!isReportable(t)) continue; if(t.categoryName && zeroBalanceNames.has(t.categoryName)) continue; const d=cardCompetenceDate(t.date,t.accountId?cards.get(t.accountId):null); const month=`${d.getUTCFullYear()}-${String(d.getUTCMonth()+1).padStart(2,'0')}`; const key=`${month}:${t.type}`; const amt=t.amount.toNumber(); const row=grouped.get(key)??{month,type:t.type,total:'0',absTotal:'0'}; row.total=String(Number(row.total)+amt); row.absTotal=String(Number(row.absTotal)+Math.abs(amt)); grouped.set(key,row); }
  return bucketMonthlyTotals([...grouped.values()], currentMonth, months);
}

/**
 * Format monthly comparison data
 */
function formatMonthlyComparison(
  data: Array<{ month: string; income: number; expense: number }>
): MonthlyComparisonItem[] {
  return data.map(d => ({
    month: formatMonthLabel(d.month),
    income: d.income,
    expense: d.expense,
  }));
}

/**
 * Format balance evolution data
 */
function formatBalanceEvolution(
  data: Array<{ month: string; income: number; expense: number }>
): BalanceEvolutionItem[] {
  let runningBalance = 0;
  return data.map(d => {
    runningBalance += d.income - d.expense;
    return {
      month: formatMonthLabel(d.month),
      balance: runningBalance,
    };
  });
}

/**
 * Format month string to short label (e.g., "2024-01" -> "Jan")
 */
function formatMonthLabel(month: string): string {
  const [year, monthNum] = month.split('-').map(Number);
  const date = new Date(year, monthNum - 1, 1);
  return date.toLocaleString('pt-BR', { month: 'short' }).replace('.', '');
}

export interface FixedRule {
  id: string;
  accountId: string;
  categoryName: string;
  description: string | null;
  amount: number;
  frequency: string;
}

/** Occurrences of a rule that can land in one competence month. */
const RULE_OCCURRENCES_PER_MONTH: Record<string, number> = {
  DAILY: 31,
  WEEKLY: 5,
  BIWEEKLY: 3,
  MONTHLY: 1,
  YEARLY: 1,
};

/**
 * Whether an unlinked actual expense is a manual launch of `rule`: same account,
 * category and description, amount close to the rule's. A recurring bill launched
 * ahead of time by hand (the January launch) carries no recurringTransactionId, and
 * its projected twin is deduplicated away, so the link alone read the whole month
 * as variable (fixed 0). The amount tolerance mirrors insights' reality matching —
 * bills drift — while the exact description keeps a same-category purchase out.
 */
function matchesRule(
  t: { accountId?: string | null; categoryName?: string | null; description?: string | null },
  amount: number,
  rule: FixedRule
): boolean {
  const description = normDescription(rule.description);
  return (
    description !== '' &&
    normDescription(t.description) === description &&
    t.accountId === rule.accountId &&
    t.categoryName === rule.categoryName &&
    Math.abs(amount - Math.abs(rule.amount)) <= Math.max(2, Math.abs(rule.amount) * 0.35)
  );
}

/**
 * Fixed vs variable expenses, on the headline basis (actual + projected, competence
 * month): fixed is every recurring expense of the month — already materialized
 * (linked to its rule, or launched by hand matching an active rule, paid or
 * pending) plus the projected occurrences the daily job has not created yet, which
 * arrive deduplicated against the actuals — and variable is the remaining actual
 * expense. fixed + variable is therefore `projected.totalExpense`, not a mix of
 * purchase-date actuals with projections. A rule claims at most its occurrences
 * per month, so a second identical purchase stays variable. Card purchases count
 * in their invoice due month; the invoice payment never counts.
 */
export function calculateFixedVsVariable(
  transactions: Array<{
    type: string;
    amount: { toNumber: () => number } | number;
    attachmentUrl: string | null;
    recurringTransactionId: string | null;
    accountId?: string | null;
    categoryName?: string | null;
    description?: string | null;
  }>,
  projected: Array<{ type: string; amount: number }>,
  rules: FixedRule[] = []
): FixedVsVariable {
  let fixed = 0;
  let variable = 0;
  const ruleCapacity = new Map(
    rules.map((r) => [r.id, RULE_OCCURRENCES_PER_MONTH[r.frequency] ?? 1])
  );
  const claimRule = (rule: FixedRule) => {
    const left = ruleCapacity.get(rule.id) ?? 0;
    if (left <= 0) return false;
    ruleCapacity.set(rule.id, left - 1);
    return true;
  };

  for (const t of transactions) {
    if (t.type !== TransactionType.EXPENSE || !isReportable(t)) continue;

    const amount = Math.abs(typeof t.amount === 'number' ? t.amount : t.amount.toNumber());

    if (t.recurringTransactionId) {
      fixed += amount;
      const rule = rules.find((r) => r.id === t.recurringTransactionId);
      if (rule) claimRule(rule);
    } else if (rules.some((r) => matchesRule(t, amount, r) && claimRule(r))) {
      fixed += amount;
    } else {
      variable += amount;
    }
  }
  for (const p of projected) {
    if (p.type === TransactionType.EXPENSE) fixed += Math.abs(p.amount);
  }

  fixed = round2(fixed);
  variable = round2(variable);
  const total = fixed + variable;
  return {
    fixed,
    variable,
    fixedPercentage: total > 0 ? (fixed / total) * 100 : 0,
    variablePercentage: total > 0 ? (variable / total) * 100 : 0,
  };
}

/**
 * Daily cash flow of `month` from entries already placed on their competence day
 * (invoice due date for card purchases/projected card recurrences, the transaction
 * day otherwise). Actual entries arrive in every paid state — a pending January bill
 * is still January cash flow — and projected recurring occurrences arrive
 * deduplicated against the actuals, so the series totals reconcile with
 * `projected.totalIncome/totalExpense/totalBalance`. Invoice payments, transfers and
 * allocations never count: the purchases they settle already sit on the due date.
 * The balance accumulates from zero on the 1st; max/min are over that cumulative
 * series including the zero opening. Pure.
 */
export function buildDailyCashFlow(
  month: string,
  entries: Array<{
    competenceDate: Date;
    type: string;
    amount: number;
    attachmentUrl: string | null;
  }>
): DashboardDailyCashFlow {
  const [year, monthNum] = month.split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(year!, monthNum!, 0)).getUTCDate();
  const data = Array.from({ length: daysInMonth }, (_, i) => ({
    day: i + 1,
    date: `${month}-${String(i + 1).padStart(2, '0')}`,
    income: 0,
    expense: 0,
    balance: 0,
  }));

  for (const e of entries) {
    if (!isReportable(e)) continue;
    if (e.competenceDate.getUTCFullYear() !== year || e.competenceDate.getUTCMonth() + 1 !== monthNum) continue;
    const day = data[e.competenceDate.getUTCDate() - 1];
    if (!day) continue;
    if (e.type === TransactionType.INCOME) day.income += Math.abs(e.amount);
    else if (e.type === TransactionType.EXPENSE) day.expense += Math.abs(e.amount);
  }

  let running = 0;
  let totalIncome = 0;
  let totalExpense = 0;
  let maxBalance = 0;
  let minBalance = 0;
  for (const day of data) {
    day.income = round2(day.income);
    day.expense = round2(day.expense);
    totalIncome += day.income;
    totalExpense += day.expense;
    running = round2(running + day.income - day.expense);
    day.balance = running;
    if (running > maxBalance) maxBalance = running;
    if (running < minBalance) minBalance = running;
  }

  return {
    month,
    totalIncome: round2(totalIncome),
    totalExpense: round2(totalExpense),
    balance: running,
    maxBalance,
    minBalance,
    data,
  };
}

/**
 * Calculate budget vs realized
 */
function calculateBudgetVsRealized(
  budgets: Array<{
    categoryName: string;
    type: string;
    monthlyLimit: { toNumber: () => number } | number;
  }>,
  transactions: Array<{
    type: string;
    amount: { toNumber: () => number } | number;
    categoryName: string | null;
    attachmentUrl: string | null;
  }>,
  summary: DashboardSummary
): BudgetVsRealized[] {
  // Calculate spending by category
  const categorySpending = new Map<string, number>();
  const categoryIncome = new Map<string, number>();

  for (const t of transactions) {
    if (!t.categoryName || !isReportable(t)) continue;

    const amount = Math.abs(typeof t.amount === 'number' ? t.amount : t.amount.toNumber());

    if (t.type === TransactionType.EXPENSE) {
      categorySpending.set(t.categoryName, (categorySpending.get(t.categoryName) || 0) + amount);
    } else if (t.type === TransactionType.INCOME) {
      categoryIncome.set(t.categoryName, (categoryIncome.get(t.categoryName) || 0) + amount);
    }
  }

  return budgets.map(budget => {
    const budgeted = typeof budget.monthlyLimit === 'number' ? budget.monthlyLimit : budget.monthlyLimit.toNumber();
    const isExpenseBudget = budget.type === CategoryType.EXPENSE || budget.type === 'EXPENSE';
    let spent: number;

    if (budget.categoryName === 'Geral' || budget.categoryName === GENERAL_BUDGET_CATEGORY) {
      // General budget - use total
      spent = isExpenseBudget ? summary.totalExpense : summary.totalIncome;
    } else {
      spent = isExpenseBudget
        ? (categorySpending.get(budget.categoryName) || 0)
        : (categoryIncome.get(budget.categoryName) || 0);
    }

    const percentage = budgeted > 0 ? (spent / budgeted) * 100 : 0;
    const remaining = budgeted - spent;
    const status: 'ok' | 'warning' | 'exceeded' = 
      percentage >= 100 ? 'exceeded' : percentage >= 80 ? 'warning' : 'ok';

    return {
      category: budget.categoryName,
      type: (isExpenseBudget ? 'EXPENSE' : 'INCOME') as 'INCOME' | 'EXPENSE',
      budgeted,
      spent,
      remaining,
      percentage: Math.min(percentage, 1000), // Cap at 1000%
      status,
    };
  }).sort((a, b) => {
    // Sort: exceeded first, then warning, then ok
    const statusOrder = { exceeded: 0, warning: 1, ok: 2 };
    if (statusOrder[a.status] !== statusOrder[b.status]) {
      return statusOrder[a.status] - statusOrder[b.status];
    }
    return b.percentage - a.percentage;
  });
}

function buildHeatmap(transactions: Array<{type:string;amount:{toNumber:()=>number}|number;attachmentUrl:string|null;date:Date;accountId:string|null}>, month:string, cardById:Map<string,{type:string;closingDay:number|null;dueDay:number|null}>) {
  const [year, monthNum] = month.split('-').map(Number);
  const daysInMonth = new Date(year!, monthNum!, 0).getDate();
  const data = Array.from({length:daysInMonth},(_,i)=>({day:i+1,amount:0}));
  for (const t of transactions) {
    if (t.type !== TransactionType.EXPENSE || !isReportable(t)) continue;
    const day = cardCompetenceDate(t.date, t.accountId ? cardById.get(t.accountId) : null).getUTCDate();
    if (data[day-1]) data[day-1]!.amount += Math.abs(typeof t.amount==='number'?t.amount:t.amount.toNumber());
  }
  return { month, data, total: data.reduce((a,d)=>a+d.amount,0), daysInMonth };
}
