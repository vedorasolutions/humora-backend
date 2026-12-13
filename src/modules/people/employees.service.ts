import {
  Injectable,
  NotFoundException,
  ConflictException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Employee, Prisma } from '@prisma/client';
import { AuthDatabaseService } from '../../database/auth-database.service.js';
import { TenantAdminService } from '../tenant-admin/tenant-admin.service.js';
import {
  Access,
  check,
  date,
  eligible,
  requireAccess,
  serialize,
  uuid,
  type Actor,
  type Scope,
  type Tx,
} from './access.js';
import {
  masked,
  parseEmployee,
  privateKeys,
  profileKeys,
  seal,
  unseal,
  type Fields,
  type StatusDto,
} from './employee.dto.js';
import { Storage, type Upload } from './storage.js';

const identity = { id: true, firstName: true, lastName: true, code: true };
const label = { select: { id: true, name: true } };
const directory = {
  ...identity,
  branch: label,
  department: label,
  headsDepartmentId: true,
  designation: label,
  employmentType: label,
  joiningDate: true,
  status: true,
  photoId: true,
  manager: { select: { ...identity, branchId: true } },
};
function visible(
  row: Prisma.EmployeeGetPayload<{ select: typeof directory }>,
  scope: Scope,
) {
  const { photoId, manager, ...rest } = row;
  return {
    ...rest,
    photo: !!photoId,
    manager:
      manager && (!scope.branches || scope.branches.includes(manager.branchId))
        ? manager
        : null,
  };
}
async function validateManager(
  tx: Tx,
  s: Scope,
  id: string,
  managerId: string,
) {
  const seen = new Set([id]);
  let next: string | null = uuid(managerId);
  while (next) {
    check(!seen.has(next), 'Circular reporting relationship.');
    seen.add(next);
    const manager: {
      managerId: string | null;
      branchId: string;
      status: string;
    } | null = await tx.employee.findFirst({
      where: { tenantId: s.tenantId, id: next },
      select: { managerId: true, branchId: true, status: true },
    });
    check(manager && eligible.includes(manager.status), 'Manager unavailable.');
    if (seen.size === 2) s.branch(manager.branchId);
    next = manager.managerId;
  }
}
export function transition(old: string, status: string) {
  const options: Record<string, string[]> = {
    Upcoming: ['Active', 'Inactive'],
    Active: ['Notice Period', 'Inactive', 'Separated'],
    'Notice Period': ['Active', 'Separated'],
    Inactive: ['Active'],
    Separated: [],
  };
  check(options[old]?.includes(status), 'Invalid status transition.');
}
@Injectable()
export class EmployeesService {
  constructor(
    private access: Access,
    private storage: Storage,
    private admin: TenantAdminService,
    private auth: AuthDatabaseService,
  ) {}
  list(p: Actor, exporting = false) {
    return this.access.run(p, 'employees.read', false, async (tx, s) => {
      if (exporting) s.need('employees.export');
      const rows = await tx.employee.findMany({
        where: s.people,
        select: directory,
        orderBy: { firstName: 'asc' },
      });
      return rows.map((row) => visible(row, s));
    });
  }
  masters(p: Actor) {
    return this.access.run(p, 'employees.manage', false, async (tx, s) => {
      const where = { tenantId: p.tenantId, active: true };
      return {
        branchId: await tx.branch.findMany({
          where: {
            tenantId: p.tenantId,
            id: { in: s.branches },
            status: 'ACTIVE',
          },
          ...label,
        }),
        departmentId: await tx.department.findMany({ where, ...label }),
        designationId: await tx.designation.findMany({ where, ...label }),
        employmentTypeId: await tx.employmentType.findMany({ where, ...label }),
        gradeId: await tx.grade.findMany({ where, ...label }),
        shiftId: await tx.shift.findMany({ where, ...label }),
        bankId: s.has('employees.private')
          ? await tx.bank.findMany({ where, ...label })
          : [],
        managerId: (
          await tx.employee.findMany({
            where: { ...s.people, status: { in: eligible } },
            select: identity,
          })
        ).map((e) => ({
          id: e.id,
          name: [e.code, e.firstName, e.lastName].join(' '),
        })),
      };
    });
  }
  assignHead(p: Actor, departmentId: string, employeeId: string) {
    return this.access.run(p, 'employees.manage', true, async (tx, s) => {
      s.need('employees.read');
      s.need('organization.manage');
      requireAccess(!s.branches);
      const { tenantId } = p;
      const department = await tx.department.findFirstOrThrow({
        where: { tenantId, id: uuid(departmentId) },
      });
      const previous = await tx.employee.findFirst({
        where: { tenantId, headsDepartmentId: departmentId },
      });
      const next = employeeId ? await s.person(tx, employeeId) : null;
      if (next)
        check(
          department.active &&
            eligible.includes(next.status) &&
            next.departmentId === departmentId,
          'Select an eligible member of the department.',
        );
      for (const employee of [previous, next]) {
        if (!employee) continue;
        requireAccess(employee.membershipId !== p.membershipId);
        const assigned = employee === next;
        await tx.employee.update({
          where: { tenantId, id: employee.id },
          data: {
            headsDepartmentId: assigned ? departmentId : null,
            revision: { increment: 1 },
          },
        });
        await tx.employmentEvent.create({
          data: {
            tenantId,
            employeeId: employee.id,
            actor: p.membershipId,
            summary:
              (assigned ? 'Appointed' : 'Removed') +
              ' as head of ' +
              department.name,
          },
        });
      }
      return { id: departmentId };
    });
  }
  detail(p: Actor, id: string) {
    return this.access.run(p, 'employees.read', false, async (tx, s) => {
      const row = await tx.employee.findFirstOrThrow({
        where: { ...s.people, id: uuid(id) },
        include: {
          grade: label,
          shift: label,
          bank: label,
          membership: { select: { status: true } },
          events: {
            orderBy: { createdAt: 'desc' },
            select: { summary: true, createdAt: true },
          },
        },
      });
      const {
        secrets,
        reason,
        bank,
        bankId,
        membershipId,
        photoId,
        photoSize,
        photoMime,
        managerId,
        ...rest
      } = row;
      void membershipId;
      void photoSize;
      void photoMime;
      const manager = managerId
        ? await tx.employee.findFirst({
            where: { ...s.people, id: managerId },
            select: identity,
          })
        : null;
      return {
        ...rest,
        photo: !!photoId,
        managerId: manager?.id,
        manager,
        hiddenManager: !!managerId && !manager,
        ...(s.has('employees.private')
          ? { bank, bankId, masked: masked(unseal(secrets, p.tenantId + id)) }
          : {}),
        ...(s.has('employees.separate') ? { reason } : {}),
      };
    });
  }
  async photo(p: Actor, id: string) {
    const e = await this.access.run(p, 'employees.read', false, (tx, s) =>
      s.person(tx, id),
    );
    if (!e.photoId || !e.photoMime) throw new NotFoundException();
    return this.storage.open(p.tenantId, e.photoId, e.photoMime, 'photo', true);
  }
  async save(p: Actor, payload: string, file?: Upload, existingId?: string) {
    const d = parseEmployee(payload),
      id = existingId ? uuid(existingId) : randomUUID(),
      { tenantId } = p;
    const commit = (photo?: { id: string; mime: string; size: number }) =>
      this.access.run(p, 'employees.manage', true, async (tx, s) => {
        s.need('employees.read');
        const old = existingId ? await s.person(tx, id) : null;
        if (old) {
          requireAccess(old.membershipId !== p.membershipId);
          check(
            String(old.revision) === d.revision,
            'Profile changed. Reload before editing.',
          );
          check(!d.code || old.code === d.code, 'Employee code cannot change.');
          check(!d.invite, 'Use the portal action.');
        }
        s.branch(uuid(d.branchId));
        check(
          await tx.branch.count({
            where: { tenantId, id: d.branchId, status: 'ACTIVE' },
          }),
          'Select an active branch.',
        );
        const joiningDate = date(d.joiningDate);
        const status =
          old?.status ?? (joiningDate > s.today ? 'Upcoming' : 'Active');
        check(
          !eligible.includes(status) || joiningDate <= s.today,
          'Joining date cannot be in the future for active employees.',
        );
        if (old?.membershipId)
          check(
            old.branchId === d.branchId,
            'Linked portal accounts require a coordinated branch transfer.',
          );
        if (d.invite) {
          s.need('members.invite');
          check(
            eligible.includes(status) && (d.officialEmail || d.personalEmail),
            'Portal requires an eligible employee and email.',
          );
        }
        const active = (key: string) => ({
          where: { id: uuid(d[key]), tenantId, active: true },
        });
        if (d.departmentId)
          check(
            await tx.department.count(active('departmentId')),
            'Invalid department.',
          );
        if (d.designationId)
          check(
            await tx.designation.count(active('designationId')),
            'Invalid designation.',
          );
        if (d.employmentTypeId)
          check(
            await tx.employmentType.count(active('employmentTypeId')),
            'Invalid employment type.',
          );
        if (d.gradeId)
          check(await tx.grade.count(active('gradeId')), 'Invalid grade.');
        if (d.shiftId)
          check(await tx.shift.count(active('shiftId')), 'Invalid shift.');
        if (d.bankId) {
          s.need('employees.private');
          check(await tx.bank.count(active('bankId')), 'Invalid bank.');
        }
        let managerId = d.managerId || null;
        if (
          old?.managerId &&
          s.branches &&
          !(await tx.employee.count({
            where: { ...s.people, id: old.managerId },
          }))
        ) {
          check(!managerId, 'Manager outside branch scope.');
          managerId = old.managerId;
        } else if (managerId) await validateManager(tx, s, id, managerId);
        const headsDepartmentId = d.head ? d.departmentId : null;
        if ((old?.headsDepartmentId ?? null) !== headsDepartmentId) {
          s.need('organization.manage');
          requireAccess(!s.branches);
        }
        if (d.head)
          check(
            d.departmentId && eligible.includes(status),
            'Only eligible department members can be heads.',
          );
        let secrets = old?.secrets ?? null;
        if (privateKeys.some((k) => d[k])) {
          s.need('employees.private');
          const values = unseal(secrets, tenantId + id);
          for (const key of privateKeys) if (d[key]) values[key] = d[key];
          secrets = seal(values, tenantId + id);
        }
        const profile: Fields = {};
        for (const key of profileKeys) if (d[key]) profile[key] = d[key];
        const data = {
          firstName: d.firstName,
          lastName: d.lastName || null,
          joiningDate,
          branchId: d.branchId,
          departmentId: d.departmentId || null,
          designationId: d.designationId || null,
          employmentTypeId: d.employmentTypeId || null,
          gradeId: d.gradeId || null,
          shiftId: d.shiftId || null,
          bankId: s.has('employees.private') ? d.bankId || null : old?.bankId,
          managerId,
          headsDepartmentId,
          profile,
          secrets,
          revision: (old?.revision ?? 0) + 1,
          ...(photo
            ? {
                photoId: photo.id,
                photoMime: photo.mime,
                photoSize: photo.size,
              }
            : {}),
        };
        if (old) await tx.employee.update({ where: { id, tenantId }, data });
        else {
          let code = d.code?.toUpperCase();
          if (!code)
            do {
              const [seq] = await tx.$queryRaw<
                { n: bigint }[]
              >`SELECT nextval('employee_number') AS n`;
              code = 'EMP-' + String(seq.n).padStart(5, '0');
            } while (await tx.employee.count({ where: { tenantId, code } }));
          await tx.employee.create({
            data: { ...data, id, tenantId, code, status },
          });
        }
        const changes = old
          ? (
              [
                'branchId',
                'departmentId',
                'designationId',
                'managerId',
                'headsDepartmentId',
                'gradeId',
                'shiftId',
                'employmentTypeId',
                'joiningDate',
              ] as const
            )
              .filter((k) => String(old[k]) !== String(data[k]))
              .map(
                (k) =>
                  k
                    .replace(/Id$/, '')
                    .replace(/[A-Z]/g, (letter) => ' ' + letter.toLowerCase()) +
                  (data[k] instanceof Date
                    ? ' → ' + joiningDate.toISOString().slice(0, 10)
                    : data[k]
                      ? ' updated'
                      : ' removed'),
              )
          : [];
        await tx.employmentEvent.create({
          data: {
            tenantId,
            employeeId: id,
            actor: p.membershipId,
            summary: old
              ? changes.join(', ') || 'Profile updated'
              : 'Created · ' + status,
          },
        });
        return { id };
      });
    const result = file
      ? await this.storage.save(tenantId, file, true, commit)
      : await commit();
    if (d.invite) {
      try {
        await this.invite(p, id);
      } catch {
        return { ...result, inviteFailed: true };
      }
    }
    return result;
  }
  async invite(p: Actor, id: string) {
    const row = await this.access.run(
      p,
      'employees.manage',
      false,
      async (tx, s) => {
        s.need('members.invite');
        const e = await s.person(tx, id);
        check(eligible.includes(e.status), 'Employee is not eligible.');
        const profile = e.profile as Fields,
          email =
            e.portalEmail || profile.officialEmail || profile.personalEmail;
        check(email, 'Add an email first.');
        const invitation = e.membershipId
          ? await tx.tenantInvitation.findFirst({
              where: {
                tenantId: p.tenantId,
                membershipId: e.membershipId,
                status: 'PENDING',
              },
            })
          : null;
        check(!e.membershipId || invitation, 'No pending invitation.');
        return { e, email, invitation };
      },
    );
    if (row.invitation)
      return this.admin.resendInvitation(p, row.invitation.id);
    const { e, email } = row;
    return this.admin.createInvitation(
      p,
      {
        name: [e.firstName, e.lastName].filter(Boolean).join(' '),
        email,
        branchIds: [e.branchId],
      },
      async (tx, membershipId) => {
        await serialize(tx, p.tenantId);
        await tx.employee.update({
          where: {
            tenantId: p.tenantId,
            id,
            revision: e.revision,
            membershipId: null,
            status: { in: eligible },
          },
          data: {
            membershipId,
            portalEmail: email,
            revision: { increment: 1 },
          },
        });
      },
    );
  }
  async status(p: Actor, id: string, d: StatusDto) {
    const { tenantId } = p;
    const membershipId = await this.access.run(
      p,
      'employees.lifecycle',
      true,
      async (tx, s) => {
        const e = await s.person(tx, id),
          status = d.status;
        requireAccess(e.membershipId !== p.membershipId);
        transition(e.status, status);
        if (status === 'Active')
          check(e.joiningDate <= s.today, 'Joining date has not arrived.');
        const separating = status === 'Separated',
          notice = status === 'Notice Period';
        if (separating) {
          s.need('employees.separate');
          check(d.separationType?.trim(), 'Separation type required.');
        }
        const lastWorkingDate =
          notice || separating ? date(d.lastWorkingDate || '') : null;
        if (lastWorkingDate)
          check(
            lastWorkingDate >= e.joiningDate &&
              (notice
                ? lastWorkingDate >= s.today
                : lastWorkingDate <= s.today),
            'Check last working date.',
          );
        const disable = !eligible.includes(status);
        if (disable) {
          if (
            e.headsDepartmentId ||
            (await tx.employee.count({ where: { tenantId, managerId: id } }))
          )
            throw new ConflictException(
              'Reassign reports and department head duties first.',
            );
          if (e.membershipId) await this.revoke(tx, e);
        }
        await tx.employee.update({
          where: { id, tenantId },
          data: {
            status,
            lastWorkingDate,
            separationType: separating ? d.separationType : null,
            reason: separating ? d.reason : null,
            revision: { increment: 1 },
          },
        });
        await tx.employmentEvent.create({
          data: {
            tenantId,
            employeeId: id,
            actor: p.membershipId,
            summary:
              e.status +
              ' → ' +
              status +
              (lastWorkingDate ? ' · ' + d.lastWorkingDate : ''),
          },
        });
        return disable ? e.membershipId : null;
      },
    );
    if (membershipId)
      await this.auth.session.deleteMany({ where: { tenantId, membershipId } });
    return { id };
  }
  private async revoke(tx: Tx, e: Employee) {
    const { tenantId, membershipId } = e;
    if (!membershipId) return;
    const member = await tx.tenantMembership.findFirstOrThrow({
      where: { tenantId, id: membershipId },
      include: { roleAssignments: { include: { role: true } } },
    });
    check(
      member.roleAssignments.every((a) => a.role.code === 'EMPLOYEE'),
      'Resolve additional portal roles before deactivation.',
    );
    await tx.tenantInvitation.updateMany({
      where: { tenantId, membershipId, status: 'PENDING' },
      data: { status: 'REVOKED' },
    });
    await tx.tenantMembership.update({
      where: { tenantId, id: membershipId },
      data: { status: 'REVOKED', authVersion: { increment: 1 } },
    });
  }
}
