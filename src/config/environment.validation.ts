import { plainToInstance } from 'class-transformer';
import {
  IsIn,
  IsInt,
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

  @IsUrl({ protocols: ['redis'], require_tld: false })
  REDIS_URL!: string;

  @IsString()
  @MinLength(32)
  BETTER_AUTH_SECRET!: string;

  @IsUrl({ protocols: ['http', 'https'], require_tld: false })
  BETTER_AUTH_URL!: string;

  @IsString()
  @MinLength(1)
  SMTP_HOST!: string;

  @IsInt()
  @Min(1)
  @Max(65535)
  SMTP_PORT = 1025;

  @IsString()
  @MinLength(3)
  SMTP_FROM!: string;

  @IsString()
  @MinLength(1)
  CORS_ORIGINS = 'http://localhost:3000';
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
