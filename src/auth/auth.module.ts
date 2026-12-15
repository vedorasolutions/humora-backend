import { Module } from '@nestjs/common';
import { AuthDatabaseModule } from '../database/auth-database.module.js';
import { AuthService } from './auth.service.js';
import { MailService } from './mail.service.js';
import { AuthGuard } from './auth.guard.js';
import { PermissionGuard } from './permission.guard.js';
import { TenantSelectionController } from './tenant-selection.controller.js';

@Module({
  imports: [AuthDatabaseModule],
  controllers: [TenantSelectionController],
  providers: [AuthService, MailService, AuthGuard, PermissionGuard],
  exports: [AuthService, AuthGuard, PermissionGuard, MailService],
})
export class AuthModule {}
