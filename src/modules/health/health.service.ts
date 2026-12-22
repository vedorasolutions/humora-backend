import { Injectable } from '@nestjs/common';
import { Logger } from 'nestjs-pino';
import { DatabaseService } from '../../database/database.service.js';
import { RedisService } from '../../redis/redis.service.js';

export type DependencyStatus = 'up' | 'down';

export interface ReadinessResponse {
  status: 'ok' | 'unavailable';
  dependencies: {
    postgres: DependencyStatus;
    redis: DependencyStatus | 'disabled';
  };
}

@Injectable()
export class HealthService {
  constructor(
    private readonly database: DatabaseService,
    private readonly redis: RedisService,
    private readonly logger: Logger,
  ) {}

  live(): { status: 'ok' } {
    return { status: 'ok' };
  }

  async ready(): Promise<ReadinessResponse> {
    const [postgres, redis] = await Promise.all([
      this.checkDependency('postgres', () => this.database.ping()),
      this.redis.enabled === false
        ? ('disabled' as const)
        : this.checkDependency('redis', () => this.redis.ping()),
    ]);
    const healthy = postgres === 'up' && redis !== 'down';

    return {
      status: healthy ? 'ok' : 'unavailable',
      dependencies: { postgres, redis },
    };
  }

  private async checkDependency(
    dependency: 'postgres' | 'redis',
    check: () => Promise<void>,
  ): Promise<DependencyStatus> {
    let timeout: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        check(),
        new Promise<never>((_, reject) => {
          timeout = setTimeout(
            () => reject(new Error('Health check timed out')),
            process.env.NODE_ENV === 'production' ? 10_000 : 2_000,
          );
        }),
      ]);
      return 'up';
    } catch (error) {
      this.logger.warn(
        {
          dependency,
          errorName: error instanceof Error ? error.name : 'UnknownError',
        },
        'Health dependency check failed',
      );
      return 'down';
    } finally {
      if (timeout) {
        clearTimeout(timeout);
      }
    }
  }
}
