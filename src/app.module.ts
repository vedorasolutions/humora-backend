import { OrganizationModule } from './modules/organization/organization.module.js';
import { Module } from '@nestjs/common';
import { PeopleModule } from './modules/people/people.module.js';
import { ConfigModule } from '@nestjs/config';
import { LoggerModule } from 'nestjs-pino';
import { DatabaseModule } from './database/database.module.js';
import { validateEnvironment } from './config/environment.validation.js';
import { HealthModule } from './modules/health/health.module.js';
import { RedisModule } from './redis/redis.module.js';
import { AuthModule } from './auth/auth.module.js';
import { TenantAdminModule } from './modules/tenant-admin/tenant-admin.module.js';
import { PlatformAdminModule } from './modules/platform-admin/platform-admin.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: '.env.runtime',
      validate: validateEnvironment,
    }),
    LoggerModule.forRoot({
      pinoHttp: {
        level: process.env.NODE_ENV === 'production' ? 'info' : 'debug',
        serializers: {
          req: (request) => ({
            method: request.method,
            url: request.url?.split('?')[0],
          }),
        },
        redact: {
          paths: [
            'req.headers.authorization',
            'req.headers.cookie',
            'req.headers["x-api-key"]',
            'res.headers["set-cookie"]',
            'password',
            '*.password',
            'token',
            '*.token',
          ],
          censor: '[REDACTED]',
        },
      },
    }),
    DatabaseModule,
    RedisModule,
    AuthModule,
    TenantAdminModule,
    PeopleModule,
    OrganizationModule,
    PlatformAdminModule,
    HealthModule,
  ],
})
export class AppModule {}
