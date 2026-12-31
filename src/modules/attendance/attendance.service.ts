import { assertAttendanceOpen } from './attendance-lock.js';
import {
  Injectable,
  NotFoundException,
  ForbiddenException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import {
  Access,
  type Actor,
  type Scope,
  type Tx,
  uuid,
  check,
} from '../people/access.js';
import { calendar } from '../people/portal.service.js';
import { directory } from '../people/workflow.js';
import { FormulaService } from '../formulas/formulas.module.js';
import { Decimal } from '../formulas/engine.js';
import {
  calculateDay,
  overlapsWorkDate,
  summarizeMonth,
  validatePolicy,
  weeklyOffFor,
  exceptionPeriodStart,
  exceptionMarked,
  applyException,
  validateShift,
  policyInputs,
  specs,
  day,
  dayMs,
  iso,
  parsePunch,
  checkWindow,
  shiftWindow,
  isRecord,
  type FormulaCode,
  type Formulas,
  type PolicyConfig,
  type ShiftSnapshot,
  type Punch,
  type CalendarEvidence,
  type DailyResult,
  type SummaryDay,
} from './attendance-math.js';

export type PolicyBody = {
  code?: string;
  policyNumber?: string;
  ruleId?: string;
  shiftGroupId?: string;
  approvalStages?: { primary: string; fallback?: string }[];
  name: string;
  effectiveFrom: string;
  config: PolicyConfig;
  formulas: Record<FormulaCode, string>;
};
export type AssignmentBody = {
  employeeId: string;
  policyId: string;
  shiftId?: string;
  effectiveFrom: string;
};
type PunchRow = {
  employeeId: string;
  workDate: string;
  occurredAt: string;
  direction: string;
};
export type IngestBody = { reason: string; rows: PunchRow[] };
export type CalculateBody = {
  from: string;
  to: string;
  employeeIds?: string[];
};
export type CorrectionBody = {
  employeeId: string;
  workDate: string;
  reason: string;
  explicitAbsent: boolean;
  punches: Punch[];
};
type Assignment = Prisma.AttendanceAssignmentGetPayload<{
  include: { policy: true };
}>;
type Employee = Prisma.EmployeeGetPayload<object>;
type Calendar = Awaited<ReturnType<typeof calendar>>[number];
const json = (v: unknown) => v as Prisma.InputJsonValue;
function label(value: unknown, field: string, max = 160) {
  check(
    typeof value === 'string' &&
      value.trim().length > 0 &&
      value.trim().length <= max,
    field + ' required',
  );
  return value.trim();
}
function code(value: unknown) {
  check(
    typeof value === 'string' && /^[A-Z][A-Z0-9_]{0,39}$/.test(value),
    'Invalid attendance policy code',
  );
  return value;
}
function dates(from: unknown, to: unknown) {
  const start = day(from),
    end = day(to);
  check(
    end >= start && +end - +start < 31 * dayMs,
    'Select a range of up to 31 dates',
  );
  return Array.from(
    { length: (+end - +start) / dayMs + 1 },
    (_, i) => new Date(+start + i * dayMs),
  );
}
function employment(employee: Employee, workDate: Date) {
  return (
    workDate >= employee.joiningDate &&
    (!employee.lastWorkingDate || workDate <= employee.lastWorkingDate)
  );
}
function policyAppliesOn(value: unknown, date: Date) {
  const config = validatePolicy(value);
  return (
    config.enabled !== false &&
    (!config.effectiveTo || date <= day(config.effectiveTo))
  );
}
function scoped(scope: Scope) {
  if (scope.branches !== undefined)
    throw new ForbiddenException(
      'Company-wide access required for attendance policy masters',
    );
}
@Injectable()
export class AttendanceService {
  constructor(
    private readonly access: Access,
    private readonly formulaService: FormulaService,
  ) {}
  private auditData(
    actor: Actor,
    action: string,
    targetType: string,
    targetId: string,
    metadata?: Prisma.InputJsonValue,
  ) {
    return {
      tenantId: actor.tenantId,
      actorUserId: actor.userId,
      actorMembershipId: actor.membershipId,
      platformActorId: actor.companyPermissions ? actor.userId : null,
      action: 'attendance.' + action,
      targetType,
      targetId,
      metadata,
    };
  }
  private audit(
    tx: Tx,
    actor: Actor,
    action: string,
    type: string,
    id: string,
    metadata?: Prisma.InputJsonValue,
  ) {
    return tx.tenantAuditEvent.create({
      data: this.auditData(actor, action, type, id, metadata),
    });
  }
  private async resolveFormulas(
    tx: Tx,
    actor: Actor,
    ids: unknown,
    config: PolicyConfig,
    when: Date,
    requireCurrent = false,
  ) {
    check(
      isRecord(ids) && Object.keys(ids).length === Object.keys(specs).length,
      'Select every required daily and monthly formula',
    );
    const result = {} as Formulas;
    const parameters = policyInputs(config);
    for (const key of Object.keys(specs) as FormulaCode[]) {
      const formula = await this.formulaService.attendanceVersion(
        tx,
        actor,
        uuid(ids[key] as string),
        when,
        requireCurrent,
      );
      check(formula.version.code === key, 'Incorrect formula code: ' + key);
      const expected: Record<string, string> = { ...specs[key] };
      const snapshot = Object.values(
        formula.version.dependencySnapshot as Record<
          string,
          { parameters: Record<string, string> }
        >,
      );
      for (const name of Object.keys(expected)) {
        const fixed = snapshot
          .filter((rule) => Object.hasOwn(rule.parameters, name))
          .map((rule) => rule.parameters[name]);
        if (fixed.length) {
          check(
            Object.hasOwn(parameters, name) &&
              fixed.every((value) => new Decimal(value).eq(parameters[name])),
            'Formula parameter must match attendance policy: ' +
              key +
              '.' +
              name,
          );
          if (!Object.hasOwn(formula.inputs, name)) delete expected[name];
        }
      }
      check(
        Object.keys(formula.inputs).length === Object.keys(expected).length &&
          Object.entries(expected).every(
            ([name, type]) => formula.inputs[name] === type,
          ),
        'Invalid attendance formula input interface: ' + key,
      );
      result[key] = {
        id: formula.version.id,
        inputs: formula.inputs,
        calculate: formula.calculate,
      };
    }
    return result;
  }
  list(actor: Actor) {
    return this.access.run(
      actor,
      'attendance.read',
      false,
      async (tx, scope) => {
        const tenantId = actor.tenantId;
        const employees = await tx.employee.findMany({
          where: scope.people,
          select: {
            id: true,
            code: true,
            firstName: true,
            lastName: true,
            shiftId: true,
            branchId: true,
            joiningDate: true,
            lastWorkingDate: true,
            status: true,
          },
          orderBy: { code: 'asc' },
        });
        const assignments = await tx.attendanceAssignment.findMany({
          where: { tenantId, employee: scope.people },
          orderBy: [{ effectiveFrom: 'desc' }, { version: 'desc' }],
        });
        const shifts = await tx.shift.findMany({
          where: { tenantId },
          select: {
            id: true,
            code: true,
            name: true,
            startTime: true,
            endTime: true,
            active: true,
          },
          orderBy: { code: 'asc' },
        });
        const formulas = await tx.formulaVersion.findMany({
          where: {
            tenantId,
            status: 'ACTIVE',
            approvedBy: { not: null },
            code: { in: Object.keys(specs) },
            template: { statutory: false },
          },
          select: {
            id: true,
            code: true,
            version: true,
            effectiveFrom: true,
            rule: true,
            template: { select: { name: true } },
          },
          orderBy: [{ code: 'asc' }, { version: 'desc' }],
        });
        const corrections = await tx.attendanceCorrection.findMany({
          where: { tenantId, employee: scope.people },
          orderBy: { createdAt: 'desc' },
        });
        const masters =
          scope.branches === undefined
            ? {
                branchIds: await tx.branch.findMany({
                  where: { tenantId, status: 'ACTIVE' },
                  select: { id: true, name: true },
                }),
                categoryIds: await tx.employmentType.findMany({
                  where: { tenantId, active: true },
                  select: { id: true, name: true },
                }),
                departmentIds: await tx.department.findMany({
                  where: { tenantId, active: true },
                  select: { id: true, name: true },
                }),
                designationIds: await tx.designation.findMany({
                  where: { tenantId, active: true },
                  select: { id: true, name: true },
                }),
                gradeIds: await tx.grade.findMany({
                  where: { tenantId, active: true },
                  select: { id: true, name: true },
                }),
              }
            : undefined;
        return {
          masters,
          shiftGroups: await tx.shiftGroup.findMany({
            where: { tenantId },
            include: { mappings: true },
            orderBy: [{ code: 'asc' }, { version: 'desc' }],
          }),
          ruleMasters: await tx.attendanceRuleMaster.findMany({
            where: { tenantId },
            orderBy: [{ code: 'asc' }, { version: 'desc' }],
          }),
          approvalOptions:
            scope.branches === undefined && scope.has('attendance.manage')
              ? (await directory(tx, scope, 'tenant.attendance.approve'))
                  .options
              : [],
          policies: await tx.attendancePolicy.findMany({
            where: { tenantId },
            include: { approvalRoutes: true },
            orderBy: [{ code: 'asc' }, { version: 'desc' }],
          }),
          employees,
          assignments,
          shifts,
          formulas,
          corrections,
          requiredFormulaCodes: Object.keys(specs),
          viewerId: actor.userId,
          companyWide: scope.branches === undefined,
          today: iso(scope.today),
        };
      },
    );
  }
  createShiftGroup(actor: Actor, body: Record<string, unknown>) {
    return this.access.run(
      actor,
      'attendance.manage',
      true,
      async (tx, scope) => {
        scoped(scope);
        const tenantId = actor.tenantId,
          groupCode = code(body.code),
          effectiveFrom = day(body.effectiveFrom);
        const ids = (value: unknown) => {
          check(
            Array.isArray(value) && value.length > 0 && value.length <= 500,
            'Select group members',
          );
          const result = value.map((id) => uuid(String(id)));
          check(
            new Set(result).size === result.length,
            'Duplicate group member',
          );
          return result;
        };
        const branchIds = ids(body.branchIds),
          shiftIds = ids(body.shiftIds),
          defaultShiftId = uuid(String(body.defaultShiftId));
        check(
          shiftIds.includes(defaultShiftId),
          'Default shift must belong to group',
        );
        check(
          (await tx.branch.count({
            where: { tenantId, status: 'ACTIVE', id: { in: branchIds } },
          })) === branchIds.length &&
            (await tx.shift.count({
              where: { tenantId, active: true, id: { in: shiftIds } },
            })) === shiftIds.length,
          'Choose active company branches and shifts',
        );
        check(typeof body.active === 'boolean', 'Enabled status required');
        const previous = await tx.shiftGroup.findFirst({
          where: { tenantId, code: groupCode },
          orderBy: { version: 'desc' },
        });
        check(
          !previous ||
            (previous.effectiveFrom < effectiveFrom &&
              previous.approvalStatus !== 'PENDING'),
          'Decide previous group and select a later date',
        );
        const row = await tx.shiftGroup.create({
          data: {
            tenantId,
            code: groupCode,
            name: label(body.name, 'Group name'),
            version: (previous?.version ?? 0) + 1,
            effectiveFrom,
            description:
              typeof body.description === 'string'
                ? body.description.slice(0, 1000)
                : '',
            active: body.active,
            branchIds,
            defaultShiftId,
            createdBy: actor.userId,
          },
        });
        await tx.shiftGroupMapping.createMany({
          data: shiftIds.map((shiftId) => ({
            tenantId,
            groupId: row.id,
            shiftId,
          })),
        });
        await this.audit(
          tx,
          actor,
          'shift_group.create',
          'shift_group',
          row.id,
        );
        return row;
      },
    );
  }
  decideShiftGroup(actor: Actor, id: string, approved: boolean) {
    return this.access.run(
      actor,
      'attendance.approve',
      true,
      async (tx, scope) => {
        scoped(scope);
        const where = {
          tenantId_id: { tenantId: actor.tenantId, id: uuid(id) },
        };
        const row = await tx.shiftGroup.findUniqueOrThrow({ where });
        check(row.approvalStatus === 'PENDING', 'Group already decided');
        if (row.createdBy === actor.userId)
          throw new ForbiddenException('Independent approver required');
        const result = await tx.shiftGroup.update({
          where,
          data: {
            approvalStatus: approved ? 'APPROVED' : 'REJECTED',
            approvedBy: actor.userId,
            approvedAt: new Date(),
          },
        });
        await this.audit(
          tx,
          actor,
          approved ? 'shift_group.approve' : 'shift_group.reject',
          'shift_group',
          row.id,
        );
        return result;
      },
    );
  }
  createRule(actor: Actor, body: PolicyBody) {
    return this.access.run(
      actor,
      'attendance.manage',
      true,
      async (tx, scope) => {
        scoped(scope);
        const tenantId = actor.tenantId,
          ruleCode = code(body.code),
          effectiveFrom = day(body.effectiveFrom);
        const config = validatePolicy(body.config);
        check(
          !config.scope &&
            !config.shiftStartTime &&
            !config.shiftEndTime &&
            !config.effectiveTo,
          'Rule configuration cannot contain policy scope or shift overrides',
        );
        const previous = await tx.attendanceRuleMaster.findFirst({
          where: { tenantId, code: ruleCode },
          orderBy: { version: 'desc' },
        });
        check(
          !previous ||
            (previous.effectiveFrom < effectiveFrom &&
              previous.approvalStatus !== 'PENDING'),
          'Decide previous rule and choose a later effective date',
        );
        const row = await tx.attendanceRuleMaster.create({
          data: {
            tenantId,
            code: ruleCode,
            name: label(body.name, 'Rule name'),
            version: (previous?.version ?? 0) + 1,
            effectiveFrom,
            config: json(config),
            createdBy: actor.userId,
          },
        });
        await this.audit(tx, actor, 'rule.create', 'attendance_rule', row.id);
        return row;
      },
    );
  }
  decideRule(actor: Actor, id: string, approved: boolean) {
    return this.access.run(
      actor,
      'attendance.approve',
      true,
      async (tx, scope) => {
        scoped(scope);
        const where = {
          tenantId_id: { tenantId: actor.tenantId, id: uuid(id) },
        };
        const row = await tx.attendanceRuleMaster.findUniqueOrThrow({ where });
        check(
          row.approvalStatus === 'PENDING',
          'Rule has already been decided',
        );
        if (row.createdBy === actor.userId)
          throw new ForbiddenException('Independent approver required');
        const result = await tx.attendanceRuleMaster.update({
          where,
          data: {
            approvalStatus: approved ? 'APPROVED' : 'REJECTED',
            approvedBy: actor.userId,
            approvedAt: new Date(),
          },
        });
        await this.audit(
          tx,
          actor,
          approved ? 'rule.approve' : 'rule.reject',
          'attendance_rule',
          row.id,
        );
        return result;
      },
    );
  }
  createPolicy(actor: Actor, body: PolicyBody) {
    return this.access.run(
      actor,
      'attendance.manage',
      true,
      async (tx, scope) => {
        scoped(scope);
        check(isRecord(body), 'Policy required');
        const tenantId = actor.tenantId,
          effectiveFrom = day(body.effectiveFrom),
          policyCode = body.code
            ? code(body.code)
            : 'ATT_' + randomUUID().replaceAll('-', '').toUpperCase();
        const source = body.ruleId
          ? await tx.attendanceRuleMaster.findFirst({
              where: {
                tenantId,
                id: uuid(body.ruleId),
                approvalStatus: 'APPROVED',
                effectiveFrom: { lte: effectiveFrom },
              },
            })
          : null;
        if (body.ruleId)
          check(
            source && validatePolicy(source.config).enabled !== false,
            'Select an approved effective attendance rule',
          );
        check(
          isRecord(body.config),
          'Attendance policy configuration required',
        );
        const rule = source ? validatePolicy(source.config) : null;
        if (rule) delete rule.enabled;
        const config = validatePolicy(
          rule ? { ...body.config, ...rule } : body.config,
        );
        const shiftGroup = body.shiftGroupId
          ? await tx.shiftGroup.findFirst({
              where: {
                tenantId,
                id: uuid(body.shiftGroupId),
                active: true,
                approvalStatus: 'APPROVED',
                effectiveFrom: { lte: effectiveFrom },
              },
            })
          : null;
        if (body.shiftGroupId)
          check(shiftGroup, 'Select an approved effective shift group');
        const name = label(body.name, 'Policy name');
        if (config.effectiveTo)
          check(
            day(config.effectiveTo) >= effectiveFrom,
            'End date precedes start date',
          );
        if (config.scope) {
          const ids = config.scope;
          for (const values of Object.values(ids)) values.forEach(uuid);
          const counts = [
            await tx.branch.count({
              where: { tenantId, status: 'ACTIVE', id: { in: ids.branchIds } },
            }),
            await tx.employmentType.count({
              where: { tenantId, active: true, id: { in: ids.categoryIds } },
            }),
            await tx.department.count({
              where: { tenantId, active: true, id: { in: ids.departmentIds } },
            }),
            await tx.designation.count({
              where: { tenantId, active: true, id: { in: ids.designationIds } },
            }),
            await tx.grade.count({
              where: { tenantId, active: true, id: { in: ids.gradeIds } },
            }),
          ];
          check(
            counts.every(
              (count, index) =>
                count ===
                [
                  ids.branchIds,
                  ids.categoryIds,
                  ids.departmentIds,
                  ids.designationIds,
                  ids.gradeIds,
                ][index].length,
            ),
            'Select active company master records',
          );
        }
        await this.resolveFormulas(
          tx,
          actor,
          body.formulas,
          config,
          effectiveFrom,
          true,
        );
        const previous = await tx.attendancePolicy.findFirst({
          where: { tenantId, code: policyCode },
          orderBy: { version: 'desc' },
        });
        const policyNumber = label(
          body.policyNumber ?? body.code,
          'Policy number',
        );
        if (body.code && !previous)
          check(false, 'New policy codes are generated automatically');
        check(
          !previous || previous.approvalStatus !== 'PENDING',
          'Decide the pending version first',
        );
        check(
          !previous || previous.effectiveFrom < effectiveFrom,
          'Effective date must follow previous policy version',
        );
        const row = await tx.attendancePolicy.create({
          data: {
            tenantId,
            code: policyCode,
            policyNumber,
            ruleId: source?.id,
            shiftGroupId: shiftGroup?.id,
            name,
            version: (previous?.version ?? 0) + 1,
            effectiveFrom,
            config: json(config),
            formulas: json(body.formulas),
            createdBy: actor.userId,
          },
        });
        if (body.approvalStages !== undefined) {
          check(
            Array.isArray(body.approvalStages) &&
              body.approvalStages.length >= 1 &&
              body.approvalStages.length <= 20,
            'Configure one to twenty approval levels',
          );
          const { options } = await directory(
            tx,
            scope,
            'tenant.attendance.approve',
          );
          const stages = body.approvalStages.map((stage) => {
            check(isRecord(stage), 'Invalid approval level');
            const primary = label(stage.primary, 'Primary approver', 256);
            const fallback =
              typeof stage.fallback === 'string' ? stage.fallback : '';
            check(
              options.some((option) => option.id === primary) &&
                (!fallback ||
                  options.some((option) => option.id === fallback)) &&
                primary !== fallback,
              'Choose distinct authorized approvers',
            );
            return { primary, fallback };
          });
          const latest = await tx.attendanceReviewWorkflow.findFirst({
            where: { tenantId },
            orderBy: { version: 'desc' },
          });
          await tx.attendanceReviewWorkflow.create({
            data: {
              tenantId,
              policyId: row.id,
              name: row.name,
              version: (latest?.version ?? 0) + 1,
              effectiveFrom,
              stages: json(stages),
              createdBy: actor.userId,
            },
          });
        }
        await this.audit(
          tx,
          actor,
          'policy.create',
          'attendance_policy',
          row.id,
        );
        return row;
      },
    );
  }
  decidePolicy(actor: Actor, id: string, approved: boolean) {
    return this.access.run(
      actor,
      'attendance.approve',
      true,
      async (tx, scope) => {
        scoped(scope);
        const policy = await tx.attendancePolicy.findFirstOrThrow({
          where: { tenantId: actor.tenantId, id: uuid(id) },
        });
        check(
          policy.approvalStatus === 'PENDING',
          'Policy has already been decided',
        );
        if (policy.createdBy === actor.userId)
          throw new ForbiddenException('Independent approver required');
        const row = await tx.attendancePolicy.update({
          where: { tenantId_id: { tenantId: actor.tenantId, id: policy.id } },
          data: {
            approvalStatus: approved ? 'APPROVED' : 'REJECTED',
            approvedBy: actor.userId,
            approvedAt: new Date(),
          },
        });
        await this.audit(
          tx,
          actor,
          approved ? 'policy.approve' : 'policy.reject',
          'attendance_policy',
          row.id,
        );
        return row;
      },
    );
  }
  assign(actor: Actor, body: AssignmentBody) {
    return this.access.run(
      actor,
      'attendance.manage',
      true,
      async (tx, scope) => {
        check(isRecord(body), 'Assignment required');
        const employee = await scope.person(tx, body.employeeId),
          tenantId = actor.tenantId,
          effectiveFrom = day(body.effectiveFrom);
        check(
          employment(employee, effectiveFrom),
          'Assignment date outside employment',
        );
        await assertAttendanceOpen(tx, tenantId, employee.id, effectiveFrom);
        const policy = await tx.attendancePolicy.findFirst({
          where: {
            tenantId,
            id: uuid(body.policyId),
            approvalStatus: 'APPROVED',
            effectiveFrom: { lte: effectiveFrom },
          },
        });
        if (!policy)
          throw new NotFoundException('Effective attendance policy not found');
        const latest = await tx.attendancePolicy.findFirst({
          where: {
            tenantId,
            code: policy.code,
            approvalStatus: 'APPROVED',
            effectiveFrom: { lte: effectiveFrom },
          },
          orderBy: { effectiveFrom: 'desc' },
        });
        check(latest?.id === policy.id, 'Select effective policy version');
        const group = policy.shiftGroupId
          ? await tx.shiftGroup.findFirst({
              where: { tenantId, id: policy.shiftGroupId },
              include: { mappings: true },
            })
          : null;
        const shiftId = body.shiftId ?? group?.defaultShiftId;
        check(shiftId, 'Select a shift');
        if (group)
          check(
            group.branchIds.includes(employee.branchId) &&
              group.mappings.some((mapping) => mapping.shiftId === shiftId),
            'Shift or branch outside policy shift group',
          );
        const shift = await tx.shift.findFirst({
          where: { tenantId, id: uuid(shiftId), active: true },
        });
        if (!shift) throw new NotFoundException('Active shift not found');
        const branch = await tx.branch.findFirstOrThrow({
          where: { tenantId, id: employee.branchId },
          select: { id: true, name: true },
        });
        const timeZone =
          (await tx.tenantProfile.findUnique({ where: { tenantId } }))
            ?.timeZone ?? 'UTC';
        const policyConfig = validatePolicy(policy.config);
        check(
          policyConfig.enabled !== false &&
            (!policyConfig.effectiveTo ||
              effectiveFrom <= day(policyConfig.effectiveTo)),
          'Policy is not enabled on this date',
        );
        if (policyConfig.scope) {
          const ids = policyConfig.scope;
          check(
            ids.branchIds.includes(employee.branchId) &&
              !!employee.employmentTypeId &&
              ids.categoryIds.includes(employee.employmentTypeId) &&
              (!ids.departmentIds.length ||
                (!!employee.departmentId &&
                  ids.departmentIds.includes(employee.departmentId))) &&
              (!ids.designationIds.length ||
                (!!employee.designationId &&
                  ids.designationIds.includes(employee.designationId))) &&
              (!ids.gradeIds.length ||
                (!!employee.gradeId &&
                  ids.gradeIds.includes(employee.gradeId))),
            'Employee is outside policy scope',
          );
        }
        const snapshot: ShiftSnapshot = {
          startTime: policyConfig.shiftStartTime ?? shift.startTime,
          endTime: policyConfig.shiftEndTime ?? shift.endTime,
          timeZone,
          branchId: branch.id,
          branchName: branch.name,
          shiftName: shift.name,
        };
        validateShift(policyConfig, snapshot);
        shiftWindow(effectiveFrom, snapshot);
        const previous = await tx.attendanceAssignment.findFirst({
          where: { tenantId, employeeId: employee.id },
          orderBy: { version: 'desc' },
        });
        check(
          !previous || previous.effectiveFrom < effectiveFrom,
          'Effective date must follow previous assignment',
        );
        const row = await tx.attendanceAssignment.create({
          data: {
            tenantId,
            employeeId: employee.id,
            policyId: policy.id,
            shiftId: shift.id,
            branchId: branch.id,
            version: (previous?.version ?? 0) + 1,
            effectiveFrom,
            shiftSnapshot: json(snapshot),
            createdBy: actor.userId,
          },
        });
        await this.audit(
          tx,
          actor,
          'assignment.create',
          'attendance_assignment',
          row.id,
        );
        return row;
      },
    );
  }
  private async assignment(
    tx: Tx,
    tenantId: string,
    employeeId: string,
    workDate: Date,
  ) {
    const assignment = await tx.attendanceAssignment.findFirst({
      where: { tenantId, employeeId, effectiveFrom: { lte: workDate } },
      orderBy: { effectiveFrom: 'desc' },
      include: { policy: true },
    });
    if (!assignment) return null;
    return policyAppliesOn(assignment.policy.config, workDate)
      ? assignment
      : null;
  }
  private checkDate(scope: Scope, employee: Employee, workDate: Date) {
    check(workDate <= scope.today, 'Attendance date cannot be in the future');
    check(employment(employee, workDate), 'Attendance date outside employment');
  }
  private async crossDateCorrection(
    tx: Tx,
    tenantId: string,
    employeeId: string,
    workDate: Date,
    punches: Punch[],
  ) {
    if (!punches.length) return;
    const records = await tx.attendanceCorrection.findMany({
      where: {
        tenantId,
        employeeId,
        status: 'APPROVED',
        workDate: {
          gte: new Date(+workDate - 2 * dayMs),
          lte: new Date(+workDate + 2 * dayMs),
          not: workDate,
        },
      },
      orderBy: [{ workDate: 'asc' }, { reviewedAt: 'desc' }],
    });
    const dates = new Set<string>(),
      instants = new Set(punches.map((p) => p.occurredAt));
    for (const record of records) {
      const key = iso(record.workDate);
      if (dates.has(key)) continue;
      dates.add(key);
      check(
        !(record.punches as unknown as Punch[]).some((p) =>
          instants.has(p.occurredAt),
        ),
        'Punch already belongs to an approved correction on another work date',
      );
    }
  }
  ingest(actor: Actor, body: IngestBody, source: 'MANUAL' | 'IMPORT') {
    return this.access.run(
      actor,
      'attendance.manage',
      true,
      async (tx, scope) => {
        check(
          isRecord(body) &&
            Array.isArray(body.rows) &&
            body.rows.length > 0 &&
            body.rows.length <= (source === 'IMPORT' ? 500 : 100),
          'Invalid punch batch size',
        );
        const reason = label(body.reason, 'Capture reason', 500),
          tenantId = actor.tenantId;
        const employees = new Map<string, Employee>(),
          assignments = new Map<string, Assignment>();
        const rows = new Map<string, Prisma.AttendancePunchCreateManyInput>();
        let duplicates = 0;
        const group = new Map<string, Punch[]>();
        for (const item of body.rows) {
          check(isRecord(item), 'Invalid punch row');
          const employeeId = uuid(item.employeeId),
            workDate = day(item.workDate),
            punch = parsePunch(item);
          let employee = employees.get(employeeId);
          if (!employee) {
            employee = await scope.person(tx, employeeId);
            employees.set(employeeId, employee);
          }
          this.checkDate(scope, employee, workDate);
          check(
            +new Date(punch.occurredAt) <= Date.now(),
            'Punch cannot be in the future',
          );
          const key = employeeId + ':' + iso(workDate);
          let assignment = assignments.get(key);
          if (!assignment) {
            assignment =
              (await this.assignment(tx, tenantId, employeeId, workDate)) ??
              undefined;
            check(assignment, 'No effective attendance assignment');
            assignments.set(key, assignment);
          }
          const policyConfig = validatePolicy(assignment.policy.config);
          const scheduledWindow = shiftWindow(
            workDate,
            assignment.shiftSnapshot as unknown as ShiftSnapshot,
          );
          checkWindow(
            punch,
            {
              start:
                scheduledWindow.start -
                (policyConfig.flexibleStartWindow?.beforeMinutes ?? 0) * 60000,
              end:
                scheduledWindow.end +
                (policyConfig.flexibleStartWindow?.afterMinutes ?? 0) * 60000,
            },
            policyConfig,
          );
          const instantKey = employeeId + ':' + punch.occurredAt,
            prior = rows.get(instantKey);
          if (prior) {
            check(
              prior.direction === punch.direction &&
                +new Date(prior.workDate) === +workDate,
              'Conflicting duplicate punch',
            );
            duplicates++;
            continue;
          }
          const row = {
            id: randomUUID(),
            tenantId,
            employeeId,
            assignmentId: assignment.id,
            workDate,
            occurredAt: new Date(punch.occurredAt),
            direction: punch.direction,
            source,
            reason,
            createdBy: actor.userId,
          };
          rows.set(instantKey, row);
          group.set(key, [...(group.get(key) ?? []), punch]);
        }
        for (const [key, punches] of group) {
          const [employeeId, workDate] = key.split(':');
          await this.crossDateCorrection(
            tx,
            tenantId,
            employeeId,
            day(workDate),
            punches,
          );
        }
        const existing = await tx.attendancePunch.findMany({
          where: {
            tenantId,
            OR: [...employees.keys()].map((employeeId) => ({
              employeeId,
              occurredAt: {
                in: [...rows.values()]
                  .filter((r) => r.employeeId === employeeId)
                  .map((r) => new Date(r.occurredAt)),
              },
            })),
          },
        });
        for (const prior of existing) {
          const key = prior.employeeId + ':' + prior.occurredAt.toISOString(),
            row = rows.get(key)!;
          check(
            row.direction === prior.direction &&
              +new Date(row.workDate) === +prior.workDate,
            'Conflicting duplicate punch or work date',
          );
          rows.delete(key);
          duplicates++;
        }
        const added = [...rows.values()];
        if (added.length) {
          const guarded = new Set<string>();
          for (const row of added) {
            const key = row.employeeId + ':' + iso(new Date(row.workDate));
            if (!guarded.has(key)) {
              await assertAttendanceOpen(
                tx,
                tenantId,
                row.employeeId,
                new Date(row.workDate),
                new Date(row.workDate),
              );
              guarded.add(key);
            }
          }
          await tx.attendancePunch.createMany({ data: added });
          await tx.tenantAuditEvent.createMany({
            data: added.map((row) =>
              this.auditData(
                actor,
                'punch.capture',
                'attendance_punch',
                row.id!,
              ),
            ),
          });
        }
        await this.audit(
          tx,
          actor,
          source === 'IMPORT' ? 'import' : 'manual',
          'attendance_capture',
          randomUUID(),
          json({ inserted: added.length, duplicates }),
        );
        return { inserted: added.length, duplicates };
      },
    );
  }
  punches(actor: Actor, employeeId: string, workDate: string) {
    return this.access.run(
      actor,
      'attendance.read',
      false,
      async (tx, scope) => {
        await scope.person(tx, employeeId);
        return tx.attendancePunch.findMany({
          where: {
            tenantId: actor.tenantId,
            employeeId,
            workDate: day(workDate),
          },
          orderBy: { occurredAt: 'asc' },
        });
      },
    );
  }
  private async calendarFor(
    tx: Tx,
    scope: Scope,
    shift: ShiftSnapshot,
    cache: Map<string, Calendar>,
  ) {
    let result = cache.get(shift.branchId);
    if (!result) {
      [result] = await calendar(tx, scope, [
        { id: shift.branchId, name: shift.branchName },
      ]);
      cache.set(shift.branchId, result);
    }
    return result;
  }
  private async evidence(
    tx: Tx,
    scope: Scope,
    employeeId: string,
    workDate: Date,
    shift: ShiftSnapshot,
    cache: Map<string, Calendar>,
    config: PolicyConfig,
  ) {
    const c = await this.calendarFor(tx, scope, shift, cache);
    const holidays = c.holidays.filter((h) => +h.date === +workDate);
    const weeklyOff = weeklyOffFor(config.weeklyOffPattern, workDate, c.days);
    const slots = await tx.leaveSlot.findMany({
      where: {
        tenantId: scope.tenantId,
        employeeId,
        day: workDate,
        application: { status: 'Approved' },
      },
      include: {
        application: { select: { id: true, snapshot: true, part: true } },
      },
      orderBy: { part: 'asc' },
    });
    const applicable = slots.filter(
      (slot) =>
        !(holidays.length || weeklyOff) ||
        ((slot.application.snapshot as { sandwich?: boolean }).sandwich ===
          true &&
          slot.application.part === 'Full'),
    );
    const paid = applicable.filter(
      (slot) => (slot.application.snapshot as { paid?: boolean }).paid === true,
    ).length;
    const evidence: CalendarEvidence = {
      holiday: holidays.length > 0,
      weeklyOff,
      paidLeave: new Decimal(paid).div(2).toFixed(2),
      unpaidLeave: new Decimal(applicable.length - paid).div(2).toFixed(2),
      leaveParts: applicable.map((slot) => slot.part as 'AM' | 'PM'),
    };
    return {
      ...evidence,
      holidays,
      leaveSlots: applicable.map((slot) => ({
        id: slot.id,
        applicationId: slot.application.id,
        part: slot.part,
        paid: (slot.application.snapshot as { paid?: boolean }).paid === true,
      })),
    };
  }
  private async formulas(
    tx: Tx,
    actor: Actor,
    assignment: Assignment,
    workDate: Date,
    cache: Map<string, Formulas>,
  ) {
    let result = cache.get(assignment.policyId);
    if (!result) {
      result = await this.resolveFormulas(
        tx,
        actor,
        assignment.policy.formulas,
        validatePolicy(assignment.policy.config),
        workDate,
      );
      cache.set(assignment.policyId, result);
    }
    return result;
  }
  private async overlappingDates(
    tx: Tx,
    tenantId: string,
    employeeId: string,
    workDate: Date,
    punches: Punch[],
  ) {
    if (!punches.length) return [];
    const range = {
      gte: new Date(+workDate - 2 * dayMs),
      lte: new Date(+workDate + 2 * dayMs),
      not: workDate,
    };
    const raw = await tx.attendancePunch.findMany({
      where: { tenantId, employeeId, workDate: range },
      orderBy: { occurredAt: 'asc' },
    });
    const corrections = await tx.attendanceCorrection.findMany({
      where: { tenantId, employeeId, workDate: range, status: 'APPROVED' },
      orderBy: [{ reviewedAt: 'desc' }, { createdAt: 'desc' }],
    });
    const byDay = new Map<string, Punch[]>(),
      overrides = new Set<string>();
    for (const p of raw) {
      const key = iso(p.workDate);
      byDay.set(key, [
        ...(byDay.get(key) ?? []),
        {
          occurredAt: p.occurredAt.toISOString(),
          direction: p.direction as Punch['direction'],
        },
      ]);
    }
    for (const c of corrections) {
      const key = iso(c.workDate);
      if (!overrides.has(key)) {
        overrides.add(key);
        byDay.set(key, c.punches as unknown as Punch[]);
      }
    }
    return [...byDay]
      .filter(([, other]) => overlapsWorkDate(punches, other))
      .map(([key]) => key)
      .sort();
  }
  private async prepareDay(
    tx: Tx,
    scope: Scope,
    employee: Employee,
    workDate: Date,
    assignment: Assignment,
    formulaCache: Map<string, Formulas>,
    calendarCache: Map<string, Calendar>,
  ) {
    const actor = scope.actor,
      tenantId = actor.tenantId,
      employeeId = employee.id;
    const config = validatePolicy(assignment.policy.config),
      shift = assignment.shiftSnapshot as unknown as ShiftSnapshot;
    const raw = await tx.attendancePunch.findMany({
      where: { tenantId, employeeId, workDate },
      orderBy: { occurredAt: 'asc' },
    });
    const correction = await tx.attendanceCorrection.findFirst({
      where: { tenantId, employeeId, workDate, status: 'APPROVED' },
      orderBy: [{ reviewedAt: 'desc' }, { createdAt: 'desc' }],
    });
    const punches = correction
      ? (correction.punches as unknown as Punch[])
      : raw.map((p) => ({
          occurredAt: p.occurredAt.toISOString(),
          direction: p.direction as Punch['direction'],
        }));
    const evidence = await this.evidence(
      tx,
      scope,
      employeeId,
      workDate,
      shift,
      calendarCache,
      config,
    );
    const formulas = await this.formulas(
      tx,
      actor,
      assignment,
      workDate,
      formulaCache,
    );
    const conflictingDates = await this.overlappingDates(
      tx,
      tenantId,
      employeeId,
      workDate,
      punches,
    );
    const calculated = calculateDay(
      config,
      shift,
      workDate,
      punches,
      evidence,
      correction?.explicitAbsent ?? false,
      formulas,
      conflictingDates,
    );
    for (const rule of config.exceptions ?? []) {
      const rangeStart = exceptionPeriodStart(rule, workDate);
      const prior =
        rangeStart < workDate
          ? await tx.attendanceDaily.findMany({
              where: {
                tenantId,
                employeeId,
                workDate: { gte: rangeStart, lt: workDate },
                assignment: { policyId: assignment.policyId },
              },
              orderBy: [{ workDate: 'asc' }, { revision: 'desc' }],
              select: { workDate: true, result: true },
            })
          : [];
      const latest = new Map<string, DailyResult>();
      for (const row of prior)
        if (!latest.has(iso(row.workDate)))
          latest.set(iso(row.workDate), row.result as unknown as DailyResult);
      const marks = [...latest.values()].filter((result) =>
        exceptionMarked(rule, result),
      ).length;
      applyException(rule, calculated.result, marks, !!correction);
    }
    return {
      assignmentId: assignment.id,
      correctionId: correction?.id ?? null,
      status: calculated.result.status,
      result: json(calculated.result),
      trace: json({
        policyId: assignment.policyId,
        policyVersion: assignment.policy.version,
        config,
        shift,
        window: {
          start: new Date(calculated.window.start).toISOString(),
          end: new Date(calculated.window.end).toISOString(),
        },
        rawPunchIds: raw.map((p) => p.id),
        effectivePunches: punches,
        conflictingDates,
        calendar: evidence,
        formulas: calculated.trace,
      }),
    };
  }
  private async calculateOne(
    tx: Tx,
    scope: Scope,
    employee: Employee,
    workDate: Date,
    assignment: Assignment,
    formulaCache: Map<string, Formulas>,
    calendarCache: Map<string, Calendar>,
  ) {
    const actor = scope.actor,
      tenantId = actor.tenantId,
      employeeId = employee.id;
    await assertAttendanceOpen(tx, tenantId, employeeId, workDate, workDate);
    const prepared = await this.prepareDay(
      tx,
      scope,
      employee,
      workDate,
      assignment,
      formulaCache,
      calendarCache,
    );
    const previous = await tx.attendanceDaily.findFirst({
      where: { tenantId, employeeId, workDate },
      orderBy: { revision: 'desc' },
    });
    const row = await tx.attendanceDaily.create({
      data: {
        tenantId,
        employeeId,
        workDate,
        revision: (previous?.revision ?? 0) + 1,
        ...prepared,
        createdBy: actor.userId,
      },
    });
    await this.audit(
      tx,
      actor,
      'daily.calculate',
      'attendance_daily',
      row.id,
      json({
        employeeId,
        workDate: iso(workDate),
        revision: row.revision,
        status: row.status,
      }),
    );
    return row;
  }
  async currentDay(
    tx: Tx,
    scope: Scope,
    employee: Employee,
    workDate: Date,
    cache: Map<string, Formulas>,
    calendars: Map<string, Calendar>,
  ) {
    const assignment = await this.assignment(
      tx,
      scope.tenantId,
      employee.id,
      workDate,
    );
    if (!assignment) return null;
    return this.prepareDay(
      tx,
      scope,
      employee,
      workDate,
      assignment,
      cache,
      calendars,
    );
  }
  reviewCache() {
    return {
      formulas: new Map<string, Formulas>(),
      calendars: new Map<string, Calendar>(),
    };
  }
  calculate(actor: Actor, body: CalculateBody) {
    return this.access.run(
      actor,
      'attendance.manage',
      true,
      async (tx, scope) => {
        check(isRecord(body), 'Calculation request required');
        const days = dates(body.from, body.to);
        check(
          days[days.length - 1] <= scope.today,
          'Attendance calculation cannot include future dates',
        );
        if (body.employeeIds !== undefined)
          check(
            Array.isArray(body.employeeIds) &&
              body.employeeIds.length > 0 &&
              body.employeeIds.length <= 100,
            'Invalid employee selection',
          );
        const ids = body.employeeIds?.map(uuid);
        const employees = await tx.employee.findMany({
          where: { ...scope.people, ...(ids ? { id: { in: ids } } : {}) },
        });
        if (ids)
          check(
            employees.length === new Set(ids).size,
            'Employee outside attendance scope',
          );
        check(
          employees.length * days.length <= 100,
          'Calculate at most 100 employee dates per request',
        );
        const formulaCache = new Map<string, Formulas>(),
          calendarCache = new Map<string, Calendar>(),
          results = [],
          skipped = [];
        for (const employee of employees)
          for (const workDate of days) {
            if (!employment(employee, workDate)) continue;
            const assignment = await this.assignment(
              tx,
              actor.tenantId,
              employee.id,
              workDate,
            );
            if (!assignment) {
              skipped.push({
                employeeId: employee.id,
                workDate: iso(workDate),
                reason: 'No effective attendance assignment',
              });
              continue;
            }
            results.push(
              await this.calculateOne(
                tx,
                scope,
                employee,
                workDate,
                assignment,
                formulaCache,
                calendarCache,
              ),
            );
          }
        return { results, skipped };
      },
    );
  }
  register(actor: Actor, from: string, to: string, employeeId?: string) {
    return this.access.run(
      actor,
      'attendance.read',
      false,
      async (tx, scope) => {
        const days = dates(from, to);
        if (employeeId) await scope.person(tx, employeeId);
        const employees = await tx.employee.findMany({
          where: { ...scope.people, ...(employeeId ? { id: employeeId } : {}) },
          orderBy: { code: 'asc' },
        });
        check(
          employees.length * days.length <= 3000,
          'Narrow the attendance register date range',
        );
        const records = await tx.attendanceDaily.findMany({
          where: {
            tenantId: actor.tenantId,
            employeeId: { in: employees.map((e) => e.id) },
            workDate: { gte: days[0], lte: days[days.length - 1] },
          },
          orderBy: { revision: 'desc' },
          select: {
            id: true,
            employeeId: true,
            workDate: true,
            revision: true,
            status: true,
            result: true,
            createdAt: true,
            createdBy: true,
            verifications: { orderBy: { sequence: 'desc' }, take: 1 },
          },
        });
        const latest = new Map<string, (typeof records)[number]>();
        for (const r of records) {
          const key = r.employeeId + ':' + iso(r.workDate);
          if (!latest.has(key)) latest.set(key, r);
        }
        const assignments = await tx.attendanceAssignment.findMany({
          where: {
            tenantId: actor.tenantId,
            employeeId: { in: employees.map((e) => e.id) },
            effectiveFrom: { lte: days[days.length - 1] },
          },
          select: {
            employeeId: true,
            effectiveFrom: true,
            policy: { select: { config: true } },
          },
          orderBy: { effectiveFrom: 'desc' },
        });
        const frozen = await tx.attendanceMonthReview.findMany({
          where: {
            tenantId: actor.tenantId,
            employeeId: { in: employees.map((e) => e.id) },
            status: { in: ['APPROVED', 'LOCKED'] },
            monthStart: { lte: days[days.length - 1] },
            monthEnd: { gte: days[0] },
          },
          select: {
            employeeId: true,
            monthStart: true,
            monthEnd: true,
            status: true,
            id: true,
          },
        });
        return employees.flatMap((e) =>
          days
            .filter((d) => employment(e, d))
            .map((d) => ({
              employeeId: e.id,
              employeeCode: e.code,
              employeeName: [e.firstName, e.lastName].filter(Boolean).join(' '),
              workDate: iso(d),
              assigned: (() => {
                const assignment = assignments.find(
                  (a) => a.employeeId === e.id && a.effectiveFrom <= d,
                );
                return (
                  !!assignment && policyAppliesOn(assignment.policy.config, d)
                );
              })(),
              record: latest.get(e.id + ':' + iso(d)) ?? null,
              periodStatus:
                frozen.find(
                  (r) =>
                    r.employeeId === e.id &&
                    r.monthStart <= d &&
                    r.monthEnd >= d,
                )?.status ?? null,
              self: !!e.membershipId && e.membershipId === actor.membershipId,
            })),
        );
      },
    );
  }
  detail(actor: Actor, id: string) {
    return this.access.run(
      actor,
      'attendance.read',
      false,
      async (tx, scope) => {
        const row = await tx.attendanceDaily.findFirst({
          where: {
            tenantId: actor.tenantId,
            id: uuid(id),
            employee: scope.people,
          },
        });
        if (!row) throw new NotFoundException('Daily attendance not found');
        const history = await tx.attendanceDaily.findMany({
          where: {
            tenantId: actor.tenantId,
            employeeId: row.employeeId,
            workDate: row.workDate,
          },
          select: {
            id: true,
            revision: true,
            status: true,
            createdAt: true,
            createdBy: true,
          },
          orderBy: { revision: 'desc' },
        });
        const verificationHistory = await tx.attendanceVerification.findMany({
          where: { tenantId: actor.tenantId, dailyId: row.id },
          orderBy: { sequence: 'desc' },
        });
        const frozen = await tx.attendanceMonthReview.findFirst({
          where: {
            tenantId: actor.tenantId,
            employeeId: row.employeeId,
            status: { in: ['APPROVED', 'LOCKED'] },
            monthStart: { lte: row.workDate },
            monthEnd: { gte: row.workDate },
          },
          select: { id: true, status: true },
        });
        return {
          record: row,
          history,
          verificationHistory,
          periodStatus: frozen?.status ?? null,
        };
      },
    );
  }
  private async correctionPreview(
    tx: Tx,
    scope: Scope,
    employee: Employee,
    workDate: Date,
    punches: Punch[],
    explicitAbsent: boolean,
  ) {
    this.checkDate(scope, employee, workDate);
    const assignment = await this.assignment(
      tx,
      scope.tenantId,
      employee.id,
      workDate,
    );
    check(assignment, 'No effective attendance assignment');
    const shift = assignment.shiftSnapshot as unknown as ShiftSnapshot,
      config = validatePolicy(assignment.policy.config);
    const window = shiftWindow(workDate, shift);
    for (const punch of punches) {
      check(
        +new Date(punch.occurredAt) <= Date.now(),
        'Punch cannot be in the future',
      );
      checkWindow(punch, window, config);
    }
    const duplicate = await tx.attendancePunch.findFirst({
      where: {
        tenantId: scope.tenantId,
        employeeId: employee.id,
        workDate: { not: workDate },
        occurredAt: { in: punches.map((p) => new Date(p.occurredAt)) },
      },
    });
    check(!duplicate, 'Punch belongs to another work date');
    await this.crossDateCorrection(
      tx,
      scope.tenantId,
      employee.id,
      workDate,
      punches,
    );
    const evidence = await this.evidence(
      tx,
      scope,
      employee.id,
      workDate,
      shift,
      new Map(),
      config,
    );
    const formulas = await this.formulas(
      tx,
      scope.actor,
      assignment,
      workDate,
      new Map(),
    );
    const conflictingDates = await this.overlappingDates(
      tx,
      scope.tenantId,
      employee.id,
      workDate,
      punches,
    );
    const preview = calculateDay(
      config,
      shift,
      workDate,
      punches,
      evidence,
      explicitAbsent,
      formulas,
      conflictingDates,
    );
    check(
      preview.result.status !== 'PENDING',
      'Correction must resolve pending punches: ' +
        preview.result.pendingReason,
    );
    check(
      !explicitAbsent || preview.result.explicitAbsent,
      'Explicit absence requires a scheduled outstanding obligation',
    );
    return assignment;
  }
  regularize(actor: Actor, body: CorrectionBody) {
    return this.access.run(
      actor,
      'attendance.regularize',
      true,
      async (tx, scope) => {
        check(
          isRecord(body) &&
            typeof body.explicitAbsent === 'boolean' &&
            Array.isArray(body.punches) &&
            body.punches.length <= 100,
          'Invalid attendance correction',
        );
        check(
          body.explicitAbsent
            ? body.punches.length === 0
            : body.punches.length > 0,
          'Supply replacement punches or explicitly record absence',
        );
        const employee = await scope.person(tx, body.employeeId),
          workDate = day(body.workDate),
          punches = body.punches.map(parsePunch);
        await assertAttendanceOpen(
          tx,
          actor.tenantId,
          employee.id,
          workDate,
          workDate,
        );
        await this.correctionPreview(
          tx,
          scope,
          employee,
          workDate,
          punches,
          body.explicitAbsent,
        );
        const pending = await tx.attendanceCorrection.findFirst({
          where: {
            tenantId: actor.tenantId,
            employeeId: employee.id,
            workDate,
            status: 'PENDING',
          },
        });
        check(!pending, 'Resolve the pending regularization first');
        const row = await tx.attendanceCorrection.create({
          data: {
            tenantId: actor.tenantId,
            employeeId: employee.id,
            workDate,
            punches: json(punches),
            explicitAbsent: body.explicitAbsent,
            reason: label(body.reason, 'Regularization reason', 500),
            createdBy: actor.userId,
          },
        });
        await this.audit(
          tx,
          actor,
          'correction.create',
          'attendance_correction',
          row.id,
        );
        return row;
      },
    );
  }
  decide(actor: Actor, id: string, approve: boolean, reason: unknown) {
    return this.access.run(
      actor,
      'attendance.approve',
      true,
      async (tx, scope) => {
        const row = await tx.attendanceCorrection.findFirst({
          where: {
            tenantId: actor.tenantId,
            id: uuid(id),
            employee: scope.people,
          },
        });
        if (!row) throw new NotFoundException('Regularization not found');
        check(row.status === 'PENDING', 'Correction already decided');
        if (row.createdBy === actor.userId)
          throw new ForbiddenException(
            'Independent attendance reviewer required',
          );
        const employee = await scope.person(tx, row.employeeId);
        if (await scope.ownsEmployee(tx, employee))
          throw new ForbiddenException(
            'Cannot decide your own attendance correction',
          );
        await assertAttendanceOpen(
          tx,
          actor.tenantId,
          employee.id,
          row.workDate,
          row.workDate,
        );
        const assignment = approve
          ? await this.correctionPreview(
              tx,
              scope,
              employee,
              row.workDate,
              row.punches as unknown as Punch[],
              row.explicitAbsent,
            )
          : null;
        const updated = await tx.attendanceCorrection.update({
          where: { id: row.id },
          data: {
            status: approve ? 'APPROVED' : 'REJECTED',
            reviewedBy: actor.userId,
            reviewedAt: new Date(),
            reviewReason: approve
              ? null
              : label(reason, 'Rejection reason', 500),
          },
        });
        await this.audit(
          tx,
          actor,
          approve ? 'correction.approve' : 'correction.reject',
          'attendance_correction',
          row.id,
        );
        const daily = assignment
          ? await this.calculateOne(
              tx,
              scope,
              employee,
              row.workDate,
              assignment,
              new Map(),
              new Map(),
            )
          : null;
        return { correction: updated, daily };
      },
    );
  }
  private monthPeriod(scope: Scope, month: string) {
    check(
      typeof month === 'string' && /^\d{4}-\d{2}$/.test(month),
      'Select month YYYY-MM',
    );
    const start = day(month + '-01'),
      end = new Date(
        Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0),
      );
    check(start <= scope.today, 'Monthly summary cannot be in the future');
    return {
      start,
      end,
      days: dates(iso(start), iso(end)).filter((d) => d <= scope.today),
    };
  }
  private async employeeSummary(
    tx: Tx,
    scope: Scope,
    employee: Employee,
    month: string,
    period: ReturnType<AttendanceService['monthPeriod']>,
    formulaCache: Map<string, Formulas>,
    calendarCache: Map<string, Calendar>,
    verified = false,
  ) {
    const actor = scope.actor,
      employeeId = employee.id,
      days = period.days.filter((d) => employment(employee, d));
    if (!days.length) return null;
    const assignments = await tx.attendanceAssignment.findMany({
      where: {
        tenantId: actor.tenantId,
        employeeId,
        effectiveFrom: { lte: days[days.length - 1] },
      },
      orderBy: { effectiveFrom: 'desc' },
      include: { policy: true },
    });
    const last = assignments[0];
    if (!last) return null;
    const records = await tx.attendanceDaily.findMany({
      where: {
        tenantId: actor.tenantId,
        employeeId,
        workDate: { gte: period.start, lte: days[days.length - 1] },
      },
      orderBy: { revision: 'desc' },
    });
    const latest = new Map<string, (typeof records)[number]>();
    for (const row of records) {
      const key = iso(row.workDate);
      if (!latest.has(key)) latest.set(key, row);
    }
    const summaryDays: SummaryDay[] = [];
    for (const d of days) {
      const row = latest.get(iso(d)),
        assignment = assignments.find((a) => a.effectiveFrom <= d);
      if (row) {
        const result = row.result as unknown as DailyResult;
        summaryDays.push({
          date: iso(d),
          scheduledWorking: result.scheduledWorking,
          result,
          revisionId: row.id,
          verified,
        });
      } else if (assignment && policyAppliesOn(assignment.policy.config, d)) {
        const c = await this.calendarFor(
          tx,
          scope,
          assignment.shiftSnapshot as unknown as ShiftSnapshot,
          calendarCache,
        );
        summaryDays.push({
          date: iso(d),
          scheduledWorking:
            !weeklyOffFor(
              validatePolicy(assignment.policy.config).weeklyOffPattern,
              d,
              c.days,
            ) && !c.holidays.some((h) => +h.date === +d),
          result: null,
        });
      } else
        summaryDays.push({
          date: iso(d),
          scheduledWorking: false,
          result: null,
        });
    }
    const formulas = await this.formulas(
      tx,
      actor,
      last,
      days[days.length - 1],
      formulaCache,
    );
    return {
      employeeId,
      month,
      policyId: last.policyId,
      assignmentId: last.id,
      asOf: iso(days[days.length - 1]),
      ...summarizeMonth(
        summaryDays,
        period.end.getUTCDate(),
        validatePolicy(last.policy.config),
        formulas,
      ),
    };
  }
  async reviewSummary(
    tx: Tx,
    scope: Scope,
    employee: Employee,
    month: string,
    cache: ReturnType<AttendanceService['reviewCache']>,
    verified = false,
  ) {
    return this.employeeSummary(
      tx,
      scope,
      employee,
      month,
      this.monthPeriod(scope, month),
      cache.formulas,
      cache.calendars,
      verified,
    );
  }
  private async frozenSummary(
    tx: Tx,
    scope: Scope,
    employeeId: string,
    monthStart: Date,
  ) {
    const review = await tx.attendanceMonthReview.findFirst({
      where: {
        tenantId: scope.actor.tenantId,
        employeeId,
        monthStart,
        status: { in: ['APPROVED', 'LOCKED'] },
      },
      include: { snapshot: true },
    });
    if (!review?.snapshot) return null;
    const data = review.snapshot.data as unknown as {
      summary: NonNullable<
        Awaited<ReturnType<AttendanceService['employeeSummary']>>
      >;
    };
    return {
      ...data.summary,
      reviewStatus: review.status,
      snapshotId: review.snapshot.id,
    };
  }
  summary(actor: Actor, employeeId: string, month: string) {
    return this.access.run(
      actor,
      'attendance.read',
      false,
      async (tx, scope) => {
        const period = this.monthPeriod(scope, month),
          employee = await scope.person(tx, employeeId);
        const result =
          (await this.frozenSummary(tx, scope, employeeId, period.start)) ??
          (await this.employeeSummary(
            tx,
            scope,
            employee,
            month,
            period,
            new Map(),
            new Map(),
          ));
        check(
          result,
          'No effective attendance assignment or eligible employment dates',
        );
        return result;
      },
    );
  }
  summaries(actor: Actor, month: string, page: number, limit: number) {
    return this.access.run(
      actor,
      'attendance.read',
      false,
      async (tx, scope) => {
        check(
          Number.isInteger(page) &&
            page >= 1 &&
            page <= 100000 &&
            Number.isInteger(limit) &&
            limit >= 1 &&
            limit <= 25,
          'Invalid summary page',
        );
        const period = this.monthPeriod(scope, month);
        const where = {
          ...scope.people,
          joiningDate: { lte: period.days[period.days.length - 1] },
          OR: [
            { lastWorkingDate: null },
            { lastWorkingDate: { gte: period.start } },
          ],
        };
        const total = await tx.employee.count({ where });
        const employees = await tx.employee.findMany({
          where,
          orderBy: [{ code: 'asc' }, { id: 'asc' }],
          skip: (page - 1) * limit,
          take: limit,
        });
        const formulas = new Map<string, Formulas>(),
          calendars = new Map<string, Calendar>(),
          rows = [];
        for (const e of employees) {
          const summary =
            (await this.frozenSummary(tx, scope, e.id, period.start)) ??
            (await this.employeeSummary(
              tx,
              scope,
              e,
              month,
              period,
              formulas,
              calendars,
            ));
          rows.push({
            employeeId: e.id,
            employeeCode: e.code,
            employeeName: [e.firstName, e.lastName].filter(Boolean).join(' '),
            summary,
          });
        }
        return { month, page, limit, total, rows };
      },
    );
  }
}
