import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  BranchStatus,
  PermissionScope,
  Prisma,
  TenantInvitationStatus,
  TenantMembershipStatus,
} from '@prisma/client';
import { AuthDatabaseService } from '../../database/auth-database.service.js';
import { DatabaseService } from '../../database/database.service.js';
import type { TenantAuthenticatedContext } from '../../auth/auth-context.js';
import {
  createInvitationToken,
  findOrCreateUser,
  isPrismaUniqueViolation,
} from '../../auth/auth.helpers.js';
import {
  readReferenceForm,
  saveReferenceForm,
  validateReferenceForm,
  type ReferenceFormDto,
} from '../organization/reference-form.js';
import { MailService } from '../../auth/mail.service.js';
import type {
  AssignMembershipRolesDto,
  CreateBranchDto,
  CreateInvitationDto,
  CreateRoleDto,
  UpdateMembershipBranchesDto,
  UpdateMembershipStatusDto,
  UpdateRolePermissionsDto,
} from './tenant-admin.dto.js';

interface TenantPermission {
  code: string;
}

@Injectable()
export class TenantAdminService {
  constructor(
    private readonly database: DatabaseService,
    private readonly authDatabase: AuthDatabaseService,
    private readonly mail: MailService,
  ) {}

  async context(principal: TenantAuthenticatedContext) {
    const [company, permissions] = await Promise.all([
      this.database.withTenant(principal.tenantId, (transaction) =>
        transaction.tenant.findUniqueOrThrow({
          where: { id: principal.tenantId },
          select: { name: true, status: true },
        }),
      ),
      this.getPermissions(principal),
    ]);
    return {
      ...(principal.companyPermissions && { companyStatus: company.status }),
      companyName: company.name,
      permissions: [...permissions],
    };
  }

  async listMembers(principal: TenantAuthenticatedContext) {
    const permissions = await this.getPermissions(principal);
    const memberships = await this.database.withTenant(
      principal.tenantId,
      async (transaction) => {
        const branchIds = this.canReadAllBranches(permissions)
          ? undefined
          : await this.getAccessibleBranchIds(transaction, principal);
        if (branchIds && branchIds.length === 0) {
          return [];
        }

        return transaction.tenantMembership.findMany({
          where: {
            tenantId: principal.tenantId,
            ...(branchIds
              ? {
                  branches: {
                    some: { branchId: { in: branchIds } },
                  },
                }
              : {}),
          },
          select: {
            id: true,
            userId: true,
            status: true,
            createdAt: true,
            roleAssignments: {
              select: {
                role: { select: { id: true, code: true, name: true } },
              },
            },
            branches: {
              select: {
                branch: { select: { id: true, code: true, name: true } },
              },
            },
          },
          orderBy: { createdAt: 'desc' },
          take: 100,
        });
      },
    );
    if (memberships.length === 0) {
      return [];
    }

    const users = await this.authDatabase.user.findMany({
      where: { id: { in: memberships.map((membership) => membership.userId) } },
      select: { id: true, name: true, email: true },
    });
    const usersById = new Map(users.map((user) => [user.id, user]));
    return memberships.map(({ userId, ...membership }) => {
      const user = usersById.get(userId);
      if (!user) {
        throw new Error('Tenant membership is missing its user account.');
      }
      return { ...membership, user };
    });
  }

  async listInvitations(principal: TenantAuthenticatedContext) {
    const permissions = await this.getPermissions(principal);
    return this.database.withTenant(principal.tenantId, async (transaction) => {
      const branchIds = this.canReadAllBranches(permissions)
        ? undefined
        : await this.getAccessibleBranchIds(transaction, principal);
      if (branchIds && branchIds.length === 0) {
        return [];
      }

      return transaction.tenantInvitation.findMany({
        where: {
          tenantId: principal.tenantId,
          status: TenantInvitationStatus.PENDING,
          ...(branchIds
            ? {
                membership: {
                  branches: {
                    some: { branchId: { in: branchIds } },
                  },
                },
              }
            : {}),
        },
        select: {
          id: true,
          email: true,
          expiresAt: true,
          createdAt: true,
          membershipId: true,
        },
        orderBy: { createdAt: 'desc' },
        take: 100,
      });
    });
  }

