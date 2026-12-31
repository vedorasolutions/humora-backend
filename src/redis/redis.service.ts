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

  async getJson<T>(key: string): Promise<T | undefined> {
    if (!this.client || this.client.status !== 'ready') return undefined;
    try {
      const value = await this.client.get(key);
      return value === null ? undefined : (JSON.parse(value) as T);
    } catch (error) {
      this.logger.debug(
        { errorName: error instanceof Error ? error.name : 'UnknownError' },
        'Redis cache read failed; continuing without cached data',
      );
      return undefined;
    }
  }

  async setJson(key: string, value: unknown, ttlSeconds: number): Promise<void> {
    if (!this.client || this.client.status !== 'ready') return;
    try {
      await this.client.set(key, JSON.stringify(value), 'EX', ttlSeconds);
    } catch (error) {
      this.logger.debug(
        { errorName: error instanceof Error ? error.name : 'UnknownError' },
        'Redis cache write failed; continuing without cached data',
      );
    }
  }

  async delete(...keys: string[]): Promise<void> {
    if (!this.client || this.client.status !== 'ready' || !keys.length) return;
    try {
      await this.client.del(...keys);
    } catch (error) {
      this.logger.debug(
        { errorName: error instanceof Error ? error.name : 'UnknownError' },
        'Redis cache invalidation failed; cache entries will expire by TTL',
      );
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
