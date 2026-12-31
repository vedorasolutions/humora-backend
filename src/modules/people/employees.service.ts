import {
  Injectable,
  NotFoundException,
  ConflictException,
} from '@nestjs/common';
import { assertAttendanceOpen } from '../attendance/attendance-lock.js';
import { randomUUID } from 'node:crypto';
import { hashPassword } from 'better-auth/crypto';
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
  telephoneNumbers,
  unseal,
  type Fields,
  type StatusDto,
} from './employee.dto.js';
import {
  employeeLookups,
  type Lookup,
} from '../organization/employee-lookups.js';
import { Storage, type Upload } from './storage.js';
import {
  allocateCode,
  codeSettings,
  configureCode,
  type EmployeeCodeDto,
} from './employee-code.js';
import {
  employeeFormSettings,
  employeeFieldRequiredDuringSave,
  saveEmployeeForm,
  type EmployeeFormDto,
} from './employee-form.js';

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
  profile: true,
  manager: { select: { ...identity, branchId: true } },
};
function visible(
  row: Prisma.EmployeeGetPayload<{ select: typeof directory }>,
  scope: Scope,
  countries: Lookup[],
) {
  const { photoId, manager, profile, ...rest } = row;
  const fields = profile as Fields;
  return {
    ...rest,
    photo: !!photoId,
    telephoneNumbers: telephoneNumbers(fields.telephoneNumbers),
    country: countries.find((country) => country.id === fields.countryId),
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
      const countries = await employeeLookups(tx, p.tenantId, 'countries');
      return rows.map((row) => visible(row, s, countries));
    });
  }
  formSettings(p: Actor) {
    return this.access.run(p, 'employees.read', false, (tx) =>
      employeeFormSettings(tx, p.tenantId),
    );
  }
  configureForm(p: Actor, input: EmployeeFormDto) {
    return this.access.run(p, 'organization.manage', true, (tx, s) => {
      requireAccess(!s.branches);
      return saveEmployeeForm(tx, p.tenantId, input);
    });
  }
  codeSettings(p: Actor) {
    return this.access.run(p, 'organization.manage', false, (tx) =>
      codeSettings(tx, p.tenantId),
    );
  }
  configureCode(p: Actor, input: EmployeeCodeDto) {
    return this.access.run(p, 'organization.manage', true, (tx, s) => {
      requireAccess(!s.branches);
      return configureCode(tx, p.tenantId, input);
    });
  }
  codePreview(p: Actor) {
    return this.access.run(p, 'employees.manage', false, async (tx, s) => {
      s.need('employees.read');
      const { preview } = await codeSettings(tx, p.tenantId);
      return { preview };
    });
  }
  separationTypes(p: Actor) {
    return this.access.run(p, 'employees.separate', false, async (tx) =>
      (await employeeLookups(tx, p.tenantId, 'separation-types')).filter(
        (item) => item.active,
      ),
    );
  }
  masters(p: Actor) {
    return this.access.run(p, 'employees.manage', false, async (tx, s) => {
      const where = { tenantId: p.tenantId, active: true };
      const lookups = await Promise.all([
        employeeLookups(tx, p.tenantId, 'employee-categories'),
        employeeLookups(tx, p.tenantId, 'qualifications'),
        employeeLookups(tx, p.tenantId, 'separation-types'),
        employeeLookups(tx, p.tenantId, 'bank-branches'),
        employeeLookups(tx, p.tenantId, 'countries'),
        employeeLookups(tx, p.tenantId, 'states'),
        employeeLookups(tx, p.tenantId, 'cities'),
      ]);
      return {
        countryId: lookups[4].filter((row) => row.active),
        stateId: lookups[5].filter((row) => row.active),
        cityId: lookups[6].filter((row) => row.active),
        categoryId: lookups[0].filter((row) => row.active),
        qualificationId: lookups[1].filter((row) => row.active),
        separationType: lookups[2].filter((row) => row.active),
        bankBranchId: s.has('employees.private')
          ? lookups[3].filter((row) => row.active)
          : [],
        departmentHead: (
          await tx.employee.findMany({
            where: {
              ...s.people,
              headsDepartmentId: { not: null },
              status: { in: eligible },
            },
            select: { ...identity, headsDepartmentId: true },
          })
        ).map((e) => ({
          id: e.id,
          departmentId: e.headsDepartmentId,
          name: [e.code, e.firstName, e.lastName].filter(Boolean).join(' '),
        })),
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
        requireAccess(employee.membershipId !== p.actorId);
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
            actor: p.actorId,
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
      const profile = row.profile as Fields;
      const [
        categories,
        qualifications,
        departmentHead,
        bankBranches,
        countries,
        states,
        cities,
      ] = await Promise.all([
        employeeLookups(tx, p.tenantId, 'employee-categories'),
        employeeLookups(tx, p.tenantId, 'qualifications'),
        row.departmentId
          ? tx.employee.findFirst({
              where: { ...s.people, headsDepartmentId: row.departmentId },
              select: identity,
            })
          : null,
        s.has('employees.private')
          ? employeeLookups(tx, p.tenantId, 'bank-branches')
          : Promise.resolve([]),
        employeeLookups(tx, p.tenantId, 'countries'),
        employeeLookups(tx, p.tenantId, 'states'),
        employeeLookups(tx, p.tenantId, 'cities'),
      ]);
      const { bankBranchId, ...publicProfile } = profile;
      return {
        ...rest,
        profile: s.has('employees.private') ? profile : publicProfile,
        departmentHead,
        country: countries.find((item) => item.id === profile.countryId),
        state: states.find((item) => item.id === profile.stateId),
        city: cities.find((item) => item.id === profile.cityId),
        telephoneNumbers: telephoneNumbers(profile.telephoneNumbers),
        category: categories.find((item) => item.id === profile.categoryId),
        qualification: qualifications.find(
          (item) => item.id === profile.qualificationId,
        ),
        photo: !!photoId,
        managerId: manager?.id,
        manager,
        hiddenManager: !!managerId && !manager,
        ...(s.has('employees.private')
          ? {
              bank,
              bankId,
              bankBranchId,
              bankBranch: bankBranches.find((item) => item.id === bankBranchId),
              masked: masked(unseal(secrets, p.tenantId + id)),
            }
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
    const passwordHash = d.password ? await hashPassword(d.password) : null;
    delete d.password;
    const commit = (photo?: { id: string; mime: string; size: number }) =>
      this.access.run(p, 'employees.manage', true, async (tx, s) => {
        s.need('employees.read');
        const old = existingId ? await s.person(tx, id) : null;
        if (old) {
          requireAccess(old.membershipId !== p.actorId);
          check(
            String(old.revision) === d.revision,
            'Profile changed. Reload before editing.',
          );
          check(!d.code || old.code === d.code, 'Employee code cannot change.');
          check(!d.invite, 'Use the portal action.');
        }
        if (!old) check(!d.code, 'Employee code is generated automatically.');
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
        if (d.invite || passwordHash) {
          s.need('members.invite');
          check(
            (eligible.includes(status) ||
              (passwordHash && status === 'Upcoming')) &&
              (d.officialEmail || d.personalEmail),
            'Portal requires an eligible employee and email.',
          );
        }
        if (passwordHash) {
          check(!old?.membershipId, 'Employee already has a portal account.');
          check(!d.invite, 'Choose a password or an email invitation.');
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
        const oldProfile = (old?.profile ?? {}) as Fields;
        for (const [field, kind, parentField] of [
          ['countryId', 'countries', null],
          ['stateId', 'states', 'countryId'],
          ['cityId', 'cities', 'stateId'],
        ] as const) {
          if (!d[field]) continue;
          const location = (await employeeLookups(tx, tenantId, kind)).find(
            (item) => item.id === d[field],
          );
          check(
            location &&
              (location.active || oldProfile[field] === location.id) &&
              (!parentField ||
                (d[parentField] && location.parentId === d[parentField])),
            'Select a valid ' +
              field.replace('Id', '') +
              ' for the employee address.',
          );
        }
        if (d.bankBranchId !== undefined) s.need('employees.private');
        if (d.bankBranchId && d.bankBranchId !== 'none') {
          const selectedBranch = (
            await employeeLookups(tx, tenantId, 'bank-branches')
          ).find((item) => item.id === d.bankBranchId);
          check(
            selectedBranch &&
              (selectedBranch.active ||
                oldProfile.bankBranchId === selectedBranch.id) &&
              selectedBranch.bankId === d.bankId,
            'Select a bank branch belonging to the selected bank.',
          );
          check(
            !d.ifsc || d.ifsc === selectedBranch.code,
            'IFSC must match the selected bank branch.',
          );
          d.ifsc = selectedBranch.code;
        } else if (
          d.bankBranchId === 'none' ||
          (s.has('employees.private') && old?.bankId !== (d.bankId || null))
        ) {
          delete d.bankBranchId;
        } else if (oldProfile.bankBranchId) {
          d.bankBranchId = oldProfile.bankBranchId;
        }
        if (s.has('employees.private') && d.bankId && d.ifsc) {
          const known = (
            await employeeLookups(tx, tenantId, 'bank-branches')
          ).find(
            (item) =>
              item.active && item.bankId === d.bankId && item.code === d.ifsc,
          );
          if (known) d.bankBranchId = known.id;
          else if (
            !d.bankBranchId ||
            d.bankBranchId === oldProfile.bankBranchId
          ) {
            const existingBranch = (
              await employeeLookups(tx, tenantId, 'bank-branches')
            ).find((item) => item.id === d.bankBranchId);
            if (existingBranch?.code !== d.ifsc) delete d.bankBranchId;
          }
        }

        const fullSetup =
          d.setupComplete === 'yes' || oldProfile.setupComplete === 'yes';
        if (fullSetup) {
          check(
            d.departmentId &&
              d.designationId &&
              d.employmentTypeId &&
              d.categoryId &&
              d.qualificationId,
            'Department, designation, employment type, category and highest qualification are required to complete employee setup.',
          );
        }
        const categories = await employeeLookups(
          tx,
          tenantId,
          'employee-categories',
        );
        if (d.categoryId)
          check(
            categories.some(
              (item) =>
                item.id === d.categoryId &&
                (item.active || oldProfile.categoryId === item.id),
            ),
            'Select an active employee category.',
          );
        const qualifications = await employeeLookups(
          tx,
          tenantId,
          'qualifications',
        );
        const qualification = qualifications.find(
          (item) => item.id === d.qualificationId,
        );
        if (d.qualificationId) {
          check(
            qualification &&
              (qualification.active ||
                oldProfile.qualificationId === qualification.id),
            'Select an active qualification.',
          );
          if (fullSetup && qualification.code !== 'NONE') {
            check(
              d.institution && d.passingYear && d.academicScoreType,
              'Institution, passing year and score type are required for a completed qualification.',
            );
            if (d.academicScoreType !== 'Not applicable')
              check(d.academicScore, 'Academic score is required.');
            if (d.academicScoreType === 'CGPA')
              check(
                d.academicScoreScale &&
                  Number(d.academicScoreScale) > 0 &&
                  Number(d.academicScoreScale) <= 100,
                'Select a valid CGPA scale.',
              );
          }
        }
        if (d.experienceLevel === 'Experienced')
          check(
            d.experienceYears !== undefined && d.experienceMonths !== undefined,
            'Enter total experience in years and months.',
          );
        if (d.confirmationDate)
          check(
            date(d.confirmationDate) >= joiningDate,
            'Confirmation date must be on or after joining date.',
          );
        const { fields } = await employeeFormSettings(tx, tenantId);
        for (const [key, field] of Object.entries(fields)) {
          if (
            field.required &&
            key !== 'code' &&
            employeeFieldRequiredDuringSave(key) &&
            (fullSetup ||
              ![
                'departmentId',
                'designationId',
                'employmentTypeId',
                'categoryId',
                'qualificationId',
              ].includes(key))
          )
            check(
              key === 'managerId' ? managerId : d[key],
              field.label + ' is required.',
            );
        }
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
        if (fullSetup) d.setupComplete = 'yes';
        if (qualification?.code === 'NONE')
          for (const key of [
            'institution',
            'course',
            'specialization',
            'passingYear',
            'academicScoreType',
            'academicScore',
            'academicScoreScale',
          ])
            delete d[key];
        if (d.experienceLevel === 'Fresher') {
          delete d.previousEmployer;
          d.experienceYears = '0';
          d.experienceMonths = '0';
        }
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
          const code = await allocateCode(tx, tenantId);
          await tx.employee.create({
            data: { ...data, id, tenantId, code, status },
          });
        }
        if (passwordHash) {
          const email = d.officialEmail || d.personalEmail;
          const userId = randomUUID();
          const [created] = await tx.$queryRaw<{ created: boolean }[]>`
            SELECT humora_app.create_employee_credential(
              ${userId}, ${randomUUID()}, ${email},
              ${[d.firstName, d.lastName].filter(Boolean).join(' ')}, ${passwordHash}
            ) AS created
          `;
          check(
            created?.created,
            'Email already has an account. Use the portal invitation instead.',
          );
          const role = await tx.tenantRole.findUniqueOrThrow({
            where: { tenantId_code: { tenantId, code: 'EMPLOYEE' } },
          });
          const membership = await tx.tenantMembership.create({
            data: {
              tenantId,
              userId,
              status: status === 'Upcoming' ? 'SUSPENDED' : 'ACTIVE',
            },
          });
          await tx.tenantMembershipRole.create({
            data: {
              tenantId,
              membershipId: membership.id,
              roleId: role.id,
              assignedByUserId: p.userId,
            },
          });
          await tx.tenantMembershipBranch.create({
            data: {
              tenantId,
              membershipId: membership.id,
              branchId: d.branchId,
              assignedByUserId: p.userId,
            },
          });
          await tx.employee.update({
            where: { id, tenantId },
            data: { membershipId: membership.id, portalEmail: email },
          });
          await tx.tenantAuditEvent.create({
            data: {
              tenantId,
              actorMembershipId: p.membershipId,
              platformActorId: p.companyPermissions ? p.userId : null,
              actorUserId: p.userId,
              action: 'tenant.members.password_created',
              targetType: 'membership',
              targetId: membership.id,
            },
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
            actor: p.actorId,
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
  async remove(p: Actor, id: string) {
    const { tenantId } = p;
    const membershipId = await this.access.run(
      p,
      'employees.manage',
      true,
      async (tx, s) => {
        const e = await s.person(tx, id);
        requireAccess(!(await s.ownsEmployee(tx, e)));
        const where = { tenantId, employeeId: id };
        if (
          (await tx.payrollAdjustment.count({ where })) ||
          (await tx.payrollDraft.count({ where })) ||
          (await tx.payrollStatRule.count({ where })) ||
          (await tx.payrollReview.count({ where })) ||
          (await tx.finalizedPayroll.count({ where }))
        )
          throw new ConflictException('Employee has linked payroll records.');
        const { _count: linked } = await tx.employee.findUniqueOrThrow({
          where: { tenantId, id },
          select: {
            _count: {
              select: {
                reports: true,
                documents: true,
                salaryAssignments: true,
                attendanceAssignments: true,
                attendancePunches: true,
                attendanceDaily: true,
                attendanceCorrections: true,
                attendanceMonthReviews: true,
                leaveAssignments: true,
                leaveApplications: true,
                leaveSlots: true,
                leaveEntries: true,
              },
            },
          },
        });
        if (linked.reports)
          throw new ConflictException(
            'Reassign reporting employees before deleting this employee.',
          );
        if (Object.values(linked).some((count) => count > 0))
          throw new ConflictException(
            'Employee has linked attendance, leave, salary or document records.',
          );
        if (e.membershipId) await this.revoke(tx, e);
        await tx.employmentEvent.deleteMany({ where });
        await tx.employee.delete({ where: { tenantId, id } });
        await tx.tenantAuditEvent.create({
          data: {
            tenantId,
            actorMembershipId: p.membershipId,
            platformActorId: p.companyPermissions ? p.userId : null,
            actorUserId: p.userId,
            action: 'tenant.employees.deleted',
            targetType: 'employee',
            targetId: id,
          },
        });
        return e.membershipId;
      },
    );
    if (membershipId)
      await this.auth.session.deleteMany({ where: { tenantId, membershipId } });
    return { id };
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
        requireAccess(e.membershipId !== p.actorId);
        transition(e.status, status);
        if (status === 'Active')
          check(e.joiningDate <= s.today, 'Joining date has not arrived.');
        const separating = status === 'Separated',
          notice = status === 'Notice Period';
        if (separating) {
          s.need('employees.separate');
          check(d.separationType?.trim(), 'Separation type required.');
          const types = await employeeLookups(tx, tenantId, 'separation-types');
          check(
            types.some((item) => item.active && item.name === d.separationType),
            'Select an active separation type.',
          );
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
        const oldLeaving = e.lastWorkingDate;
        if (oldLeaving?.getTime() !== lastWorkingDate?.getTime()) {
          const dates = [oldLeaving, lastWorkingDate].filter(
            (value): value is Date => value !== null,
          );
          if (dates.length) {
            const earliest = new Date(
              Math.min(...dates.map((value) => value.getTime())) + 86400000,
            );
            const latest =
              dates.length === 2
                ? new Date(Math.max(...dates.map((value) => value.getTime())))
                : undefined;
            await assertAttendanceOpen(tx, tenantId, id, earliest, latest);
          }
        }
        const disable = !eligible.includes(status);
        if (e.status === 'Upcoming' && status === 'Active' && e.membershipId) {
          await tx.tenantMembership.updateMany({
            where: { tenantId, id: e.membershipId, status: 'SUSPENDED' },
            data: { status: 'ACTIVE', authVersion: { increment: 1 } },
          });
        }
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
            actor: p.actorId,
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
