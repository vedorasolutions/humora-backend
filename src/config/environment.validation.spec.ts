import { validateEnvironment } from './environment.validation.js';

describe('validateEnvironment', () => {
  const validConfig = {
    NODE_ENV: 'development',
    PORT: '4000',
    DATABASE_URL:
      'postgresql://humora_dev:humora_dev_password@localhost:5432/humora_dev?schema=public',
    AUTH_DATABASE_URL:
      'postgresql://humora_auth_runtime:replace-me@localhost:5432/humora_dev?schema=public',
    REDIS_URL: 'redis://localhost:6379',
    BETTER_AUTH_SECRET: 'a'.repeat(32),
    BETTER_AUTH_URL: 'http://localhost:4000',
    SMTP_HOST: 'localhost',
    SMTP_PORT: '1025',
    SMTP_FROM: 'HUMORA HRMS <no-reply@humora.local>',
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

  it('requires HTTPS for production authentication and CORS origins', () => {
    expect(() =>
      validateEnvironment({
        ...validConfig,
        NODE_ENV: 'production',
      }),
    ).toThrow(
      'Production authentication URL and CORS origins must use HTTPS.',
    );
  });

  it('accepts HTTPS production authentication and frontend origins', () => {
    expect(() =>
      validateEnvironment({
        ...validConfig,
        NODE_ENV: 'production',
        BETTER_AUTH_URL: 'https://api.example.com',
        CORS_ORIGINS: 'https://app.example.com',
      }),
    ).not.toThrow();
  });
});
