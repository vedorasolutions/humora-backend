import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthDatabaseService } from '../database/auth-database.service.js';
import type { AuthenticatedRequest } from './auth-context.js';
import {
  PERMISSION_REQUIREMENT,
  type PermissionRequirement,
} from './permission.decorator.js';

@Injectable()
export class PermissionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly database: AuthDatabaseService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const requirement = this.reflector.getAllAndOverride<PermissionRequirement>(
      PERMISSION_REQUIREMENT,
      [context.getHandler(), context.getClass()],
    );
    if (!requirement) {
      return true;
    }

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const principal = request.authContext;
    if (!principal) {
      throw new UnauthorizedException();
    }

    if (requirement.scope === 'tenant') {
      if (principal.scope !== 'TENANT') {
        throw new ForbiddenException('Insufficient permissions.');
      }
      if (principal.companyPermissions)
        return principal.companyPermissions.includes(requirement.code);
      const result = await this.database.$queryRaw<{ allowed: boolean }[]>`
        SELECT humora_app.has_tenant_permission(
          ${principal.tenantId}::uuid,
          ${principal.membershipId},
          ${requirement.code}
        ) AS allowed
      `;
      if (result[0]?.allowed !== true) {
        throw new ForbiddenException('Insufficient permissions.');
      }
      return true;
    }

    if (principal.scope !== 'PLATFORM') {
      throw new ForbiddenException('Insufficient permissions.');
    }
    const result = await this.database.$queryRaw<{ allowed: boolean }[]>`
      SELECT humora_app.has_system_permission(
        ${principal.userId},
        ${requirement.code}
      ) AS allowed
    `;
    if (result[0]?.allowed !== true) {
      throw new ForbiddenException('Insufficient permissions.');
    }
    return true;
  }
}
