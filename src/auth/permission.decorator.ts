import { SetMetadata } from '@nestjs/common';

export type PermissionRequirement =
  { scope: 'tenant'; code: string } | { scope: 'system'; code: string };

export const PERMISSION_REQUIREMENT = 'humora:permission';

export function RequireTenantPermission(
  code: string,
): MethodDecorator & ClassDecorator {
  return SetMetadata(PERMISSION_REQUIREMENT, { scope: 'tenant', code });
}

export function RequireSystemPermission(
  code: string,
): MethodDecorator & ClassDecorator {
  return SetMetadata(PERMISSION_REQUIREMENT, { scope: 'system', code });
}