  async createInvitation(
    principal: TenantAuthenticatedContext,
    input: CreateInvitationDto,
    link?: (
      tx: Prisma.TransactionClient,
      membershipId: string,
    ) => Promise<void>,
  ) {
    const email = input.email.trim().toLowerCase();
    const user = await findOrCreateUser(this.authDatabase, email, input.name);
    const { rawToken, tokenHash, expiresAt } = createInvitationToken();
    const invitation = await this.database.withTenant(
      principal.tenantId,
      async (transaction) => {
        const existingMembership =
          await transaction.tenantMembership.findUnique({
            where: {
              tenantId_userId: {
                tenantId: principal.tenantId,
                userId: user.id,
              },
            },
            select: { id: true },
          });
        if (existingMembership) {
          throw new ConflictException(
            'This user already has a membership in the tenant.',
          );
        }

        await this.assertBranchesAvailable(
          transaction,
          principal,
          input.branchIds,
        );
        const employeeRole = await transaction.tenantRole.findUnique({
          where: {
            tenantId_code: {
              tenantId: principal.tenantId,
              code: 'EMPLOYEE',
            },
          },
          select: { id: true },
        });
        if (!employeeRole) {
          throw new ConflictException(
            'The tenant default roles have not been provisioned.',
          );
        }

        const membership = await transaction.tenantMembership.create({
          data: {
            tenantId: principal.tenantId,
            userId: user.id,
            status: TenantMembershipStatus.INVITED,
          },
          select: { id: true },
        });
        await transaction.tenantMembershipRole.create({
          data: {
            tenantId: principal.tenantId,
            membershipId: membership.id,
            roleId: employeeRole.id,
            assignedByUserId: principal.userId,
          },
        });
        await transaction.tenantMembershipBranch.createMany({
          data: input.branchIds.map((branchId) => ({
            tenantId: principal.tenantId,
            membershipId: membership.id,
            branchId,
            assignedByUserId: principal.userId,
          })),
        });
        await link?.(transaction, membership.id);
        const createdInvitation = await transaction.tenantInvitation.create({
          data: {
            tenantId: principal.tenantId,
            membershipId: membership.id,
            email,
            tokenHash,
            invitedByUserId: principal.userId,
            expiresAt,
          },
          select: { id: true },
        });
        const tenant = await transaction.tenant.findUnique({
          where: { id: principal.tenantId },
          select: { slug: true },
        });
        if (!tenant) {
          throw new NotFoundException('Tenant not found.');
        }

        await this.writeAuditEvent(
          transaction,
          principal,
          'tenant.members.invited',
          'membership',
          membership.id,
          { branchCount: input.branchIds.length },
        );

        return {
          id: createdInvitation.id,
          membershipId: membership.id,
          tenantSlug: tenant.slug,
        };
      },
    );

    await this.mail.sendInvitation(email, invitation.tenantSlug, rawToken);

    return {
      id: invitation.id,
      membershipId: invitation.membershipId,
      email,
      status: TenantInvitationStatus.PENDING,
      expiresAt,
    };
  }

  async resendInvitation(
    principal: TenantAuthenticatedContext,
    invitationId: string,
  ) {
    const permissions = await this.getPermissions(principal);
    const { rawToken, tokenHash, expiresAt } = createInvitationToken();
    const invitation = await this.database.withTenant(
      principal.tenantId,
      async (transaction) => {
        const pending = await this.findAccessibleInvitation(
          transaction,
          principal,
          invitationId,
          permissions,
        );
        const tenant = await transaction.tenant.findUnique({
          where: { id: principal.tenantId },
          select: { slug: true },
        });
        if (!tenant) {
          throw new NotFoundException('Tenant not found.');
        }
        await transaction.tenantInvitation.update({
          where: { id: pending.id },
          data: { tokenHash, expiresAt },
        });
        await this.writeAuditEvent(
          transaction,
          principal,
          'tenant.invitations.resent',
          'invitation',
          pending.id,
        );
        return { ...pending, tenantSlug: tenant.slug };
      },
    );

    await this.mail.sendInvitation(
      invitation.email,
      invitation.tenantSlug,
      rawToken,
    );
    return { id: invitation.id, expiresAt };
  }

