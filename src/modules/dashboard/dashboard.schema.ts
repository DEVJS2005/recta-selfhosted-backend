import { z } from 'zod';

/**
 * Dashboard overview query parameters
 */
export const dashboardOverviewQuerySchema = z.object({
  householdId: z.string().uuid(),
  month: z.string().regex(/^\d{4}-\d{2}$/, 'Month must be in YYYY-MM format'),
});

export type DashboardOverviewQuery = z.infer<typeof dashboardOverviewQuerySchema>;

/**
 * Dashboard overview response types
 */
export interface DashboardSummary {
  totalIncome: number;
  totalExpense: number;
  balance: number;
}

export interface DashboardTrend {
  incomeChange: number;
  expenseChange: number;
  balanceChange: number;
  incomeTrend: 'up' | 'down' | 'stable';
  expenseTrend: 'up' | 'down' | 'stable';
}

export interface ForecastMonthItem {
  month: string;
  predictedIncome: number;
  predictedExpense: number;
  predictedBalance: number;
}

export interface DashboardForecast {
  predictedIncome: number;
  predictedExpense: number;
  predictedBalance: number;
  next6Months: ForecastMonthItem[];
}

export interface CategoryBreakdown {
  name: string;
  income: number;
  expense: number;
  total: number;
}

export interface MonthlyComparisonItem {
  month: string;
  income: number;
  expense: number;
}

export interface BalanceEvolutionItem {
  month: string;
  balance: number;
}

export interface FixedVsVariable {
  fixed: number;
  variable: number;
  fixedPercentage: number;
  variablePercentage: number;
}

export interface BudgetVsRealized {
  category: string;
  type: 'INCOME' | 'EXPENSE';
  budgeted: number;
  spent: number;
  remaining: number;
  percentage: number;
  status: 'ok' | 'warning' | 'exceeded';
}

export interface DashboardHeatmapDay {
  day: number;
  amount: number;
}

export interface DashboardProjected {
  income: number; expense: number; balance: number; count: number;
  totalIncome: number; totalExpense: number; totalBalance: number;
  transactions: Array<{ id: string; projected: true; recurringTransactionId: string; date: string; competenceDate: string; type: string; amount: number; categoryName: string; description: string | null; accountId: string }>;
}

export interface DailyCashFlowDay {
  day: number;
  date: string;
  income: number;
  expense: number;
  /** Cumulative income - expense from the 1st of the month through this day. */
  balance: number;
}

/**
 * Daily cash flow of the viewed month, on the same basis as the headline totals
 * (`projected.totalIncome/totalExpense/totalBalance`): actual transactions in every
 * paid state (pending included) plus projected recurring occurrences, deduplicated,
 * card purchases on their invoice due date, invoice payments excluded. The balance
 * accumulates from zero at the start of the month, so the last day's balance is the
 * month balance; anchoring it to an account balance is the client's choice.
 */
export interface DashboardDailyCashFlow {
  month: string;
  totalIncome: number;
  totalExpense: number;
  balance: number;
  maxBalance: number;
  minBalance: number;
  data: DailyCashFlowDay[];
}
export interface DashboardOverviewResponse {
  summary: DashboardSummary;
  projected: DashboardProjected;
  trend: DashboardTrend;
  forecast: DashboardForecast;
  categoryBreakdown: CategoryBreakdown[];
  monthlyComparison: MonthlyComparisonItem[];
  balanceEvolution: BalanceEvolutionItem[];
  fixedVsVariable: FixedVsVariable;
  dailyCashFlow: DashboardDailyCashFlow;
  budgetVsRealized: BudgetVsRealized[];
  heatmap: {
    month: string;
    data: DashboardHeatmapDay[];
    total: number;
    daysInMonth: number;
  };
}
