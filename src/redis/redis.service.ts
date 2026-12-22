import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Redis } from 'ioredis';
import type { EnvironmentVariables } from '../config/environment.validation.js';

@Injectable()
export class RedisService implements OnModuleInit, OnModuleDestroy {
  readonly enabled: boolean;
  private readonly client?: Redis;
  private readonly logger = new Logger(RedisService.name);

  constructor(config: ConfigService<EnvironmentVariables, true>) {
    this.enabled = config.get('REDIS_ENABLED', { infer: true });
    if (!this.enabled) return;
    this.client = new Redis(config.get('REDIS_URL', { infer: true }), {
      lazyConnect: true,
      connectTimeout: 1_000,
      commandTimeout: 1_500,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      retryStrategy: (attempt) => Math.min(attempt * 500, 5_000),
    });
  }

  async onModuleInit(): Promise<void> {
    if (!this.client) return;
    try {
      await this.client.connect();
    } catch (error) {
      this.logger.warn(
        {
          errorName: error instanceof Error ? error.name : 'UnknownError',
        },
        'Initial Redis connection failed; readiness will report the dependency as unavailable',
      );
    }
  }

  async ping(): Promise<void> {
    if (!this.client) throw new Error('Redis is disabled');
    const result = await this.client.ping();
    if (result !== 'PONG') {
      throw new Error('Redis returned an unexpected health-check response');
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (!this.client) return;
    if (this.client.status === 'ready') {
      await this.client.quit();
      return;
    }

    this.client.disconnect();
  }
}
