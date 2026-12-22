import { plainToInstance } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUrl,
  Max,
  Min,
  MinLength,
  validateSync,
} from 'class-validator';

export class EnvironmentVariables {
  @IsIn(['development', 'test', 'production'])
  NODE_ENV: 'development' | 'test' | 'production' = 'development';

  @IsInt()
  @Min(1)
  @Max(65535)
  PORT = 4000;

  @IsUrl({ protocols: ['postgresql'], require_tld: false })
  DATABASE_URL!: string;

  @IsUrl({ protocols: ['postgresql'], require_tld: false })
  AUTH_DATABASE_URL!: string;

  @IsBoolean()
  REDIS_ENABLED = true;

  @IsUrl({ protocols: ['redis', 'rediss'], require_tld: false })
  REDIS_URL!: string;

  @IsString()
  @MinLength(32)
  BETTER_AUTH_SECRET!: string;

  @IsUrl({ protocols: ['http', 'https'], require_tld: false })
  BETTER_AUTH_URL!: string;

  @IsBoolean()
  ENABLE_FIXED_OTP = false;

  @IsString()
  @MinLength(1)
  SMTP_HOST!: string;

  @IsInt()
  @Min(1)
  @Max(65535)
  SMTP_PORT = 587;

  @IsBoolean()
  SMTP_SECURE = false;

  @IsOptional()
  @IsString()
  @MinLength(1)
  SMTP_USER?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  SMTP_PASSWORD?: string;

  @IsString()
  @MinLength(3)
  SMTP_FROM!: string;

  @IsOptional()
  @IsEmail()
  SUPER_ADMIN_EMAIL?: string;

  @IsString()
  @MinLength(1)
  CORS_ORIGINS = 'http://localhost:3000';
}

function parseOptionalString(value: unknown): unknown {
  if (typeof value !== 'string') {
    return value;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseBoolean(value: unknown, fallback: boolean): unknown {
  if (value === undefined || value === '') {
    return fallback;
  }
  if (typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true') {
      return true;
    }
    if (normalized === 'false') {
      return false;
    }
  }
  return value;
}

export function validateEnvironment(
  config: Record<string, unknown>,
): EnvironmentVariables {
  const parsedConfig = {
    ...config,
    PORT: typeof config.PORT === 'string' ? Number(config.PORT) : config.PORT,
    SMTP_PORT:
      typeof config.SMTP_PORT === 'string'
        ? Number(config.SMTP_PORT)
        : config.SMTP_PORT,
    REDIS_ENABLED: parseBoolean(config.REDIS_ENABLED, true),
    SMTP_SECURE: parseBoolean(config.SMTP_SECURE, false),
    ENABLE_FIXED_OTP: parseBoolean(config.ENABLE_FIXED_OTP, false),
    SMTP_USER: parseOptionalString(config.SMTP_USER),
    SMTP_PASSWORD: parseOptionalString(config.SMTP_PASSWORD),
    SUPER_ADMIN_EMAIL: parseOptionalString(config.SUPER_ADMIN_EMAIL),
  };
  const environment = plainToInstance(EnvironmentVariables, parsedConfig, {
    enableImplicitConversion: false,
  });
  const errors = validateSync(environment, {
    skipMissingProperties: false,
  });

  if (errors.length > 0) {
    const invalidNames = errors.map((error) => error.property).join(', ');
    throw new Error(`Invalid environment configuration: ${invalidNames}`);
  }

  if (Boolean(environment.SMTP_USER) !== Boolean(environment.SMTP_PASSWORD)) {
    throw new Error(
      'SMTP_USER and SMTP_PASSWORD must both be set when SMTP authentication is configured.',
    );
  }

  if (
    environment.NODE_ENV === 'production' &&
    !environment.ENABLE_FIXED_OTP &&
    (!environment.SMTP_USER || !environment.SMTP_PASSWORD)
  ) {
    throw new Error('Production SMTP credentials must be configured.');
  }

  if (
    environment.NODE_ENV === 'production' &&
    (new URL(environment.BETTER_AUTH_URL).protocol !== 'https:' ||
      environment.CORS_ORIGINS.split(',').some((origin) => {
        try {
          return new URL(origin.trim()).protocol !== 'https:';
        } catch {
          return true;
        }
      }))
  ) {
    throw new Error(
      'Production authentication URL and CORS origins must use HTTPS.',
    );
  }

  return environment;
}
