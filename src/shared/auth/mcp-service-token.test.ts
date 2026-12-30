import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

process.env.DATABASE_URL ??= 'postgresql://test:test@localhost:5432/test';

const { getMcpServiceTokenScopes, resolveMcpServiceIdentity, resolveMcpServiceUser, verifyMcpServiceToken } = await import('./mcp-service-token.js');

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

const writeToken = `rmcp_svc_${'b'.repeat(43)}`;
const bothConfig = {
  ...config,
  writeTokenSha256: createHash('sha256').update(writeToken).digest('hex'),
};

test('write access requires its separate token and never upgrades the read token', async () => {
  assert.deepEqual(getMcpServiceTokenScopes(token, bothConfig), ['read']);
  assert.deepEqual(getMcpServiceTokenScopes(writeToken, bothConfig), ['read', 'write']);
  assert.deepEqual(getMcpServiceTokenScopes(writeToken, config), []);
  assert.equal(verifyMcpServiceToken(writeToken, bothConfig), true);

  const identity = await resolveMcpServiceIdentity(writeToken, bothConfig, async (email) => ({
    firebaseUid: 'local:owner',
    email,
  }));
  assert.deepEqual(identity?.scopes, ['read', 'write']);
});

test('opt-in expiry: expired service tokens grant nothing', () => {
  const now = new Date('2027-01-01T00:00:00Z');
  const expired = { ...bothConfig, tokenExpiresAt: '2026-12-31T00:00:00Z', writeTokenExpiresAt: '2026-12-31T00:00:00Z' };
  assert.deepEqual(getMcpServiceTokenScopes(token, expired, now), []);
  assert.deepEqual(getMcpServiceTokenScopes(writeToken, expired, now), []);
  const fresh = { ...bothConfig, tokenExpiresAt: '2027-06-01T00:00:00Z' };
  assert.deepEqual(getMcpServiceTokenScopes(token, fresh, now), ['read']);
  // Unparseable expiry fails closed; read expiry never affects the write token.
  assert.deepEqual(getMcpServiceTokenScopes(token, { ...bothConfig, tokenExpiresAt: 'not-a-date' }, now), []);
  assert.deepEqual(getMcpServiceTokenScopes(writeToken, { ...bothConfig, tokenExpiresAt: '2020-01-01T00:00:00Z' }, now), ['read', 'write']);
});

test('identical read/write hashes fail closed', () => {
  const same = { ...config, writeTokenSha256: config.tokenSha256 };
  assert.deepEqual(getMcpServiceTokenScopes(token, same), []);
  assert.equal(verifyMcpServiceToken(token, same), false);
});