  async revokeInvitation(
    principal: TenantAuthenticatedContext,
    invitationId: string,
  ) {
    const permissions = await this.getPermissions(principal);
    return this.database.withTenant(principal.tenantId, async (transaction) => {
      const invitation = await this.findAccessibleInvitation(
        transaction,
        principal,
        invitationId,
        permissions,
      );

      await transaction.tenantInvitation.update({
        where: { id: invitation.id },
        data: { status: TenantInvitationStatus.REVOKED },
      });
      await transaction.tenantMembership.update({
        where: {
          tenantId_id: {
            tenantId: principal.tenantId,
            id: invitation.membershipId,
          },
        },
        data: {
          status: TenantMembershipStatus.REVOKED,
          authVersion: { increment: 1 },
        },
      });
      await this.writeAuditEvent(
        transaction,
        principal,
        'tenant.invitations.revoked',
        'invitation',
        invitation.id,
      );
      return { id: invitation.id, status: TenantInvitationStatus.REVOKED };
    });
  }

  async listBranches(principal: TenantAuthenticatedContext) {
    const permissions = await this.getPermissions(principal);
    return this.database.withTenant(principal.tenantId, async (transaction) => {
      const branchIds = this.canReadAllBranches(permissions)
        ? undefined
        : await this.getAccessibleBranchIds(transaction, principal);
      if (branchIds && branchIds.length === 0) {
        return [];
      }
      return transaction.branch.findMany({
        where: {
          tenantId: principal.tenantId,
          status: BranchStatus.ACTIVE,
          ...(branchIds ? { id: { in: branchIds } } : {}),
        },
        select: { id: true, code: true, name: true, status: true },
        orderBy: { code: 'asc' },
        take: 100,
      });
    });
  }

  listManagedBranches({ tenantId }: TenantAuthenticatedContext) {
    return this.database.withTenant(tenantId, (tx) =>
      tx.branch.findMany({ where: { tenantId }, orderBy: { name: 'asc' } }),
    );
  }

  branchForm({ tenantId }: TenantAuthenticatedContext) {
    return this.database.withTenant(tenantId, (tx) =>
      readReferenceForm(tx, tenantId, 'branches'),
    );
  }
  configureBranchForm(
    { tenantId }: TenantAuthenticatedContext,
    input: ReferenceFormDto,
  ) {
    return this.database.withTenant(tenantId, (tx) =>
      saveReferenceForm(tx, tenantId, 'branches', input),
    );
  }

  createBranch(principal: TenantAuthenticatedContext, input: CreateBranchDto) {
    return this.changeBranch(principal, undefined, input);
  }

