import { AttendanceModule } from './modules/attendance/attendance.module.js';
import { PayrollOutputsModule } from './modules/payroll-outputs/payroll-outputs.module.js';
import { PayrollModule } from './modules/payroll/payroll.module.js';
import { SalaryModule } from './modules/salary/salary.module.js';
import { FormulaModule } from './modules/formulas/formulas.module.js';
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
      envFilePath: '.env',
      ignoreEnvFile: process.env.NODE_ENV === 'test',
      validate(config: Record<string, unknown>) {
        // Keep bootstrap and migration credentials out of application configuration.
        for (const key of Object.keys(config)) {
          if (/^(POSTGRES_|MIGRATION_|TEST_|NEXT_PUBLIC_)/.test(key))
            delete config[key];
        }
        return validateEnvironment(config);
      },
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
    FormulaModule,
    SalaryModule,
    PayrollModule,
    PayrollOutputsModule,
    AttendanceModule,
    PlatformAdminModule,
    HealthModule,
  ],
})
export class AppModule {}
