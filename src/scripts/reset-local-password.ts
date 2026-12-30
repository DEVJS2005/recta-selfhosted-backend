/**
 * Administrative password reset for local auth (no email sender in self-host).
 * Usage: DATABASE_URL=... npx tsx src/scripts/reset-local-password.ts <email>
 * Reads the new password from stdin so it never lands in shell history.
 */
import { createInterface } from 'node:readline';
import { prisma } from '../shared/db/prisma.js';
import { hashPassword } from '../shared/auth/local-auth.js';

const email = process.argv[2];
if (!email) {
  console.error('usage: reset-local-password <email>  (password via stdin)');
  process.exit(2);
}
const rl = createInterface({ input: process.stdin });
const password = (await new Promise<string>((resolve) => rl.once('line', resolve))).trim();
rl.close();
if (password.length < 8) {
  console.error('password must be at least 8 characters');
  process.exit(2);
}
try {
  const user = await prisma.user.findUnique({ where: { email }, select: { id: true } });
  if (!user) {
    console.error(`no user with email ${email}`);
    process.exit(1);
  }
  // Bumping tokenVersion revokes every local JWT issued before the reset.
  await prisma.user.update({
    where: { email },
    data: { passwordHash: hashPassword(password), tokenVersion: { increment: 1 } },
  });
  console.log(`password reset for ${email}`);
} finally {
  await prisma.$disconnect();
}
