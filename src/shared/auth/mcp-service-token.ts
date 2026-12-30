import { createHash, timingSafeEqual } from 'node:crypto';
import { prisma } from '../db/prisma.js';
import { env } from '../config/env.js';

export const MCP_SERVICE_TOKEN_PREFIX = 'rmcp_svc_';
const MIN_SECRET_LENGTH = 32;

export interface McpServiceTokenConfig {
  /** SHA-256 of the read-only service token. */
  tokenSha256?: string;
  /** SHA-256 of the separate read/write service token. */
  writeTokenSha256?: string;
  userEmail?: string;
  /** Optional expiry of the read-only token (opt-in rotation deadline). */
  tokenExpiresAt?: Date | string;
  /** Optional expiry of the read/write token. */
  writeTokenExpiresAt?: Date | string;
}

export type McpServiceScope = 'read' | 'write';

export interface McpServiceIdentity {
  user: McpServiceUser;
  scopes: McpServiceScope[];
}

export interface McpServiceUser {
  firebaseUid: string;
  email: string;
}

export function isMcpServiceToken(token: string): boolean {
  return token.startsWith(MCP_SERVICE_TOKEN_PREFIX);
}

function defaultConfig(): McpServiceTokenConfig {
  return {
    tokenSha256: env.MCP_SERVICE_TOKEN_SHA256,
    writeTokenSha256: env.MCP_SERVICE_WRITE_TOKEN_SHA256,
    userEmail: env.MCP_SERVICE_USER_EMAIL,
    tokenExpiresAt: env.MCP_SERVICE_TOKEN_EXPIRES_AT,
    writeTokenExpiresAt: env.MCP_SERVICE_WRITE_TOKEN_EXPIRES_AT,
  };
}

function hashMatches(actual: Buffer, expectedHex?: string): boolean {
  if (!expectedHex) return false;
  const expected = Buffer.from(expectedHex, 'hex');
  return expected.length === actual.length && timingSafeEqual(actual, expected);
}

/**
 * Scopes granted to a service token. The read and write tokens are separate credentials:
 * configuring write access never upgrades the existing read-only token. Both hashes are
 * compared for every well-formed token, and identical read/write hashes fail closed.
 */
function notExpired(expiresAt: Date | string | undefined, now: Date): boolean {
  if (expiresAt === undefined) return true;
  const at = expiresAt instanceof Date ? expiresAt : new Date(expiresAt);
  // An unparseable expiry fails closed.
  return Number.isFinite(at.getTime()) && now.getTime() < at.getTime();
}

export function getMcpServiceTokenScopes(
  token: string,
  config: McpServiceTokenConfig = defaultConfig(),
  now: Date = new Date()
): McpServiceScope[] {
  if (!config.userEmail || !isMcpServiceToken(token)) return [];
  if (token.length < MCP_SERVICE_TOKEN_PREFIX.length + MIN_SECRET_LENGTH || token.length > 512) return [];
  if (
    config.tokenSha256 &&
    config.writeTokenSha256 &&
    config.tokenSha256.toLowerCase() === config.writeTokenSha256.toLowerCase()
  ) return [];
  const actual = createHash('sha256').update(token, 'utf8').digest();
  const read = hashMatches(actual, config.tokenSha256) && notExpired(config.tokenExpiresAt, now);
  const write = hashMatches(actual, config.writeTokenSha256) && notExpired(config.writeTokenExpiresAt, now);
  if (write) return ['read', 'write'];
  if (read) return ['read'];
  return [];
}

/** Constant-time check against either configured service-token hash. */
export function verifyMcpServiceToken(
  token: string,
  config: McpServiceTokenConfig = defaultConfig()
): boolean {
  return getMcpServiceTokenScopes(token, config).length > 0;
}

export async function resolveMcpServiceIdentity(
  token: string,
  config: McpServiceTokenConfig = defaultConfig(),
  findUser: (email: string) => Promise<McpServiceUser | null> = async (email) =>
    prisma.user.findUnique({ where: { email }, select: { firebaseUid: true, email: true } })
): Promise<McpServiceIdentity | null> {
  const scopes = getMcpServiceTokenScopes(token, config);
  if (scopes.length === 0 || !config.userEmail) return null;
  const user = await findUser(config.userEmail);
  return user ? { user, scopes } : null;
}

export async function resolveMcpServiceUser(
  token: string,
  config: McpServiceTokenConfig = defaultConfig(),
  findUser: (email: string) => Promise<McpServiceUser | null> = async (email) =>
    prisma.user.findUnique({ where: { email }, select: { firebaseUid: true, email: true } })
): Promise<McpServiceUser | null> {
  return (await resolveMcpServiceIdentity(token, config, findUser))?.user ?? null;
}
