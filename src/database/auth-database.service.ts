import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { Pool } from 'pg';
import type { EnvironmentVariables } from '../config/environment.validation.js';

@Injectable()
export class AuthDatabaseService
  extends PrismaClient
  implements OnModuleDestroy
{
  private readonly pool: Pool;

  constructor(config: ConfigService<EnvironmentVariables, true>) {
    const pool = new Pool({
      // Prisma's PostgreSQL adapter expects timestamp results in UTC.
      options: '-c timezone=UTC',
      connectionString: config.get('AUTH_DATABASE_URL', { infer: true }),
      max: 5,
      connectionTimeoutMillis:
        config.get('NODE_ENV', { infer: true }) === 'production'
          ? 8_000
          : 1_000,
      idleTimeoutMillis: 30_000,
      allowExitOnIdle: true,
      application_name: 'humora-auth-runtime',
    });
    super({ adapter: new PrismaPg(pool) });
    this.pool = pool;
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
    await this.pool.end();
  }
}
