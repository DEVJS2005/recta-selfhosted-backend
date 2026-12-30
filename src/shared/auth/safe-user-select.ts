import type { Prisma } from '../../generated/prisma/client.js';

/**
 * The only user fields that may leave the backend in a response.
 *
 * GET /users/me serializes the row returned by getUserByFirebaseUid, and a
 * read-only MCP token can reach that route too, so the select is an allowlist:
 * passwordHash and client telemetry are never selected. Add new public
 * preference fields here, never credential/internal columns.
 */
export const SAFE_USER_SELECT = {
  id: true,
  firebaseUid: true,
  email: true,
  displayName: true,
  avatarUrl: true,
  isPremium: true,
  onboardingCompleted: true,
  onboardingRestartedAt: true,
  theme: true,
  baseCurrency: true,
  locale: true,
  country: true,
  referralCode: true,
  dashboardPreferences: true,
  lastRecurringProcessedMonth: true,
  lastRecurringProcessedAt: true,
  preferencesUpdatedAt: true,
  createdAt: true,
  updatedAt: true,
} as const satisfies Prisma.UserSelect;

export type SafeUser = Prisma.UserGetPayload<{ select: typeof SAFE_USER_SELECT }>;
