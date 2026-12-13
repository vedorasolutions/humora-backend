import { randomBytes } from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { Pool } from 'pg';
import { afterEach, describe, expect, it } from 'vitest';
import { createBetterAuth } from './better-auth.factory.js';

describe('createBetterAuth', () => {
  let pool: Pool | undefined;
  let database: PrismaClient | undefined;

  afterEach(async () => {
    if (database) {
      await database.$disconnect();
    }

    if (pool) {
      await pool.end();
    }
  });

  it('initializes with the PostgreSQL Prisma adapter without connecting eagerly', () => {
    pool = new Pool({
      host: '127.0.0.1',
      port: 65432,
      database: 'phase3',
      user: 'phase3',
      connectionTimeoutMillis: 100,
    });
    database = new PrismaClient({ adapter: new PrismaPg(pool) });

    const auth = createBetterAuth(database, {
      secret: randomBytes(32).toString('base64'),
      baseURL: 'http://localhost:4000',
      trustedOrigins: ['http://localhost:3000'],
      sendVerificationOTP: vi.fn().mockResolvedValue(undefined),
    });

    expect(auth.handler).toBeTypeOf('function');
    expect(auth.api).toBeDefined();
  });
});
