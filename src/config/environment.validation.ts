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

  @IsUrl({ protocols: ['redis'], require_tld: false })
  REDIS_URL!: string;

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

  return environment;
}
