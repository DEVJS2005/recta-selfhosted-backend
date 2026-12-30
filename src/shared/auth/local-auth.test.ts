import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { signJwt, verifyJwt } from './local-auth.js';

const SECRET = 'test-secret-at-least-32-characters-long';
const now = Math.floor(Date.now() / 1000);

function craft(header: object, payload: object, secret = SECRET): string {
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const input = `${b64(header)}.${b64(payload)}`;
  const sig = crypto.createHmac('sha256', secret).update(input).digest('base64url');
  return `${input}.${sig}`;
}

test('sign/verify roundtrip keeps tv', () => {
  const token = signJwt({ sub: 'local:1', email: 'a@b.c', email_verified: true, tv: 3 }, SECRET, 3600);
  const payload = verifyJwt(token, SECRET);
  assert.equal(payload.sub, 'local:1');
  assert.equal(payload.tv, 3);
  assert.ok(payload.exp && payload.exp > now);
});

test('rejects alg confusion (none/HS384) even with a valid HMAC', () => {
  const payload = { sub: 'local:1', email: 'a@b.c', email_verified: true, tv: 0, iat: now, exp: now + 3600 };
  assert.throws(() => verifyJwt(craft({ alg: 'none', typ: 'JWT' }, payload), SECRET));
  assert.throws(() => verifyJwt(craft({ alg: 'HS384', typ: 'JWT' }, payload), SECRET));
  assert.throws(() => verifyJwt(craft({ alg: 'HS256', typ: 'at+jwt' }, payload), SECRET));
});

test('exp is required and enforced', () => {
  const base = { sub: 'local:1', email: 'a@b.c', email_verified: true, tv: 0, iat: now };
  assert.throws(() => verifyJwt(craft({ alg: 'HS256', typ: 'JWT' }, base), SECRET));
  assert.throws(() => verifyJwt(craft({ alg: 'HS256', typ: 'JWT' }, { ...base, exp: now - 1 }), SECRET));
});

test('future iat and over-long TTL are rejected', () => {
  const base = { sub: 'local:1', email: 'a@b.c', email_verified: true, tv: 0 };
  assert.throws(() =>
    verifyJwt(craft({ alg: 'HS256', typ: 'JWT' }, { ...base, iat: now + 3600, exp: now + 7200 }), SECRET)
  );
  const long = craft({ alg: 'HS256', typ: 'JWT' }, { ...base, iat: now, exp: now + 30 * 24 * 3600 });
  assert.throws(() => verifyJwt(long, SECRET, { maxTtlSeconds: 7 * 24 * 3600 }));
  assert.equal(verifyJwt(long, SECRET).sub, 'local:1');
});

test('tampered payload and wrong secret are rejected', () => {
  const token = signJwt({ sub: 'local:1', email: 'a@b.c', email_verified: true, tv: 0 }, SECRET, 3600);
  const [h, , s] = token.split('.');
  const forged = Buffer.from(JSON.stringify({ sub: 'local:2', email: 'a@b.c', exp: now + 3600 })).toString('base64url');
  assert.throws(() => verifyJwt(`${h}.${forged}.${s}`, SECRET));
  assert.throws(() => verifyJwt(token, 'another-secret-at-least-32-characters'));
});
