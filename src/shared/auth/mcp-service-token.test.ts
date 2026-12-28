import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

process.env.DATABASE_URL ??= 'postgresql://test:test@localhost:5432/test';

const { resolveMcpServiceUser, verifyMcpServiceToken } = await import('./mcp-service-token.js');

const token = `rmcp_svc_${'a'.repeat(43)}`;
const config = {
  tokenSha256: createHash('sha256').update(token).digest('hex'),
  userEmail: 'owner@example.test',
};

test('service token verifies only against its configured hash and user', async () => {
  assert.equal(verifyMcpServiceToken(token, config), true);
  assert.equal(verifyMcpServiceToken(`${token}x`, config), false);
  assert.equal(verifyMcpServiceToken('rmcp_svc_short', config), false);
  assert.equal(verifyMcpServiceToken(token, { tokenSha256: config.tokenSha256 }), false);
  assert.equal(verifyMcpServiceToken(token, {}), false);

  const user = await resolveMcpServiceUser(token, config, async (email) => {
    assert.equal(email, 'owner@example.test');
    return { firebaseUid: 'local:owner', email };
  });
  assert.deepEqual(user, { firebaseUid: 'local:owner', email: 'owner@example.test' });
  assert.equal(await resolveMcpServiceUser('rmcp_svc_wrong', config, async () => {
    throw new Error('must not lookup');
  }), null);
});
