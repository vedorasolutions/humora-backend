import {
  employeeLookups,
  saveEmployeeLookup,
  deleteEmployeeLookup,
  type EmployeeLookupKind,
} from './employee-lookups.js';
import {
  Injectable,
  BadRequestException,
  NotFoundException,
  ConflictException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  readReferenceForm,
  saveReferenceForm,
  validateReferenceForm,
  type ReferenceKind,
  type ReferenceFormDto,
} from './reference-form.js';
import { DatabaseService } from '../../database/database.service.js';
import type {
  ProfileDto,
  MasterDto,
  EmployeeLookupDto,
  BankDto,
  EmploymentTypeDto,
  HolidayDto,
  WeeklyOffDto,
  ShiftDto,
} from './organization.dto.js';

@Injectable()
export class OrganizationService {
  constructor(private readonly db: DatabaseService) {}

  private async write<T>(
    tenantId: string,
    operation: (tx: Prisma.TransactionClient) => Promise<T>,
  ) {
    try {
      return await this.db.withTenant(tenantId, operation);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        if (error.code === 'P2025')
          throw new NotFoundException('Record not found.');
        if (error.code === 'P2002')
          throw new ConflictException(
            'This name or code is already in use in your company.',
          );
        if (error.code === 'P2003')
          throw new ConflictException(
            'This record is in use or a selected branch is no longer available.',
          );
      }
      throw error;
    }
  }

  listEmployeeLookup(tenantId: string, kind: EmployeeLookupKind) {
    return this.db.withTenant(tenantId, (tx) =>
      employeeLookups(tx, tenantId, kind),
    );
  }
  saveEmployeeLookup(
    tenantId: string,
    kind: EmployeeLookupKind,
    input: EmployeeLookupDto,
    id?: string,
  ) {
    return this.write(tenantId, (tx) =>
      saveEmployeeLookup(tx, tenantId, kind, input, id),
    );
  }
  deleteEmployeeLookup(tenantId: string, kind: EmployeeLookupKind, id: string) {
    return this.write(tenantId, (tx) =>
      deleteEmployeeLookup(tx, tenantId, kind, id),
    );
  }
  referenceForm(tenantId: string, kind: ReferenceKind) {
    return this.db.withTenant(tenantId, (tx) =>
      readReferenceForm(tx, tenantId, kind),
    );
  }
  configureReferenceForm(
    tenantId: string,
    kind: ReferenceKind,
    input: ReferenceFormDto,
  ) {
    return this.write(tenantId, (tx) =>
      saveReferenceForm(tx, tenantId, kind, input),
    );
  }
  profile(tenantId: string) {
    return this.db.withTenant(tenantId, (tx) =>
      tx.tenant.findUniqueOrThrow({
        where: { id: tenantId },
        select: { name: true, slug: true, profile: true },
      }),
    );
  }
  updateProfile(tenantId: string, input: ProfileDto) {
    const data = {
      displayName: input.name,
      legalName: input.legalName?.trim() || null,
      contactEmail: input.contactEmail?.toLowerCase() || null,
      contactNumber: input.contactNumber?.trim() || null,
      website: input.website?.trim() || null,
      address: input.address?.trim() || null,
      timeZone: input.timeZone,
      locale: input.locale,
    };
    return this.write(tenantId, async (tx) => {
      await tx.tenant.update({
        where: { id: tenantId },
        data: { name: input.name },
      });
      return tx.tenantProfile.upsert({
        where: { tenantId },
        create: { tenantId, ...data },
        update: data,
      });
    });
  }

  listDepartments(tenantId: string) {
    return this.db.withTenant(tenantId, (tx) =>
      tx.department.findMany({ where: { tenantId }, orderBy: { name: 'asc' } }),
    );
  }
  saveDepartment(tenantId: string, input: MasterDto, id?: string) {
    const data = { ...input, description: input.description?.trim() || null };
    return this.write(tenantId, async (tx) => {
      await validateReferenceForm(tx, tenantId, 'departments', input);
      return id
        ? tx.department.update({ where: { tenantId, id }, data })
        : tx.department.create({ data: { tenantId, ...data } });
    });
  }
  deleteDepartment(tenantId: string, id: string) {
    return this.write(tenantId, (tx) =>
      tx.department.delete({ where: { tenantId, id }, select: { id: true } }),
    );
  }

  listDesignations(tenantId: string) {
    return this.db.withTenant(tenantId, (tx) =>
      tx.designation.findMany({
        where: { tenantId },
        orderBy: { name: 'asc' },
      }),
    );
  }
  saveDesignation(tenantId: string, input: MasterDto, id?: string) {
    const data = { ...input, description: input.description?.trim() || null };
    return this.write(tenantId, async (tx) => {
      await validateReferenceForm(tx, tenantId, 'designations', input);
      return id
        ? tx.designation.update({ where: { tenantId, id }, data })
        : tx.designation.create({ data: { tenantId, ...data } });
    });
  }
  deleteDesignation(tenantId: string, id: string) {
    return this.write(tenantId, (tx) =>
      tx.designation.delete({ where: { tenantId, id }, select: { id: true } }),
    );
  }

  listGrades(tenantId: string) {
    return this.db.withTenant(tenantId, (tx) =>
      tx.grade.findMany({ where: { tenantId }, orderBy: { name: 'asc' } }),
    );
  }
  saveGrade(tenantId: string, input: MasterDto, id?: string) {
    const data = { ...input, description: input.description?.trim() || null };
    return this.write(tenantId, async (tx) => {
      await validateReferenceForm(tx, tenantId, 'grades', input);
      return id
        ? tx.grade.update({ where: { tenantId, id }, data })
        : tx.grade.create({ data: { tenantId, ...data } });
    });
  }
  deleteGrade(tenantId: string, id: string) {
    return this.write(tenantId, (tx) =>
      tx.grade.delete({ where: { tenantId, id }, select: { id: true } }),
    );
  }

  listEmploymentTypes(tenantId: string) {
    return this.db.withTenant(tenantId, (tx) =>
      tx.employmentType.findMany({
        where: { tenantId },
        orderBy: { name: 'asc' },
      }),
    );
  }
  saveEmploymentType(tenantId: string, input: EmploymentTypeDto, id?: string) {
    const data = {
      ...input,
      code: input.code ?? null,
      description: input.description?.trim() || null,
    };
    return this.write(tenantId, async (tx) => {
      await validateReferenceForm(tx, tenantId, 'employment-types', input);
      return id
        ? tx.employmentType.update({ where: { tenantId, id }, data })
        : tx.employmentType.create({ data: { tenantId, ...data } });
    });
  }
  deleteEmploymentType(tenantId: string, id: string) {
    return this.write(tenantId, (tx) =>
      tx.employmentType.delete({
        where: { tenantId, id },
        select: { id: true },
      }),
    );
  }

  listBanks(tenantId: string) {
    return this.db.withTenant(tenantId, (tx) =>
      tx.bank.findMany({ where: { tenantId }, orderBy: { name: 'asc' } }),
    );
  }
  saveBank(tenantId: string, input: BankDto, id?: string) {
    const data = { ...input, code: input.code ?? null };
    return this.write(tenantId, async (tx) => {
      await validateReferenceForm(tx, tenantId, 'banks', input);
      return id
        ? tx.bank.update({ where: { tenantId, id }, data })
        : tx.bank.create({ data: { tenantId, ...data } });
    });
  }
  deleteBank(tenantId: string, id: string) {
    return this.write(tenantId, async (tx) => {
      await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${tenantId},6))`;
      if (
        (await employeeLookups(tx, tenantId, 'bank-branches')).some(
          (row) => row.bankId === id,
        )
      )
        throw new ConflictException(
          'Remove bank branches before deleting the bank.',
        );
      return tx.bank.delete({ where: { tenantId, id }, select: { id: true } });
    });
  }

  listShifts(tenantId: string) {
    return this.db.withTenant(tenantId, (tx) =>
      tx.shift.findMany({ where: { tenantId }, orderBy: { name: 'asc' } }),
    );
  }
  saveShift(tenantId: string, input: ShiftDto, id?: string) {
    if (input.startTime === input.endTime)
      throw new BadRequestException('Shift start and end must differ.');
    const data = { ...input, description: input.description?.trim() || null };
    return this.write(tenantId, async (tx) => {
      await validateReferenceForm(tx, tenantId, 'shifts', input);
      return id
        ? tx.shift.update({ where: { tenantId, id }, data })
        : tx.shift.create({ data: { tenantId, ...data } });
    });
  }
  deleteShift(tenantId: string, id: string) {
    return this.write(tenantId, (tx) =>
      tx.shift.delete({ where: { tenantId, id }, select: { id: true } }),
    );
  }

  deleteHoliday(tenantId: string, id: string) {
    return this.write(tenantId, (tx) =>
      tx.holiday.delete({ where: { tenantId, id }, select: { id: true } }),
    );
  }

  deleteWeeklyOff(tenantId: string, id: string) {
    return this.write(tenantId, (tx) =>
      tx.weeklyOff.delete({ where: { tenantId, id }, select: { id: true } }),
    );
  }

  listHolidays(tenantId: string, year: number) {
    if (year < 1000 || year > 9999)
      throw new BadRequestException('Enter a four-digit year.');
    return this.db.withTenant(tenantId, (tx) =>
      tx.holiday.findMany({
        where: {
          tenantId,
          date: {
            gte: new Date(Date.UTC(year, 0, 1)),
            lt: new Date(Date.UTC(year + 1, 0, 1)),
          },
        },
        include: { branches: { select: { branchId: true } } },
        orderBy: [{ date: 'asc' }, { name: 'asc' }],
      }),
    );
  }

  // Serialize overlap checks per company. Shared branch locks prevent concurrent deactivation.
  private async lockCalendar(
    tx: Prisma.TransactionClient,
    tenantId: string,
    ids: string[],
  ) {
    await tx.$queryRaw`SELECT id FROM tenants WHERE id=${tenantId}::uuid FOR UPDATE`;
    if (!ids.length) return;
    const branches = await tx.$queryRaw<
      { id: string }[]
    >`SELECT id FROM branches WHERE tenant_id=${tenantId}::uuid AND id=ANY(${ids}::uuid[]) AND status='ACTIVE' FOR SHARE`;
    if (branches.length !== ids.length)
      throw new BadRequestException('Select active branches in this company.');
  }

  saveHoliday(tenantId: string, input: HolidayDto, id?: string) {
    const { allBranches, branchIds, name } = input;
    if (allBranches !== (branchIds.length === 0))
      throw new BadRequestException(
        'Choose either all branches or at least one specific branch.',
      );
    const date = new Date(input.date);
    if (date.getUTCFullYear() < 1000)
      throw new BadRequestException('Enter a valid holiday date.');
    return this.write(tenantId, async (tx) => {
      await this.lockCalendar(tx, tenantId, branchIds);
      const conflict = await tx.holiday.findFirst({
        where: {
          tenantId,
          date,
          ...(id ? { id: { not: id } } : {}),
          ...(allBranches
            ? {}
            : {
                OR: [
                  { allBranches: true },
                  { branches: { some: { branchId: { in: branchIds } } } },
                ],
              }),
        },
      });
      if (conflict)
        throw new ConflictException(
          'A holiday already covers this date and one or more selected branches.',
        );
      const data = {
        name,
        date,
        allBranches,
        description: input.description?.trim() || null,
      };
      const holiday = id
        ? await tx.holiday.update({ where: { id, tenantId }, data })
        : await tx.holiday.create({ data: { tenantId, ...data } });
      if (id)
        await tx.holidayBranch.deleteMany({
          where: { tenantId, holidayId: id },
        });
      if (branchIds.length)
        await tx.holidayBranch.createMany({
          data: branchIds.map((branchId) => ({
            tenantId,
            branchId,
            holidayId: holiday.id,
          })),
        });
      return {
        ...holiday,
        branches: branchIds.map((branchId) => ({ branchId })),
      };
    });
  }

  listWeeklyOffs(tenantId: string) {
    return this.db.withTenant(tenantId, (tx) =>
      tx.weeklyOff.findMany({
        where: { tenantId },
        orderBy: { branchId: { sort: 'asc', nulls: 'first' } },
      }),
    );
  }

  saveWeeklyOff(tenantId: string, input: WeeklyOffDto, id?: string) {
    const branchId = input.branchId ?? null;
    return this.write(tenantId, async (tx) => {
      await this.lockCalendar(tx, tenantId, branchId ? [branchId] : []);
      if (
        await tx.weeklyOff.findFirst({
          where: { tenantId, branchId, ...(id ? { id: { not: id } } : {}) },
        })
      )
        throw new ConflictException(
          'A weekly off already exists for this scope. Edit the existing rule.',
        );
      const data = { branchId, days: [...input.days].sort((a, b) => a - b) };
      return id
        ? tx.weeklyOff.update({ where: { tenantId, id }, data })
        : tx.weeklyOff.create({ data: { tenantId, ...data } });
    });
  }
}
