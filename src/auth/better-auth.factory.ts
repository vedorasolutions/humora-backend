import { prismaAdapter } from '@better-auth/prisma-adapter';
import { betterAuth } from 'better-auth/minimal';
import type { PrismaClient } from '@prisma/client';

export interface BetterAuthConfiguration {
  secret: string;
  baseURL: string;
  trustedOrigins: readonly string[];
}

export function createBetterAuth(
  database: PrismaClient,
  configuration: BetterAuthConfiguration,
) {
  return betterAuth({
    appName: 'HUMORA HRMS',
    basePath: '/api/v1/auth',
    baseURL: configuration.baseURL,
    secret: configuration.secret,
    trustedOrigins: [...configuration.trustedOrigins],
    database: prismaAdapter(database, { provider: 'postgresql' }),
    session: {
      additionalFields: {
        tenantId: { type: 'string', required: true, input: false },
        membershipId: { type: 'string', required: true, input: false },
        authVersion: { type: 'number', required: true, input: false },
        absoluteExpiresAt: { type: 'date', required: true, input: false },
      },
    },
    emailAndPassword: { enabled: false },
  });
}
