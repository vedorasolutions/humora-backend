import { createHash, randomBytes } from 'node:crypto';
import { Prisma } from '@prisma/client';
import type { AuthDatabaseService } from '../database/auth-database.service.js';

export const INVITATION_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;

export function createInvitationToken(): {
  rawToken: string;
  tokenHash: string;
  expiresAt: Date;
} {
  const rawToken = randomBytes(32).toString('base64url');
  const tokenHash = createHash('sha256').update(rawToken).digest('hex');
  const expiresAt = new Date(Date.now() + INVITATION_LIFETIME_MS);
  return { rawToken, tokenHash, expiresAt };
}

export function isPrismaUniqueViolation(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002'
  );
}

export async function findOrCreateUser(
  authDatabase: AuthDatabaseService,
  email: string,
  name: string,
): Promise<{ id: string }> {
  const normalizedEmail = email.trim().toLowerCase();
  const existing = await authDatabase.user.findUnique({
    where: { email: normalizedEmail },
    select: { id: true },
  });
  if (existing) {
    return existing;
  }

  try {
    return await authDatabase.user.create({
      data: { email: normalizedEmail, name: name.trim(), emailVerified: false },
      select: { id: true },
    });
  } catch (error) {
    if (isPrismaUniqueViolation(error)) {
      const racedUser = await authDatabase.user.findUnique({
        where: { email: normalizedEmail },
        select: { id: true },
      });
      if (racedUser) {
        return racedUser;
      }
    }
    throw error;
  }
}
