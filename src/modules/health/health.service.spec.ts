import { Logger } from 'nestjs-pino';
import { DatabaseService } from '../../database/database.service.js';
import { RedisService } from '../../redis/redis.service.js';
import { HealthService } from './health.service.js';

describe('HealthService', () => {
  let database: { ping: ReturnType<typeof vi.fn> };
  let redis: { ping: ReturnType<typeof vi.fn> };
  let logger: { warn: ReturnType<typeof vi.fn> };
  let health: HealthService;

  beforeEach(() => {
    database = { ping: vi.fn().mockResolvedValue(undefined) };
    redis = { ping: vi.fn().mockResolvedValue(undefined) };
    logger = { warn: vi.fn() };
    health = new HealthService(
      database as unknown as DatabaseService,
      redis as unknown as RedisService,
      logger as unknown as Logger,
    );
  });

  it('reports both dependencies as available', async () => {
    await expect(health.ready()).resolves.toEqual({
      status: 'ok',
      dependencies: { postgres: 'up', redis: 'up' },
    });
  });

  it('reports each failed dependency without hiding healthy dependencies', async () => {
    database.ping.mockRejectedValue(new Error('database connection failed'));

    await expect(health.ready()).resolves.toEqual({
      status: 'unavailable',
      dependencies: { postgres: 'down', redis: 'up' },
    });
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ dependency: 'postgres' }),
      'Health dependency check failed',
    );
  });
});
