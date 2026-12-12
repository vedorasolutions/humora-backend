import { validateEnvironment } from './environment.validation.js';

describe('validateEnvironment', () => {
  const validConfig = {
    NODE_ENV: 'development',
    PORT: '4000',
    DATABASE_URL:
      'postgresql://humora_dev:humora_dev_password@localhost:5432/humora_dev?schema=public',
    REDIS_URL: 'redis://localhost:6379',
    CORS_ORIGINS: 'http://localhost:3000',
  };

  it('converts and validates the numeric application port', () => {
    expect(validateEnvironment(validConfig).PORT).toBe(4000);
  });

  it('rejects invalid port values', () => {
    expect(() =>
      validateEnvironment({ ...validConfig, PORT: 'not-a-port' }),
    ).toThrow('Invalid environment configuration: PORT');
  });
});
