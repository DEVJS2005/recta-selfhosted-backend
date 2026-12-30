import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SAFE_USER_SELECT } from './safe-user-select.js';

test('safe user select never includes credentials or telemetry', () => {
  const keys = Object.keys(SAFE_USER_SELECT);
  for (const forbidden of [
    'passwordHash',
    'lastClientPlatform',
    'lastAppVersion',
    'lastAppBuild',
    'lastSeenAt',
  ]) {
    assert.ok(!keys.includes(forbidden), forbidden);
  }
});

test('safe user select keeps the public profile/preference fields', () => {
  for (const expected of ['id', 'firebaseUid', 'email', 'displayName', 'avatarUrl', 'createdAt']) {
    assert.equal(SAFE_USER_SELECT[expected as keyof typeof SAFE_USER_SELECT], true, expected);
  }
});
