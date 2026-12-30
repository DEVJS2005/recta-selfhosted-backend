import { test } from 'node:test';
import assert from 'node:assert/strict';
import { updateUserPreferencesSchema } from './users.schema.js';

test('avatarUrl aceita URL https', () => {
  const parsed = updateUserPreferencesSchema.parse({
    avatarUrl: 'https://example.com/avatar.png',
  });
  assert.equal(parsed.avatarUrl, 'https://example.com/avatar.png');
});

test('avatarUrl aceita null para remover', () => {
  const parsed = updateUserPreferencesSchema.parse({ avatarUrl: null });
  assert.equal(parsed.avatarUrl, null);
});

test('avatarUrl rejeita credenciais embutidas (userinfo)', () => {
  for (const avatarUrl of [
    'https://user:pass@example.com/avatar.png',
    'https://example.com@evil.example/avatar.png',
  ]) {
    assert.equal(
      updateUserPreferencesSchema.safeParse({ avatarUrl }).success,
      false,
      avatarUrl,
    );
  }
});

test('avatarUrl rejeita http, javascript: e data:', () => {
  for (const avatarUrl of [
    'http://example.com/avatar.png',
    'javascript:alert(1)',
    'data:image/png;base64,AAAA',
  ]) {
    assert.equal(
      updateUserPreferencesSchema.safeParse({ avatarUrl }).success,
      false,
      avatarUrl,
    );
  }
});
