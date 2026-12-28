import { createHash, timingSafeEqual } from 'node:crypto';
import { prisma } from '../db/prisma.js';
import { env } from '../config/env.js';

export const MCP_SERVICE_TOKEN_PREFIX = 'rmcp_svc_';
const MIN_SECRET_LENGTH = 32;

export interface McpServiceTokenConfig {
  tokenSha256?: string;
  userEmail?: string;
}

export interface McpServiceUser {
  firebaseUid: string;
  email: string;
}

export function isMcpServiceToken(token: string): boolean {
  return token.startsWith(MCP_SERVICE_TOKEN_PREFIX);
}

/** Constant-time check against the SHA-256 configured in the environment. */
export function verifyMcpServiceToken(
  token: string,
  config: McpServiceTokenConfig = {
    tokenSha256: env.MCP_SERVICE_TOKEN_SHA256,
    userEmail: env.MCP_SERVICE_USER_EMAIL,
  }
): boolean {
  if (!config.tokenSha256 || !config.userEmail || !isMcpServiceToken(token)) return false;
  if (token.length < MCP_SERVICE_TOKEN_PREFIX.length + MIN_SECRET_LENGTH || token.length > 512) return false;
  const actual = createHash('sha256').update(token, 'utf8').digest();
  const expected = Buffer.from(config.tokenSha256, 'hex');
  return expected.length === actual.length && timingSafeEqual(actual, expected);
}

export async function resolveMcpServiceUser(
  token: string,
  config: McpServiceTokenConfig = {
    tokenSha256: env.MCP_SERVICE_TOKEN_SHA256,
    userEmail: env.MCP_SERVICE_USER_EMAIL,
  },
  findUser: (email: string) => Promise<McpServiceUser | null> = async (email) =>
    prisma.user.findUnique({ where: { email }, select: { firebaseUid: true, email: true } })
): Promise<McpServiceUser | null> {
  if (!verifyMcpServiceToken(token, config) || !config.userEmail) return null;
  return findUser(config.userEmail);
}
