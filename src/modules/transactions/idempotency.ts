import { createHash, timingSafeEqual } from 'node:crypto';

/**
 * Client-generated idempotency keys (`clientId`) for transaction writes.
 *
 * Clients with an offline outbox retry a create when the response is lost. The key is stored
 * in `transactions.client_id` (unique per household), so a retry returns the row created by
 * the first attempt instead of creating a duplicate and applying the balance change twice.
 *
 * The first payload's fingerprint is stored alongside the key. Reusing the key with a
 * different payload is a client bug (or a queue entry edited after a lost response), so it
 * is rejected with 409 instead of silently returning a transaction the client did not ask
 * for in that request.
 */

/** Local calendar day (`YYYY-MM-DD`) for a Date, matching localDateSchema's normalization. */
export function fingerprintDate(value: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
}

/**
 * Stable JSON for fingerprinting: object keys sorted, `undefined` object fields dropped
 * (callers normalize optional fields to null first when absence must be explicit), Dates
 * reduced to their local calendar day and -0 to 0. Array order is preserved; callers sort
 * arrays whose order carries no meaning (e.g. splits) before fingerprinting.
 */
export function canonicalPayloadJson(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (value instanceof Date) return JSON.stringify(fingerprintDate(value));
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('Cannot fingerprint a non-finite number');
    return JSON.stringify(Object.is(value, -0) ? 0 : value);
  }
  if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalPayloadJson).join(',')}]`;
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalPayloadJson(v)}`).join(',')}}`;
  }
  throw new TypeError(`Cannot fingerprint a ${typeof value}`);
}

/**
 * SHA-256 fingerprint of one create payload, domain-separated by endpoint kind and
 * household so the same fields under another kind/household never compare equal.
 */
export function clientPayloadFingerprint(kind: string, householdId: string, payload: unknown): string {
  return createHash('sha256')
    .update(`recta-client-payload:v1:${kind}:${householdId}:${canonicalPayloadJson(payload)}`)
    .digest('hex');
}

/**
 * Whether a stored fingerprint accepts this replay. A null stored fingerprint is a row
 * created before fingerprints existed (its original payload is unknown), so the replay
 * stays unverified instead of guessing from fields that may since have been edited.
 */
export function clientPayloadMatches(stored: string | null | undefined, expected: string): boolean {
  if (!stored) return true;
  const a = Buffer.from(stored);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export interface IdempotentResult<T> {
  result: T;
  /** true when an earlier request with the same clientId had already created it */
  replayed: boolean;
}

/** Prisma unique-constraint violation (P2002). */
export function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 'P2002';
}

/**
 * Runs `create` unless `find` already resolves the clientId. `create` must persist the clientId
 * inside its database transaction: when two identical requests race past the lookup, the loser
 * hits the unique constraint, its transaction (balance updates included) rolls back, and it
 * returns the winner's row.
 */
export async function withClientId<T>(options: {
  clientId?: string;
  find: (clientId: string) => Promise<T | null>;
  create: () => Promise<T>;
}): Promise<IdempotentResult<T>> {
  const { clientId, find, create } = options;
  if (!clientId) {
    return { result: await create(), replayed: false };
  }

  const existing = await find(clientId);
  if (existing) {
    return { result: existing, replayed: true };
  }

  try {
    return { result: await create(), replayed: false };
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    const winner = await find(clientId);
    if (!winner) throw err;
    return { result: winner, replayed: true };
  }
}
