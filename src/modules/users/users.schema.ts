import { z } from 'zod';

/**
 * Dashboard widget configuration
 */
export const widgetConfigSchema = z.object({
  id: z.enum([
    'creditCards',
    'trends',
    'forecast',
    'savingsGoals',
    'projectedBalance',
    'balanceEvolution',
    'monthlyComparison',
    'insights',
    'budgetVsRealized',
    'fixedVsVariable',
    'dailyCashFlow',
    'spendingHeatmap',
  ]),
  enabled: z.boolean(),
  order: z.number().int().min(0),
});

/**
 * Dashboard preferences
 */
export const dashboardPreferencesSchema = z.object({
  widgets: z.array(widgetConfigSchema),
  updatedAt: z.coerce.date().optional(),
});

/**
 * Avatar URL: https only, no embedded credentials (userinfo can disguise the
 * real host, e.g. https://trusted.example@evil.example/avatar.png).
 */
export function isSafeAvatarUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === 'https:' &&
      url.hostname.length > 0 &&
      url.username === '' &&
      url.password === ''
    );
  } catch {
    return false;
  }
}

/**
 * Update user preferences input
 */
export const updateUserPreferencesSchema = z.object({
  displayName: z.string().min(1).max(100).optional(),
  // Avatar por URL: somente https sem credenciais embutidas; null remove.
  avatarUrl: z
    .string()
    .max(2048)
    .url()
    .refine(isSafeAvatarUrl, {
      message: 'avatarUrl must be an https URL without embedded credentials',
    })
    .nullable()
    .optional(),
  onboardingCompleted: z.boolean().optional(),
  onboardingRestartedAt: z.coerce.date().optional().nullable(),
  theme: z.enum(['light', 'dark']).optional(),
  baseCurrency: z.string().length(3).optional(),
  locale: z.string().max(10).optional(),
  country: z.string().length(2).optional(),
  dashboardPreferences: dashboardPreferencesSchema.optional(),
  lastRecurringProcessedMonth: z.string().regex(/^\d{4}-\d{2}$/).optional().nullable(),
  lastRecurringProcessedAt: z.coerce.date().optional().nullable(),
});

export type UpdateUserPreferencesInput = z.infer<typeof updateUserPreferencesSchema>;
export type DashboardPreferences = z.infer<typeof dashboardPreferencesSchema>;
export type WidgetConfig = z.infer<typeof widgetConfigSchema>;





