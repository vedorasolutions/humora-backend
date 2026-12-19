import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  createParamDecorator,
  type ExecutionContext,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type {
  AuthenticatedRequest,
  TenantAuthenticatedContext,
} from '../../auth/auth-context.js';
import { DatabaseService } from '../../database/database.service.js';
import { TenantAdminService } from '../tenant-admin/tenant-admin.service.js';
import { isDateString, isUUID } from 'class-validator';

export type Actor = TenantAuthenticatedContext;
export type Tx = Prisma.TransactionClient;
export const Principal = createParamDecorator(
  (_: unknown, c: ExecutionContext) => {
    const p = c.switchToHttp().getRequest<AuthenticatedRequest>().authContext;
    if (p?.scope !== 'TENANT') throw new ForbiddenException();
    return p;
  },
);
export function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new BadRequestException(message);
}
export function uuid(id: string) {
  check(isUUID(id), 'Invalid reference.');
  return id;
}
export function date(value: string) {
  check(
    /^\d{4}-\d\d-\d\d$/.test(value) && isDateString(value, { strict: true }),
    'Invalid date.',
  );
  return new Date(value);
}
export const eligible = ['Active', 'Notice Period'];
export function requireAccess(ok: boolean) {
  if (!ok) throw new ForbiddenException();
}
export async function serialize(tx: Tx, tenant: string) {
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${tenant},6))`;
}
export class Scope {
  constructor(
    readonly actor: Actor,
    readonly permissions: string[],
    readonly branches: string[] | undefined,
    readonly today: Date,
  ) {}
  has(name: string) {
    return this.permissions.includes('tenant.' + name);
  }
  need(name: string) {
    requireAccess(this.has(name));
  }
  get tenantId() {
    return this.actor.tenantId;
  }
  get people() {
    return {
      tenantId: this.tenantId,
      branchId: this.branches ? { in: this.branches } : undefined,
    };
  }
  branch(id: string) {
    requireAccess(!this.branches || this.branches.includes(uuid(id)));
  }
  async person(tx: Tx, id: string) {
    const e = await tx.employee.findFirst({
      where: { ...this.people, id: uuid(id) },
    });
    if (!e) throw new NotFoundException('Employee not found.');
    return e;
  }
  async ownsEmployee(tx: Tx, employee: { membershipId: string | null }) {
    if (!employee.membershipId) return false;
    if (employee.membershipId === this.actor.membershipId) return true;
    if (!this.actor.companyPermissions) return false;
    return !!(await tx.tenantMembership.findFirst({
      where: {
        tenantId: this.tenantId,
        id: employee.membershipId,
        userId: this.actor.userId,
      },
      select: { id: true },
    }));
  }
  async linked(tx: Tx) {
    if (!this.actor.membershipId) return null;
    return tx.employee.findFirst({
      where: {
        ...this.people,
        membershipId: this.actor.membershipId,
        membership: { status: 'ACTIVE' },
        status: { in: eligible },
        joiningDate: { lte: this.today },
      },
      select: { id: true, branchId: true },
    });
  }
  async self(tx: Tx) {
    const me = await this.linked(tx);
    if (!me)
      throw new NotFoundException(
        'No eligible employee linked to this account.',
      );
    return me;
  }
  async teamDocuments(tx: Tx) {
    if (!this.has('members.read')) return false;
    if (this.has('documents.read')) return true;
    if (!this.actor.membershipId) return false;
    // The built-in manager role can review verified files without an HR library grant.
    return !!(await tx.tenantMembershipRole.findFirst({
      where: {
        tenantId: this.tenantId,
        membershipId: this.actor.membershipId,
        role: { isSystem: true, code: 'MANAGER' },
      },
      select: { roleId: true },
    }));
  }
}
@Injectable()
export class Access {
  constructor(
    private db: DatabaseService,
    private admin: TenantAdminService,
  ) {}
  async run<T>(
    actor: Actor,
    permission: string | null,
    write: boolean,
    fn: (tx: Tx, s: Scope) => Promise<T>,
    timeout?: number,
  ) {
    const { tenantId, membershipId } = actor;
    const { permissions } = await this.admin.context(actor);
    try {
      return await this.db.withTenant(
        tenantId,
        async (tx) => {
          if (write) await serialize(tx, tenantId);
          const all = permissions.some((p) =>
            ['tenant.members.read_all', 'tenant.branches.manage'].includes(p),
          );
          let branches: string[] | undefined;
          if (!all) {
            if (!membershipId) throw new ForbiddenException();
            branches = (
              await tx.tenantMembershipBranch.findMany({
                where: { tenantId, membershipId },
              })
            ).map((b) => b.branchId);
          }
          const timeZone =
            (await tx.tenantProfile.findUnique({ where: { tenantId } }))
              ?.timeZone ?? 'UTC';
          const s = new Scope(
            actor,
            permissions,
            branches,
            new Date(
              new Intl.DateTimeFormat('sv-SE', { timeZone }).format(new Date()),
            ),
          );
          if (permission !== null) s.need(permission);
          return fn(tx, s);
        },
        timeout,
      );
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError) {
        if (e.code === 'P2002')
          throw new ConflictException(
            'Name, code or assignment already in use.',
          );
        if (e.code === 'P2003')
          throw new ConflictException('Invalid or referenced record.');
        if (e.code === 'P2025') throw new NotFoundException();
      }
      throw e;
    }
  }
}
