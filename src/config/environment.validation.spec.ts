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
    SMTP_HOST: 'smtp.gmail.com',
    SMTP_PORT: '587',
    SMTP_SECURE: 'false',
    SMTP_USER: 'humora@gmail.com',
    SMTP_PASSWORD: 'app-password-value',
    SMTP_FROM: 'HUMORA HRMS <no-reply@humora.local>',
    CORS_ORIGINS: 'http://localhost:3000',
  };

  it('converts and validates the numeric application port', () => {
    const validated = validateEnvironment(validConfig);
    expect(validated.PORT).toBe(4000);
    expect(validated.SMTP_PORT).toBe(587);
    expect(validated.SMTP_SECURE).toBe(false);
  });

  it('defaults fixed OTP to false and parses the explicit demo setting', () => {
    expect(validateEnvironment(validConfig).ENABLE_FIXED_OTP).toBe(false);
    expect(
      validateEnvironment({ ...validConfig, ENABLE_FIXED_OTP: 'true' })
        .ENABLE_FIXED_OTP,
    ).toBe(true);
    expect(
      validateEnvironment({ ...validConfig, ENABLE_FIXED_OTP: 'false' })
        .ENABLE_FIXED_OTP,
    ).toBe(false);
    expect(() =>
      validateEnvironment({ ...validConfig, ENABLE_FIXED_OTP: 'maybe' }),
    ).toThrow('Invalid environment configuration: ENABLE_FIXED_OTP');
  });

  it('rejects invalid port values', () => {
    expect(() =>
      validateEnvironment({ ...validConfig, PORT: 'not-a-port' }),
    ).toThrow('Invalid environment configuration: PORT');
  });

  it('rejects invalid SMTP_SECURE values and unpaired SMTP credentials', () => {
    expect(() =>
      validateEnvironment({ ...validConfig, SMTP_SECURE: 'maybe' }),
    ).toThrow('Invalid environment configuration: SMTP_SECURE');
    expect(() =>
      validateEnvironment({ ...validConfig, SMTP_PASSWORD: '' }),
    ).toThrow(
      'SMTP_USER and SMTP_PASSWORD must both be set when SMTP authentication is configured.',
    );
  });

  it('allows unauthenticated SMTP configuration when both user and password are empty', () => {
    const validated = validateEnvironment({
      ...validConfig,
      SMTP_USER: '',
      SMTP_PASSWORD: '',
      SMTP_SECURE: 'true',
      SMTP_PORT: '465',
    });
    expect(validated.SMTP_USER).toBeUndefined();
    expect(validated.SMTP_PASSWORD).toBeUndefined();
    expect(validated.SMTP_SECURE).toBe(true);
    expect(validated.SMTP_PORT).toBe(465);
  });

  it('requires HTTPS for production authentication and CORS origins', () => {
    expect(() =>
      validateEnvironment({
        ...validConfig,
        NODE_ENV: 'production',
      }),
    ).toThrow('Production authentication URL and CORS origins must use HTTPS.');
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

  it('requires authenticated SMTP in production', () => {
    expect(() =>
      validateEnvironment({
        ...validConfig,
        NODE_ENV: 'production',
        BETTER_AUTH_URL: 'https://api.example.com',
        CORS_ORIGINS: 'https://app.example.com',
        SMTP_USER: '',
        SMTP_PASSWORD: '',
      }),
    ).toThrow('Production SMTP credentials must be configured.');
  });
});
