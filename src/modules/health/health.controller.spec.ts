import { Test } from '@nestjs/testing';
import request from 'supertest';
import { HealthController } from './health.controller.js';
import { HealthService } from './health.service.js';

describe('HealthController', () => {
  it('returns HTTP 503 with dependency statuses when readiness fails', async () => {
    const healthService = {
      live: vi.fn().mockReturnValue({ status: 'ok' }),
      ready: vi.fn().mockResolvedValue({
        status: 'unavailable',
        dependencies: { postgres: 'down', redis: 'up' },
      }),
    };
    const module = await Test.createTestingModule({
      controllers: [HealthController],
      providers: [{ provide: HealthService, useValue: healthService }],
    }).compile();
    const app = module.createNestApplication();
    app.setGlobalPrefix('api/v1');
    await app.init();

    try {
      const response = await request(app.getHttpServer())
        .get('/api/v1/health/ready')
        .expect(503);

      expect(response.body).toEqual({
        status: 'unavailable',
        dependencies: { postgres: 'down', redis: 'up' },
      });
    } finally {
      await app.close();
    }
  });
});
