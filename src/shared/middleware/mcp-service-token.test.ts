import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

process.env.DATABASE_URL ??= 'postgresql://test:test@localhost:5432/test';
process.env.AUTH_MODE = 'local';
process.env.AUTH_JWT_SECRET ??= 'test-secret-test-secret-test-secret-1234';
const writeToken = `rmcp_svc_${'b'.repeat(43)}`;
process.env.MCP_SERVICE_USER_EMAIL = 'owner@example.test';
process.env.MCP_SERVICE_WRITE_TOKEN_SHA256 = createHash('sha256').update(writeToken).digest('hex');

const { mcpAccessGuard } = await import('./auth.middleware.js');
const { INTERNAL_CALL_HEADER, INTERNAL_CALL_SECRET } = await import('../http/internal-call.js');

function request(method: string, url: string, internal = false, token = `rmcp_svc_${'a'.repeat(43)}`) {
  return {
    method,
    routeOptions: { url },
    headers: {
      authorization: `Bearer ${token}`,
      ...(internal ? { [INTERNAL_CALL_HEADER]: INTERNAL_CALL_SECRET } : {}),
    },
  } as never;
}
const reply = { header: () => reply } as never;

test('service token externally reaches only /mcp; internal MCP calls are read-only', async () => {
  await mcpAccessGuard(request('POST', '/mcp'), reply);
  await assert.rejects(() => mcpAccessGuard(request('GET', '/accounts'), reply), /only available through MCP/);
  await assert.rejects(() => mcpAccessGuard(request('GET', '/auth/me'), reply), /only available through MCP/);
  await mcpAccessGuard(request('GET', '/accounts', true), reply);
  await assert.rejects(() => mcpAccessGuard(request('POST', '/transactions', true), reply), /read-only/);
  await assert.rejects(() => mcpAccessGuard(request('GET', '/oauth/connections', true), reply), /not available/);
});

test('separate write token may write internally but remains MCP-only and blocklisted', async () => {
  await mcpAccessGuard(request('POST', '/mcp', false, writeToken), reply);
  await assert.rejects(
    () => mcpAccessGuard(request('POST', '/transactions', false, writeToken), reply),
    /only available through MCP/
  );
  await mcpAccessGuard(request('POST', '/transactions', true, writeToken), reply);
  await mcpAccessGuard(request('DELETE', '/transactions/:id', true, writeToken), reply);
  await assert.rejects(
    () => mcpAccessGuard(request('DELETE', '/users/me', true, writeToken), reply),
    /not available/
  );
  await assert.rejects(
    () => mcpAccessGuard(request('GET', '/oauth/connections', true, writeToken), reply),
    /not available/
  );
});