  async changeBranch(
    principal: TenantAuthenticatedContext,
    id: string | undefined,
    input?: CreateBranchDto,
  ) {
    const { tenantId } = principal;
    try {
      return await this.database.withTenant(tenantId, async (tx) => {
        if (input) await validateReferenceForm(tx, tenantId, 'branches', input);
        if (id && (!input || input.status === 'INACTIVE')) {
          await tx.$queryRaw`SELECT id FROM branches WHERE tenant_id=${tenantId}::uuid AND id=${id}::uuid FOR UPDATE`;
          const existing = await tx.branch.findUniqueOrThrow({
            where: { id, tenantId },
            select: {
              _count: {
                select: {
                  memberships: true,
                  holidayAssignments: true,
                  weeklyOffs: true,
                  employees: true,
                  documentBranches: true,
                },
              },
            },
          });
          if (Object.values(existing._count).some((n) => n > 0))
            throw new ConflictException(
              'This branch is still assigned to members, employees, documents or calendars.',
            );
        }
        let branch;
        if (input) {
          const data = {
            name: input.name.trim().replace(/\s+/g, ' '),
            code: input.code,
            address: input.address?.trim() || null,
            status: input.status ?? undefined,
          };
          branch = id
            ? await tx.branch.update({ where: { id, tenantId }, data })
            : await tx.branch.create({ data: { tenantId, ...data } });
        } else {
          if (!id) throw new BadRequestException('A branch ID is required.');
          branch = await tx.branch.delete({ where: { id, tenantId } });
        }
        const action = !input ? 'deleted' : id ? 'updated' : 'created';
        await this.writeAuditEvent(
          tx,
          principal,
          'tenant.branches.' + action,
          'branch',
          branch.id,
        );
        return branch;
      });
    } catch (error) {
      if (isPrismaUniqueViolation(error))
        throw new ConflictException(
          'A branch with this name or code already exists.',
        );
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        if (error.code === 'P2025')
          throw new NotFoundException('Branch not found.');
        if (error.code === 'P2003')
          throw new ConflictException('This branch is still in use.');
      }
      throw error;
    }
  }

  async listRoles(principal: TenantAuthenticatedContext) {
    return this.database.withTenant(principal.tenantId, (transaction) =>
      transaction.tenantRole.findMany({
        where: { tenantId: principal.tenantId },
        select: {
          id: true,
          code: true,
          name: true,
          description: true,
          isSystem: true,
          permissions: { select: { permissionCode: true } },
        },
        orderBy: [{ isSystem: 'desc' }, { code: 'asc' }],
        take: 100,
      }),
    );
  }

  async listPermissions() {
    return this.database.permission.findMany({
      where: { scope: PermissionScope.TENANT },
      select: {
        code: true,
        module: true,
        resource: true,
        action: true,
        description: true,
        sensitive: true,
      },
      orderBy: [{ module: 'asc' }, { code: 'asc' }],
    });
  }

  async createRole(
    principal: TenantAuthenticatedContext,
    input: CreateRoleDto,
  ) {
    const permissions = await this.getPermissions(principal);
    this.assertAssignablePermissions(input.permissionCodes, permissions);
    try {
      return await this.database.withTenant(
        principal.tenantId,
        async (transaction) => {
          await this.assertTenantPermissionsExist(
            transaction,
            input.permissionCodes,
          );
          const role = await transaction.tenantRole.create({
            data: {
              tenantId: principal.tenantId,
              code: input.code,
              name: input.name.trim(),
              description: input.description?.trim(),
              isSystem: false,
            },
            select: { id: true, code: true, name: true, isSystem: true },
          });
          if (input.permissionCodes.length > 0) {
            await transaction.tenantRolePermission.createMany({
              data: input.permissionCodes.map((permissionCode) => ({
                tenantId: principal.tenantId,
                roleId: role.id,
                permissionCode,
                permissionScope: PermissionScope.TENANT,
              })),
            });
          }
          await this.writeAuditEvent(
            transaction,
            principal,
            'tenant.roles.created',
            'role',
            role.id,
          );
          return { ...role, permissionCodes: input.permissionCodes };
        },
      );
    } catch (error) {
      this.throwKnownConflict(error);
      throw error;
    }
  }

  async updateRolePermissions(
    principal: TenantAuthenticatedContext,
    roleId: string,
    input: UpdateRolePermissionsDto,
  ) {
    const actorPermissions = await this.getPermissions(principal);
    this.assertAssignablePermissions(input.permissionCodes, actorPermissions);
    return this.database.withTenant(principal.tenantId, async (transaction) => {
      const role = await transaction.tenantRole.findFirst({
        where: { id: roleId, tenantId: principal.tenantId },
        select: { id: true, isSystem: true, name: true },
      });
      if (!role) {
        throw new NotFoundException('Role not found.');
      }
      if (role.isSystem) {
        throw new ConflictException(
          'Built-in roles cannot be modified; create a custom role instead.',
        );
      }
      await this.assertTenantPermissionsExist(
        transaction,
        input.permissionCodes,
      );

      await transaction.tenantRolePermission.deleteMany({
        where: { tenantId: principal.tenantId, roleId: role.id },
      });
      if (input.permissionCodes.length > 0) {
        await transaction.tenantRolePermission.createMany({
          data: input.permissionCodes.map((permissionCode) => ({
            tenantId: principal.tenantId,
            roleId: role.id,
            permissionCode,
            permissionScope: PermissionScope.TENANT,
          })),
        });
      }
      await transaction.tenantRole.update({
        where: { id: role.id },
        data: { name: role.name },
      });
      await this.writeAuditEvent(
        transaction,
        principal,
        'tenant.roles.permissions_updated',
        'role',
        role.id,
      );
      return { id: role.id, permissionCodes: input.permissionCodes };
    });
  }

  async assignMembershipRoles(
    principal: TenantAuthenticatedContext,
    membershipId: string,
    input: AssignMembershipRolesDto,
  ) {
    const actorPermissions = await this.getPermissions(principal);
    return this.database.withTenant(principal.tenantId, async (transaction) => {
      const membership = await this.findManageableMembership(
        transaction,
        principal,
        membershipId,
        actorPermissions,
      );
      const roles = await transaction.tenantRole.findMany({
        where: { tenantId: principal.tenantId, id: { in: input.roleIds } },
        select: {
          id: true,
          permissions: { select: { permissionCode: true } },
        },
      });
      if (roles.length !== input.roleIds.length) {
        throw new BadRequestException('One or more roles are invalid.');
      }
      const requestedPermissions = [
        ...new Set(
          roles.flatMap((role) =>
            role.permissions.map((item) => item.permissionCode),
          ),
        ),
      ];
      this.assertAssignablePermissions(requestedPermissions, actorPermissions);

      await transaction.tenantMembershipRole.deleteMany({
        where: {
          tenantId: principal.tenantId,
          membershipId: membership.id,
        },
      });
      await transaction.tenantMembershipRole.createMany({
        data: input.roleIds.map((roleId) => ({
          tenantId: principal.tenantId,
          membershipId: membership.id,
          roleId,
          assignedByUserId: principal.userId,
        })),
      });
      await this.writeAuditEvent(
        transaction,
        principal,
        'tenant.members.roles_updated',
        'membership',
        membership.id,
        { roleCount: input.roleIds.length },
      );
      return { membershipId: membership.id, roleIds: input.roleIds };
    });
  }

  async updateMembershipBranches(
    principal: TenantAuthenticatedContext,
    membershipId: string,
    input: UpdateMembershipBranchesDto,
  ) {
    const permissions = await this.getPermissions(principal);
    return this.database.withTenant(principal.tenantId, async (transaction) => {
      const membership = await this.findManageableMembership(
        transaction,
        principal,
        membershipId,
        permissions,
      );
      await this.assertBranchesAvailable(
        transaction,
        principal,
        input.branchIds,
      );
      await transaction.tenantMembershipBranch.deleteMany({
        where: {
          tenantId: principal.tenantId,
          membershipId: membership.id,
        },
      });
      await transaction.tenantMembershipBranch.createMany({
        data: input.branchIds.map((branchId) => ({
          tenantId: principal.tenantId,
          membershipId: membership.id,
          branchId,
          assignedByUserId: principal.userId,
        })),
      });
      await this.writeAuditEvent(
        transaction,
        principal,
        'tenant.members.branches_updated',
        'membership',
        membership.id,
        { branchCount: input.branchIds.length },
      );
      return { membershipId: membership.id, branchIds: input.branchIds };
    });
  }

  async updateMembershipStatus(
    principal: TenantAuthenticatedContext,
    membershipId: string,
    input: UpdateMembershipStatusDto,
  ) {
    if (
      membershipId === principal.membershipId &&
      input.status !== TenantMembershipStatus.ACTIVE
    ) {
      throw new ForbiddenException(
        'You cannot deactivate your own membership.',
      );
    }
    const permissions = await this.getPermissions(principal);
    if (
      input.status === TenantMembershipStatus.REVOKED &&
      !permissions.has('tenant.members.revoke')
    ) {
      throw new ForbiddenException(
        'You do not have permission to revoke tenant memberships.',
      );
    }
    const updated = await this.database.withTenant(
      principal.tenantId,
      async (transaction) => {
        const membership = await this.findManageableMembership(
          transaction,
          principal,
          membershipId,
          permissions,
        );
        if (
          membership.status === TenantMembershipStatus.REVOKED ||
          membership.status === TenantMembershipStatus.INVITED
        ) {
          throw new ConflictException(
            'Only active or suspended memberships can be updated.',
          );
        }
        if (membership.status === input.status) {
          return { id: membership.id, status: membership.status };
        }

        const isTenantAdmin = membership.roleAssignments.some(
          (assignment) => assignment.role.code === 'TENANT_ADMIN',
        );
        if (
          isTenantAdmin &&
          input.status !== TenantMembershipStatus.ACTIVE &&
          (await transaction.tenantMembership.count({
            where: {
              tenantId: principal.tenantId,
              status: TenantMembershipStatus.ACTIVE,
              roleAssignments: {
                some: { role: { code: 'TENANT_ADMIN' } },
              },
            },
          })) <= 1
        ) {
          throw new ConflictException(
            'The last active Tenant Admin cannot be deactivated.',
          );
        }

        const result = await transaction.tenantMembership.update({
          where: {
            tenantId_id: {
              tenantId: principal.tenantId,
              id: membership.id,
            },
          },
          data: {
            status: input.status,
            authVersion: { increment: 1 },
          },
          select: { id: true, status: true },
        });
        await this.writeAuditEvent(
          transaction,
          principal,
          'tenant.members.status_updated',
          'membership',
          membership.id,
          { status: input.status },
        );
        return result;
      },
    );

    if (updated.status !== TenantMembershipStatus.ACTIVE) {
      await this.authDatabase.session.deleteMany({
        where: {
          tenantId: principal.tenantId,
          membershipId: updated.id,
        },
      });
    }
    return updated;
  }

  private async getPermissions(
    principal: TenantAuthenticatedContext,
  ): Promise<Set<string>> {
    if (principal.companyPermissions)
      return new Set(principal.companyPermissions);
    const rows = await this.authDatabase.$queryRaw<TenantPermission[]>`
      SELECT permission.code
      FROM public.permissions AS permission
      WHERE permission.scope = 'TENANT'
        AND humora_app.has_tenant_permission(
          ${principal.tenantId}::uuid,
          ${principal.membershipId},
          permission.code
        )
    `;
    return new Set(rows.map((row) => row.code));
  }

  private async getAccessibleBranchIds(
    transaction: Prisma.TransactionClient,
    principal: TenantAuthenticatedContext,
  ): Promise<string[]> {
    if (!principal.membershipId) return [];
    const assignments = await transaction.tenantMembershipBranch.findMany({
      where: {
        tenantId: principal.tenantId,
        membershipId: principal.membershipId,
        branch: { status: BranchStatus.ACTIVE },
      },
      select: { branchId: true },
    });
    return assignments.map((assignment) => assignment.branchId);
  }

  private async findAccessibleInvitation(
    transaction: Prisma.TransactionClient,
    principal: TenantAuthenticatedContext,
    invitationId: string,
    permissions: Set<string>,
  ) {
    const invitation = await transaction.tenantInvitation.findFirst({
      where: {
        id: invitationId,
        tenantId: principal.tenantId,
        status: TenantInvitationStatus.PENDING,
      },
      select: {
        id: true,
        membershipId: true,
        email: true,
        membership: {
          select: { branches: { select: { branchId: true } } },
        },
      },
    });
    if (!invitation) {
      throw new NotFoundException('Pending invitation not found.');
    }
    if (!this.canReadAllBranches(permissions)) {
      const branchIds = new Set(
        await this.getAccessibleBranchIds(transaction, principal),
      );
      if (
        !invitation.membership.branches.some((branch) =>
          branchIds.has(branch.branchId),
        )
      ) {
        throw new NotFoundException('Pending invitation not found.');
      }
    }
    return invitation;
  }

  private canReadAllBranches(permissions: Set<string>): boolean {
    return (
      permissions.has('tenant.members.read_all') ||
      permissions.has('tenant.branches.manage')
    );
  }

  private async assertBranchesAvailable(
    transaction: Prisma.TransactionClient,
    principal: TenantAuthenticatedContext,
    branchIds: string[],
  ): Promise<void> {
    const permissions = await this.getPermissions(principal);
    // Hold active branch rows through assignment so deactivation cannot race this write.
    const branches = await transaction.$queryRaw<{ id: string }[]>`
      SELECT id FROM branches WHERE tenant_id=${principal.tenantId}::uuid
      AND id=ANY(${branchIds}::uuid[]) AND status='ACTIVE' FOR SHARE
    `;
    if (branches.length !== branchIds.length) {
      throw new BadRequestException(
        'One or more branches are unavailable in this tenant.',
      );
    }
    if (this.canReadAllBranches(permissions)) {
      return;
    }

    const accessibleIds = new Set(
      await this.getAccessibleBranchIds(transaction, principal),
    );
    if (branchIds.some((branchId) => !accessibleIds.has(branchId))) {
      throw new ForbiddenException(
        'You can only assign branches you have access to.',
      );
    }
  }

  private async findManageableMembership(
    transaction: Prisma.TransactionClient,
    principal: TenantAuthenticatedContext,
    membershipId: string,
    permissions: Set<string>,
  ) {
    const membership = await transaction.tenantMembership.findFirst({
      where: { tenantId: principal.tenantId, id: membershipId },
      select: {
        id: true,
        status: true,
        roleAssignments: {
          select: { role: { select: { code: true } } },
        },
        branches: { select: { branchId: true } },
      },
    });
    if (!membership) {
      throw new NotFoundException('Tenant membership not found.');
    }
    if (this.canReadAllBranches(permissions)) {
      return membership;
    }

    const actorBranchIds = new Set(
      await this.getAccessibleBranchIds(transaction, principal),
    );
    if (
      !membership.branches.some((branch) => actorBranchIds.has(branch.branchId))
    ) {
      throw new ForbiddenException(
        'You can only manage memberships in your assigned branches.',
      );
    }
    return membership;
  }

  private async assertTenantPermissionsExist(
    transaction: Prisma.TransactionClient,
    permissionCodes: string[],
  ): Promise<void> {
    const existing = await transaction.permission.findMany({
      where: {
        scope: PermissionScope.TENANT,
        code: { in: permissionCodes },
      },
      select: { code: true },
    });
    if (existing.length !== permissionCodes.length) {
      throw new BadRequestException(
        'One or more permissions are invalid for tenant roles.',
      );
    }
  }

  private assertAssignablePermissions(
    permissionCodes: string[],
    actorPermissions: Set<string>,
  ): void {
    if (permissionCodes.some((code) => !actorPermissions.has(code))) {
      throw new ForbiddenException(
        'You cannot grant permissions that you do not have.',
      );
    }
  }

  private async writeAuditEvent(
    transaction: Prisma.TransactionClient,
    principal: TenantAuthenticatedContext,
    action: string,
    targetType: string,
    targetId: string,
    metadata?: Prisma.InputJsonValue,
  ): Promise<void> {
    await transaction.tenantAuditEvent.create({
      data: {
        tenantId: principal.tenantId,
        actorMembershipId: principal.membershipId,
        platformActorId: principal.companyPermissions ? principal.userId : null,
        actorUserId: principal.userId,
        action,
        targetType,
        targetId,
        metadata,
      },
    });
  }

  private throwKnownConflict(error: unknown): void {
    if (isPrismaUniqueViolation(error)) {
      throw new ConflictException('A record with the same identifier exists.');
    }
  }
}
