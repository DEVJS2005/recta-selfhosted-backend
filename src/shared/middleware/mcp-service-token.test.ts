import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.DATABASE_URL ??= 'postgresql://test:test@localhost:5432/test';
process.env.AUTH_MODE = 'local';
process.env.AUTH_JWT_SECRET ??= 'test-secret-test-secret-test-secret-1234';

const { mcpAccessGuard } = await import('./auth.middleware.js');
const { INTERNAL_CALL_HEADER, INTERNAL_CALL_SECRET } = await import('../http/internal-call.js');

function request(method: string, url: string, internal = false) {
  return {
    method,
    routeOptions: { url },
    headers: {
      authorization: `Bearer rmcp_svc_${'a'.repeat(43)}`,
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
