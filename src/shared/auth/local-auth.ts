import crypto from 'node:crypto';

/**
 * Local auth primitives for self-hosted deploys without Firebase (ADR-0004).
 * Dependency-free: password hashing via scrypt and HS256 JWTs via HMAC, both from
 * Node's built-in `crypto`. Never logs secrets or password material.
 */

// scrypt parameters (cost). 128 * N * r bytes of memory ≈ 16 MiB here.
const SCRYPT_N = 16384;
const SCRYPT_r = 8;
const SCRYPT_p = 1;
const SCRYPT_KEYLEN = 64;

/** Hash a plaintext password into a self-describing `scrypt$N$r$p$salt$hash` string. */
export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_r,
    p: SCRYPT_p,
  });
  return [
    'scrypt',
    SCRYPT_N,
    SCRYPT_r,
    SCRYPT_p,
    salt.toString('base64'),
    hash.toString('base64'),
  ].join('$');
}

/** Verify a plaintext password against a stored `scrypt$...` hash. Constant-time. */
export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const N = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  if (!Number.isInteger(N) || !Number.isInteger(r) || !Number.isInteger(p)) return false;
  let salt: Buffer;
  let expected: Buffer;
  try {
    salt = Buffer.from(parts[4], 'base64');
    expected = Buffer.from(parts[5], 'base64');
  } catch {
    return false;
  }
  const actual = crypto.scryptSync(password, salt, expected.length, { N, r, p });
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

export interface JwtPayload {
  /** Subject: the user's firebaseUid (for local users, `local:<uuid>`). */
  sub: string;
  email: string;
  email_verified: boolean;
  /** Token version at issuance; must match User.tokenVersion (revocation). */
  tv?: number;
  iat?: number;
  exp?: number;
}

function base64url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

/** Sign an HS256 JWT with the given secret and TTL (seconds). */
export function signJwt(
  payload: Omit<JwtPayload, 'iat' | 'exp'>,
  secret: string,
  ttlSeconds: number
): string {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: 'HS256', typ: 'JWT' };
  const body: JwtPayload = { ...payload, iat: now, exp: now + ttlSeconds };
  const signingInput = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(body))}`;
  const signature = crypto.createHmac('sha256', secret).update(signingInput).digest('base64url');
  return `${signingInput}.${signature}`;
}

export interface VerifyJwtOptions {
  /** Injectable clock (seconds since epoch) for tests. */
  nowSeconds?: number;
  /** Reject tokens whose exp-iat exceeds this, even if correctly signed. */
  maxTtlSeconds?: number;
}

/**
 * Verify an HS256 JWT and return its payload. Strict/fail-closed: the header
 * must declare alg=HS256/typ=JWT (no alg confusion), exp is required and must
 * be in the future, iat must not be in the future (60s clock skew), and
 * sub/email/tv must be well-formed. Throws on any violation.
 */
export function verifyJwt(token: string, secret: string, options: VerifyJwtOptions = {}): JwtPayload {
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('Malformed token');
  const [headerB64, payloadB64, signatureB64] = parts;

  let header: { alg?: unknown; typ?: unknown };
  try {
    header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8'));
  } catch {
    throw new Error('Malformed header');
  }
  if (header.alg !== 'HS256' || header.typ !== 'JWT') {
    throw new Error('Unexpected alg/typ');
  }

  const signingInput = `${headerB64}.${payloadB64}`;
  const expected = crypto.createHmac('sha256', secret).update(signingInput).digest('base64url');

  const given = Buffer.from(signatureB64);
  const want = Buffer.from(expected);
  if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) {
    throw new Error('Invalid signature');
  }

  let payload: JwtPayload;
  try {
    payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as JwtPayload;
  } catch {
    throw new Error('Malformed payload');
  }

  const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (typeof payload.sub !== 'string' || payload.sub.length === 0) throw new Error('Missing sub');
  if (typeof payload.email !== 'string' || payload.email.length === 0) throw new Error('Missing email');
  if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp)) throw new Error('Missing exp');
  if (payload.exp <= now) throw new Error('Token expired');
  if (payload.iat !== undefined) {
    if (typeof payload.iat !== 'number' || !Number.isFinite(payload.iat)) throw new Error('Invalid iat');
    if (payload.iat > now + 60) throw new Error('Token issued in the future');
    if (options.maxTtlSeconds !== undefined && payload.exp - payload.iat > options.maxTtlSeconds) {
      throw new Error('Token TTL exceeds maximum');
    }
  }
  if (payload.tv !== undefined && (!Number.isInteger(payload.tv) || payload.tv < 0)) {
    throw new Error('Invalid tv');
  }
  return payload;
}
