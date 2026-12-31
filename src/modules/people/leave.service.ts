import { assertAttendanceOpen } from '../attendance/attendance-lock.js';
import { weeklyOffFor, validatePolicy } from '../attendance/attendance-math.js';
import {
  requests,
  workflows,
  directory,
  eventOrder,
  progress,
  startFlow,
  advance,
  monitor,
  resolveApprovalStage,
  type ApprovalStage,
} from './workflow.js';
import { Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { Prisma, FormulaVersion } from '@prisma/client';
import { evaluate, type Rule as EngineRule } from '../formulas/engine.js';
import {
  Access,
  check,
  date,
  eligible,
  requireAccess,
  uuid,
  type Actor,
  type Tx,
  type Scope,
} from './access.js';
import { Storage, type Upload } from './storage.js';
import { calendar } from './portal.service.js';
import {
  credits,
  D,
  earnedEntitlement,
  serviceMonths,
  cycleStart,
  decimal,
  duration,
  flag,
  integer,
  iso,
  label,
  monthAt,
  parseRule,
  totals,
  transition,
  type Input,
  type Rule,
} from './leave.math.js';

export const employeeFields = {
  id: true,
  firstName: true,
  lastName: true,
  code: true,
  branchId: true,
  departmentId: true,
  employmentTypeId: true,
  designationId: true,
  gradeId: true,
  department: { select: { name: true } },
  managerId: true,
  membershipId: true,
  joiningDate: true,
  branch: { select: { id: true, name: true } },
} as const;
type Person = Prisma.EmployeeGetPayload<{ select: typeof employeeFields }>;
async function settings(tx: Tx, s: Scope) {
  const config = await tx.leaveConfig.findUnique({
    where: { tenantId: s.tenantId },
  });
  const month = config?.month ?? 1;
  return {
    month,
    policyId: config?.policyId ?? null,
    cycle: cycleStart(s.today, month),
  };
}
const identity = (tenantId: string, id: string) => ({
  tenantId_id: { tenantId, id: uuid(id) },
});
function ruleApplies(rule: Rule, employee: Person, start: Date, end = start) {
  const scope = rule.scope;
  if (!scope) return true;
  return (
    iso(start) >= scope.effectiveFrom &&
    (!scope.effectiveTo || iso(end) <= scope.effectiveTo) &&
    scope.branchIds.includes(employee.branchId) &&
    !!employee.employmentTypeId &&
    scope.categoryIds.includes(employee.employmentTypeId) &&
    (!scope.departmentIds.length ||
      (!!employee.departmentId &&
        scope.departmentIds.includes(employee.departmentId))) &&
    (!scope.designationIds.length ||
      (!!employee.designationId &&
        scope.designationIds.includes(employee.designationId))) &&
    (!scope.gradeIds.length ||
      (!!employee.gradeId && scope.gradeIds.includes(employee.gradeId)))
  );
}
function leaveFormula(version: FormulaVersion | undefined | null, date: Date) {
  check(
    version?.code === 'LEV-001' &&
      version.status === 'ACTIVE' &&
      !!version.approvedBy &&
      version.effectiveFrom <= date,
    'Choose an approved effective leave formula.',
  );
  const graph = version.dependencySnapshot as unknown as Record<
    string,
    EngineRule
  >;
  const rule = graph['LEV-001'];
  check(
    Object.keys(graph).length === 1 &&
      rule?.kind === 'formula' &&
      Object.keys(rule.dependencies).length === 0 &&
      Object.keys(rule.parameters).length === 0 &&
      Object.keys(rule.variables).length === 3 &&
      ['ELIGIBLE_UNITS', 'THRESHOLD', 'CREDIT_QUANTITY'].every(
        (key) => rule.variables[key] === 'decimal',
      ),
    'Invalid leave formula interface.',
  );
  return rule;
}
function encashmentFormula(
  version: FormulaVersion | undefined | null,
  date: Date,
) {
  check(
    version?.code === 'LEV-ENCASH-001' &&
      version.status === 'ACTIVE' &&
      !!version.approvedBy &&
      version.effectiveFrom <= date,
    'Choose an approved effective leave encashment formula.',
  );
  const graph = version.dependencySnapshot as unknown as Record<
    string,
    EngineRule
  >;
  const rule = graph['LEV-ENCASH-001'];
  check(
    Object.keys(graph).length === 1 &&
      rule?.kind === 'formula' &&
      Object.keys(rule.dependencies).length === 0 &&
      Object.keys(rule.parameters).length === 0 &&
      Object.keys(rule.variables).length === 2 &&
      rule.variables.LEAVE_DAYS === 'decimal' &&
      rule.variables.DAILY_RATE === 'decimal',
    'Invalid leave encashment formula interface.',
  );
  return rule;
}
export async function account(
  tx: Tx,
  s: Scope,
  people: Person[],
  sync: boolean | 'preview',
) {
  const { tenantId, today } = s,
    config = await settings(tx, s),
    { cycle } = config;
  const scope = {
    tenantId,
    cycle,
    employeeId: { in: people.map((e) => e.id) },
  };
  const assignments = await tx.leaveAssignment.findMany({ where: scope });
  const policies = await tx.leavePolicy.findMany({
    where: { tenantId },
    include: { leaveRules: { include: { type: true } } },
    orderBy: { created: 'desc' },
  });
  const entries = sync ? await tx.leaveEntry.findMany({ where: scope }) : [];
  const previousCycle = monthAt(cycle, -12);
  const carries =
    sync &&
    policies.some((p) =>
      p.leaveRules.some((r) => (r.config as Rule).carryForward),
    );
  const previousAssignments = carries
    ? await tx.leaveAssignment.findMany({
        where: { ...scope, cycle: previousCycle },
      })
    : [];
  const previousEntries = carries
    ? await tx.leaveEntry.findMany({
        where: { ...scope, cycle: previousCycle },
      })
    : [];
  const pins: Prisma.LeaveAssignmentCreateManyInput[] = [],
    posts: Prisma.LeaveEntryCreateManyInput[] = [];
  const pendingAccruals: Prisma.LeaveAccrualRequestCreateManyInput[] = [];
  const earnedRules = policies.some((p) =>
    p.leaveRules.some((r) => (r.config as Rule).accrual),
  );
  const formulaIds = [
    ...new Set(
      policies.flatMap((p) =>
        p.leaveRules
          .map((r) => (r.config as Rule).accrual?.formulaVersionId)
          .filter((id): id is string => !!id),
      ),
    ),
  ];
  const formulaVersions =
    sync && formulaIds.length
      ? await tx.formulaVersion.findMany({
          where: { tenantId, id: { in: formulaIds } },
        })
      : [];
  const overtimePeriods =
    sync &&
    policies.some((p) =>
      p.leaveRules.some((r) => (r.config as Rule).frequency === 'Overtime'),
    )
      ? await tx.attendanceMonthReview.findMany({
          where: {
            tenantId,
            employeeId: scope.employeeId,
            status: 'LOCKED',
            monthStart: { lte: today },
            monthEnd: { gte: cycle },
          },
        })
      : [];
  const daily =
    sync && earnedRules
      ? await tx.attendanceDaily.findMany({
          where: {
            tenantId,
            employeeId: scope.employeeId,
            workDate: { gte: cycle, lte: today },
          },
          orderBy: [{ workDate: 'asc' }, { revision: 'desc' }],
          include: {
            verifications: { orderBy: { sequence: 'desc' }, take: 1 },
          },
        })
      : [];
  const latest = new Map<string, (typeof daily)[number]>();
  for (const row of daily) {
    const key = row.employeeId + ':' + iso(row.workDate);
    if (row.verifications[0] && !latest.has(key)) latest.set(key, row);
  }
  const dailyByEmployee = new Map<string, (typeof daily)[number][]>();
  for (const row of latest.values()) {
    const rows = dailyByEmployee.get(row.employeeId) ?? [];
    rows.push(row);
    dailyByEmployee.set(row.employeeId, rows);
  }
  const employees = people.map((e) => {
    const assignment = assignments.find((a) => a.employeeId === e.id);
    const policy = policies.find(
      (p) =>
        p.approvalStatus === 'APPROVED' &&
        p.id === (assignment?.policyId ?? config.policyId),
    );
    const joined = assignment?.joined ?? e.joiningDate;
    const employeeId = e.id;
    const balances = (
      !sync
        ? []
        : (policy?.leaveRules ?? []).filter((r) =>
            ruleApplies(r.config as Rule, e, today),
          )
    ).map((r) => {
      const typeId = r.typeId,
        rule = r.config as Rule;
      const earningFrom =
        rule.scope && date(rule.scope.effectiveFrom) > joined
          ? date(rule.scope.effectiveFrom)
          : joined;
      const existing = entries.filter(
        (a) => a.employeeId === employeeId && a.typeId === typeId,
      );
      const missing: (Prisma.LeaveEntryCreateManyInput & {
        amount: Prisma.Decimal;
      })[] = credits(rule, cycle, earningFrom, today)
        .filter((c) => !existing.some((a) => a.period?.getTime() === +c.period))
        .map((c) => ({
          ...c,
          tenantId,
          employeeId,
          cycle,
          typeId,
          kind: 'Credit',
          actor: s.actor.actorId,
          reason: 'Scheduled entitlement',
        }));
      if (rule.accrual) {
        let units = new D(0);
        const revisions: {
          dailyId: string;
          verificationId: string;
          units: string;
        }[] = [];
        if (rule.frequency === 'Service duration') {
          units = new D(serviceMonths(earningFrom, today));
        }
        for (const row of dailyByEmployee.get(employeeId) ?? []) {
          if (rule.frequency === 'Service duration') break;
          if (
            row.workDate < earningFrom ||
            row.verifications[0]?.status !== 'VERIFIED' ||
            row.status === 'PENDING'
          )
            continue;
          const result =
            row.result as unknown as import('../attendance/attendance-math.js').DailyResult;
          if (
            (result.holiday && !rule.accrual.includeHoliday) ||
            (result.weeklyOff && !rule.accrual.includeWeeklyOff)
          )
            continue;
          if (
            rule.frequency === 'Overtime' &&
            !overtimePeriods.some(
              (period) =>
                period.employeeId === employeeId &&
                period.monthStart <= row.workDate &&
                period.monthEnd >= row.workDate,
            )
          )
            continue;
          const standard = new D(result.standardMinutes);
          const net = new D(result.netWorkedMinutes ?? 0);
          const workMinutes = rule.accrual.includeOvertime
            ? net
            : D.min(net, standard);
          const paid = rule.accrual.includePaidLeave
            ? new D(result.paidLeaveFraction)
            : new D(0);
          const quantity =
            rule.frequency === 'Overtime'
              ? new D(result.eligibleOvertimeMinutes ?? 0).div(60)
              : rule.frequency === 'Working days'
                ? D.min(
                    1,
                    (result.holiday || result.weeklyOff
                      ? standard.gt(0)
                        ? workMinutes.div(standard)
                        : new D(0)
                      : new D(result.presentFraction)
                    ).plus(paid),
                  )
                : (rule.accrual.includeOvertime
                    ? workMinutes.plus(standard.mul(paid))
                    : D.min(standard, workMinutes.plus(standard.mul(paid)))
                  ).div(60);
          units = units.plus(quantity);
          revisions.push({
            dailyId: row.id,
            verificationId: row.verifications[0].id,
            units: quantity.toString(),
          });
        }
        const reason = 'Earned entitlement: ' + policy!.id;
        const already = existing
          .filter(
            (entry) => entry.reason === reason && entry.kind === 'Accrual',
          )
          .reduce((sum, entry) => sum.plus(entry.amount), new D(0));
        const entitlement = rule.accrual.formulaVersionId
          ? D.min(
              new D(rule.annual),
              new D(
                evaluate(
                  leaveFormula(
                    formulaVersions.find(
                      (version) =>
                        version.id === rule.accrual!.formulaVersionId,
                    ),
                    today,
                  ),
                  {
                    ELIGIBLE_UNITS: units.toFixed(12),
                    THRESHOLD: rule.accrual.threshold,
                    CREDIT_QUANTITY: rule.accrual.quantity,
                  },
                ),
              ),
            ).toDecimalPlaces(4, D.ROUND_DOWN)
          : earnedEntitlement(rule, units);
        check(
          entitlement.gte(0),
          'Leave entitlement formula returned a negative quantity.',
        );
        const delta = entitlement.minus(already);
        if (!delta.isZero()) {
          const evidence = {
            policyId: policy!.id,
            method: rule.frequency,
            calculation: rule.accrual,
            through: iso(today),
            eligibleUnits: units.toString(),
            previousCredit: already.toString(),
            calculatedCredit: entitlement.toString(),
            revisions,
          };
          if (rule.accrualApproval) {
            const sourceKey = createHash('sha256')
              .update(
                JSON.stringify({
                  employeeId,
                  typeId,
                  cycle: iso(cycle),
                  policyId: policy!.id,
                  units: units.toString(),
                  previous: already.toString(),
                  target: entitlement.toString(),
                  revisions,
                }),
              )
              .digest('hex');
            pendingAccruals.push({
              tenantId,
              employeeId,
              typeId,
              policyId: policy!.id,
              cycle,
              amount: delta,
              evidence,
              sourceKey,
              stages: rule.accrualApproval,
              actor: s.actor.actorId,
              createdBy: s.actor.userId,
            });
          } else {
            missing.push({
              period: null,
              amount: delta,
              tenantId,
              employeeId,
              cycle,
              typeId,
              kind: 'Accrual',
              actor: s.actor.actorId,
              reason,
              accrualEvidence: evidence,
            });
          }
        }
      }
      const previousAssignment = previousAssignments.find(
        (row) => row.employeeId === employeeId,
      );
      const previousRule = policies
        .find((row) => row.id === previousAssignment?.policyId)
        ?.leaveRules.find((row) => row.typeId === typeId);
      const carry = (previousRule?.config as Rule | undefined)?.carryForward;
      if (carry && r.type.allocated) {
        const prior = previousEntries.filter(
          (row) => row.employeeId === employeeId && row.typeId === typeId,
        );
        const closing = totals(prior, true, true).available ?? new D(0);
        const target = D.max(0, D.min(closing, new D(carry.limit)));
        const reason = 'Carry forward from ' + iso(previousCycle);
        const postDelta = (kind: string, requested: Prisma.Decimal) => {
          const posted = existing
            .filter((row) => row.kind === kind && row.reason === reason)
            .reduce((sum, row) => sum.plus(row.amount), new D(0));
          const delta = requested.minus(posted);
          if (!delta.isZero())
            missing.push({
              tenantId,
              employeeId,
              cycle,
              typeId,
              kind,
              amount: delta,
              actor: s.actor.actorId,
              reason,
            });
        };
        postDelta('CarryForward', target);
        if (carry.expiryDays !== null) {
          const expiry = new Date(+cycle + carry.expiryDays * 86400000);
          if (today >= expiry) {
            const reservedApps = new Set(
              existing
                .filter((row) => row.kind === 'Reserve' && row.created < expiry)
                .map((row) => row.applicationId),
            );
            const reservedConversions = new Set(
              existing
                .filter(
                  (row) =>
                    row.kind === 'ConversionReserve' && row.created < expiry,
                )
                .map((row) => row.conversionId),
            );
            const qualifying = existing.filter(
              (row) =>
                (row.applicationId && reservedApps.has(row.applicationId)) ||
                (row.conversionId && reservedConversions.has(row.conversionId)),
            );
            const spent = qualifying
              .filter((row) =>
                [
                  'Use',
                  'Restore',
                  'Reserve',
                  'Release',
                  'ConversionReserve',
                  'ConversionRelease',
                  'ConversionDebit',
                  'EncashReserve',
                  'EncashRelease',
                  'Encashment',
                ].includes(row.kind),
              )
              .reduce((sum, row) => sum.plus(row.amount), new D(0));
            postDelta('Expiry', D.max(0, target.minus(spent)).neg());
          }
        }
      }
      posts.push(...missing);
      return {
        type: { ...r.type, ...rule.typeSnapshot },
        rule,
        ...totals(
          [
            ...existing,
            ...missing.map((entry) => ({
              kind: entry.kind,
              amount: entry.amount,
            })),
          ],
          r.type.allocated,
          !!rule.accrual ||
            !!carry ||
            new D(rule.application?.negativeLimit ?? 0).gt(0),
        ),
      };
    });
    if (sync && policy && !assignment)
      pins.push({ tenantId, employeeId, policyId: policy.id, cycle, joined });
    return {
      id: e.id,
      name: [e.code, e.firstName, e.lastName].filter(Boolean).join(' '),
      policyId: policy?.id,
      assigned: !!assignment || !!(sync && policy),
      own: e.membershipId === s.actor.actorId,
      balances,
    };
  });
  if (sync === true && pins.length)
    await tx.leaveAssignment.createMany({ data: pins });
  if (sync === true && posts.length)
    await tx.leaveEntry.createMany({ data: posts });
  if (sync === true) {
    await tx.leaveAccrualRequest.updateMany({
      where: {
        ...scope,
        status: 'Pending',
        sourceKey: { notIn: pendingAccruals.map((row) => row.sourceKey) },
      },
      data: { status: 'Superseded' },
    });
    if (pendingAccruals.length)
      await tx.leaveAccrualRequest.createMany({
        data: pendingAccruals,
        skipDuplicates: true,
      });
  }
  return { config, employees, policies };
}
async function active(tx: Tx, s: Scope, id: string) {
  return tx.employee.findFirstOrThrow({
    where: {
      ...s.people,
      id: uuid(id),
      status: { in: eligible },
      joiningDate: { lte: s.today },
    },
    select: employeeFields,
  });
}
@Injectable()
export class LeaveService {
  constructor(
    private access: Access,
    private storage: Storage,
  ) {}
  workflows(p: Actor, b?: Input) {
    return this.access.run(p, null, !!b, (tx, s) => workflows(tx, s, b));
  }
  workspace(p: Actor, mode: string, sync: boolean) {
    return this.access.run(p, null, sync, async (tx, s) => {
      const { tenantId, today } = s,
        admin = mode === 'admin',
        team = mode === 'team';
      const queue = ['inbox', 'history', 'monitor'].includes(mode);
      if (mode === 'monitor') requireAccess(monitor(s));
      check(queue || admin || team || mode === 'self', 'Unknown scope.');
      if (admin) requireAccess(s.has('leave.manage') || s.has('leave.approve'));
      const me = admin || queue ? await s.linked(tx) : await s.self(tx);
      const manage = admin && s.has('leave.manage');
      const people = await tx.employee.findMany({
        where: {
          ...s.people,
          ...(admin || queue
            ? {}
            : team
              ? { managerId: me!.id }
              : { id: me!.id }),
          ...(queue || admin || team ? {} : { status: { in: eligible } }),
        },
        select: { ...employeeFields, status: true },
        orderBy: { code: 'asc' },
      });
      const apps = await tx.leaveApplication.findMany({
        where: { tenantId, employeeId: { in: people.map((e) => e.id) } },
        include: { leaveEvents: { orderBy: [...eventOrder] } },
        orderBy: { created: 'desc' },
      });
      const d = await directory(tx, s);
      const accounts =
        manage || mode === 'self'
          ? await account(
              tx,
              s,
              people.filter(
                (e) => eligible.includes(e.status) && e.joiningDate <= today,
              ),
              sync,
            )
          : null;
      const branches = [
        ...new Map(people.map((e) => [e.branch.id, e.branch])).values(),
      ];
      return {
        today,
        manage,
        scopeMasters: manage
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
          : undefined,
        leaveFormulas: manage
          ? await tx.formulaVersion.findMany({
              where: {
                tenantId,
                code: { in: ['LEV-001', 'LEV-ENCASH-001'] },
                status: 'ACTIVE',
                approvedBy: { not: null },
                effectiveFrom: { lte: today },
              },
              select: {
                id: true,
                code: true,
                version: true,
                effectiveFrom: true,
              },
            })
          : [],
        approvalOptions: manage ? d.options : [],
        canApprovePolicies: s.has('leave.approve') && !s.branches,
        viewerId: p.userId,
        config: accounts?.config,
        employees: accounts?.employees ?? [],
        types: manage
          ? await tx.leaveType.findMany({
              where: { tenantId },
              orderBy: { name: 'asc' },
            })
          : [],
        policies: manage ? accounts?.policies : [],
        calendar: queue ? [] : await calendar(tx, s, branches),
        applications: apps
          .flatMap((a) => requests(a, mode === 'monitor' || mode === 'history'))
          .flatMap((a) => {
            const e = people.find((x) => x.id === a.employeeId)!;
            const own = e.membershipId === p.actorId;
            const { review, history, progress: state } = progress(d, s, e, a);
            const decided = a.leaveEvents.some(
              (h) =>
                h.actor === p.actorId && /^(Approve|Reject)/.test(h.action),
            );
            if (
              (mode === 'inbox' && !review) ||
              (mode === 'history' && !decided) ||
              (team && !review && a.status !== 'Approved') ||
              (admin && !manage && !review && !own)
            )
              return [];
            return [
              {
                branch: e.branch.name,
                department: e.department?.name ?? 'Unassigned',
                version: a.version,
                redacted: team && !review,
                progress:
                  team && !review
                    ? {
                        ...state,
                        pending: false,
                        assigned: [],
                        choices: [],
                        name: '',
                        labels: [],
                        request: 'Application',
                        outcome: 'Completed',
                        total: 1,
                        stage: 1,
                      }
                    : state,
                professional: [e.branch.name, e.department?.name]
                  .filter(Boolean)
                  .join(' / '),
                id: a.id,
                employee: [e.code, e.firstName, e.lastName]
                  .filter(Boolean)
                  .join(' '),
                typeId: team && !review ? null : a.typeId,
                type:
                  team && !review
                    ? 'Leave'
                    : (a.snapshot as { name: string }).name,
                start: a.start,
                end: a.end,
                days: a.days,
                part: a.part,
                status: a.status,
                cancelling: team && !review ? false : a.cancelling,
                reason: team && !review ? '' : a.reason,
                created: a.created,
                history: team && !review ? [] : history,
                own,
                review,
                filename:
                  own ||
                  review ||
                  ((admin || mode === 'monitor') && s.has('leave.approve'))
                    ? a.filename
                    : null,
              },
            ];
          }),
      };
    });
  }
  saveType(p: Actor, b: Input) {
    return this.access.run(p, 'leave.manage', true, async (tx, s) => {
      const tenantId = s.tenantId,
        code = label(b.code, 32).toUpperCase();
      check(
        /^[A-Z0-9_-]+$/.test(code),
        'Use letters, digits, underscores or hyphens for the code.',
      );
      const data = {
        name: label(b.name, 120),
        description: label(b.description, 1000, true),
        code,
        paid: flag(b.paid),
        active: flag(b.active),
        allocated: flag(b.allocated),
      };
      if (!b.id) return tx.leaveType.create({ data: { tenantId, ...data } });
      const where = identity(tenantId, label(b.id)),
        old = await tx.leaveType.findUniqueOrThrow({
          where,
          include: { _count: { select: { leaveRules: true } } },
        });
      check(
        old.allocated === data.allocated || !old._count.leaveRules,
        'Referenced allocation mode cannot change.',
      );
      return tx.leaveType.update({ where, data });
    });
  }
  remove(p: Actor, id: string) {
    return this.access.run(p, 'leave.manage', true, (tx, s) =>
      tx.leaveType.delete({ where: identity(s.tenantId, id) }),
    );
  }
  publish(p: Actor, b: Input) {
    return this.access.run(p, 'leave.manage', true, async (tx, s) => {
      requireAccess(!s.branches);
      const { tenantId } = s;
      check(
        Array.isArray(b.rules) && b.rules.length > 0 && b.rules.length <= 100,
        'Choose 1 to 100 rules.',
      );
      const types = await tx.leaveType.findMany({
        where: { tenantId, active: true },
      });
      const approvalOptions = (await directory(tx, s)).options;
      const rules = b.rules.map((r: Input) => {
        const type = types.find((t) => t.id === r?.typeId);
        check(type, 'Choose an active leave type.');
        const rule = parseRule(r, type.allocated);
        for (const stage of [
          ...(rule.applicationApproval ?? []),
          ...(rule.cancellationApproval ?? []),
          ...(rule.conversion?.approval ?? []),
          ...(rule.accrualApproval ?? []),
          ...(rule.applicationBands ?? []).flatMap((band) => band.stages),
          ...(rule.cancellationBands ?? []).flatMap((band) => band.stages),
        ]) {
          check(
            approvalOptions.some((option) => option.id === stage.primary) &&
              (!stage.fallback ||
                approvalOptions.some((option) => option.id === stage.fallback)),
            'Choose authorized approval levels.',
          );
        }
        return {
          ...rule,
          typeSnapshot: {
            name: type.name,
            code: type.code,
            paid: type.paid,
            allocated: type.allocated,
          },
        };
      });
      for (const rule of rules) {
        if (rule.scope) {
          const ids = rule.scope;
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
            'Select active company master records.',
          );
        }
        if (rule.accrual?.formulaVersionId)
          leaveFormula(
            await tx.formulaVersion.findFirst({
              where: { tenantId, id: rule.accrual.formulaVersionId },
            }),
            s.today,
          );
        if (rule.encashment)
          encashmentFormula(
            await tx.formulaVersion.findFirst({
              where: {
                tenantId,
                id: rule.encashment.formulaVersionId,
              },
            }),
            s.today,
          );
        if (rule.conversion) {
          const targetId = rule.conversion.targetTypeId;
          check(
            types.some((type) => type.id === targetId && type.allocated) &&
              rules.some((target) => target.typeId === targetId),
            'Conversion target must be an allocated leave type in this policy',
          );
        }
      }
      const policy = await tx.leavePolicy.create({
        data: { tenantId, name: label(b.name, 120), createdBy: p.userId },
      });
      await tx.leaveRule.createMany({
        data: rules.map((config) => ({
          tenantId,
          policyId: policy.id,
          typeId: config.typeId,
          config,
        })),
      });
      return policy;
    });
  }
  decidePolicy(p: Actor, id: string, approved: boolean) {
    return this.access.run(p, 'leave.approve', true, async (tx, s) => {
      requireAccess(!s.branches);
      const where = identity(s.tenantId, id);
      const policy = await tx.leavePolicy.findUniqueOrThrow({ where });
      requireAccess(policy.createdBy !== p.userId);
      check(policy.approvalStatus === 'PENDING', 'Policy already decided.');
      return tx.leavePolicy.update({
        where,
        data: {
          approvalStatus: approved ? 'APPROVED' : 'REJECTED',
          approvedBy: p.userId,
          approvedAt: new Date(),
        },
      });
    });
  }
  configure(p: Actor, b: Input) {
    return this.access.run(p, 'leave.manage', true, async (tx, s) => {
      const { tenantId } = s,
        policyId = b.policyId ? uuid(label(b.policyId)) : null;
      if (policyId)
        check(
          await tx.leavePolicy.findFirst({
            where: { tenantId, id: policyId, approvalStatus: 'APPROVED' },
          }),
          'Choose an approved leave policy.',
        );
      const { month, cycle } = await settings(tx, s);
      if (b.employeeId) {
        const e = await active(tx, s, label(b.employeeId));
        const key = { tenantId, employeeId: e.id, cycle };
        check(policyId, 'Choose a policy.');
        check(
          !(await tx.leaveEntry.count({ where: key })),
          'Policy locked by cycle activity.',
        );
        const data = { policyId, joined: e.joiningDate };
        return tx.leaveAssignment.upsert({
          where: { tenantId_employeeId_cycle: key },
          create: { ...key, ...data },
          update: data,
        });
      }
      const data = { month: integer(b.month, 1, 12), policyId };
      check(
        month === data.month ||
          !(await tx.leaveAssignment.count({ where: { tenantId } })),
        'Cycle locked after assignment.',
      );
      return tx.leaveConfig.upsert({
        where: { tenantId },
        create: { tenantId, ...data },
        update: data,
      });
    });
  }
  adjust(p: Actor, b: Input) {
    return this.access.run(p, 'leave.manage', true, async (tx, s) => {
      const e = await active(tx, s, label(b.employeeId)),
        amount = decimal(b.amount);
      requireAccess(e.membershipId !== p.actorId);
      const { employees, config } = await account(tx, s, [e], true);
      const balance = employees[0].balances.find((x) => x.type.id === b.typeId);
      check(
        balance?.available && balance.type.active && !amount.isZero(),
        'Choose allocated leave and a nonzero amount.',
      );
      check(
        balance.available.plus(amount).gte(0),
        'Insufficient available leave.',
      );
      return tx.leaveEntry.create({
        data: {
          tenantId: s.tenantId,
          cycle: config.cycle,
          employeeId: e.id,
          typeId: balance.type.id,
          kind: 'Adjustment',
          amount,
          reason: label(b.reason),
          actor: p.actorId,
        },
      });
    });
  }

  apply(p: Actor, b: Input, preview: boolean, file?: Upload) {
    const commit = (meta?: { id: string; filename: string; mime: string }) =>
      this.access.run(p, null, true, async (tx, s) => {
        const tenantId = s.tenantId,
          actor = p.actorId,
          employeeId = (await s.self(tx)).id;
        const e = await active(tx, s, employeeId),
          { employees, config } = await account(tx, s, [e], true);
        const { cycle } = config,
          { policyId, balances } = employees[0],
          balance = balances.find((x) => x.type.id === b.typeId);
        check(
          policyId && balance?.type.active,
          'Leave is unavailable for this employee.',
        );
        const { type, rule, available } = balance,
          typeId = type.id;
        const start = date(label(b.start)),
          end = date(label(b.end)),
          part = label(b.part);
        check(
          ruleApplies(rule, e, start, end),
          'Leave application is outside the policy effective range or scope.',
        );
        check(
          start >= cycle && end < monthAt(cycle, 12) && start >= e.joiningDate,
          'Use dates in the current cycle after joining.',
        );
        const [schedule] = await calendar(tx, s, [e.branch]);
        const schedules = await tx.attendanceAssignment.findMany({
          where: { tenantId, employeeId, effectiveFrom: { lte: end } },
          orderBy: { effectiveFrom: 'desc' },
          include: { policy: true },
        });
        const days = duration(
          rule,
          start,
          end,
          part,
          s.today,
          (date) => {
            const assignment = schedules.find(
              (row) => row.effectiveFrom <= date,
            );
            const config = assignment
              ? validatePolicy(assignment.policy.config)
              : undefined;
            return weeklyOffFor(
              config?.enabled === false ||
                (config?.effectiveTo && iso(date) > config.effectiveTo)
                ? undefined
                : config?.weeklyOffPattern,
              date,
              schedule.days,
            );
          },
          new Set(schedule.holidays.map((h) => iso(h.date))),
        );
        const parts = part === 'Full' ? ['AM', 'PM'] : [part];
        check(
          !(await tx.leaveSlot.count({
            where: {
              tenantId,
              employeeId,
              day: { gte: start, lte: end },
              part: { in: parts },
            },
          })),
          'Dates overlap another application.',
        );
        if (preview) return { days, available };
        await assertAttendanceOpen(tx, tenantId, employeeId, start, end);
        if (rule.application?.maxApplications) {
          const count = await tx.leaveApplication.count({
            where: {
              tenantId,
              employeeId,
              typeId,
              cycle,
              status: { in: ['Pending', 'Approved'] },
            },
          });
          check(
            count < rule.application.maxApplications,
            'Application limit reached.',
          );
        }
        check(
          !available ||
            available.plus(rule.application?.negativeLimit ?? 0).gte(days),
          'Insufficient available leave.',
        );
        check(
          (!rule.attachment &&
            (!rule.application?.attachmentAfterDays ||
              days.lt(rule.application.attachmentAfterDays))) ||
            meta,
          'Supporting file required.',
        );
        const app = await tx.leaveApplication.create({
          data: {
            tenantId,
            employeeId,
            policyId,
            typeId,
            cycle,
            start,
            end,
            part,
            days,
            actor,
            reason: label(b.reason),
            snapshot: {
              ...rule,
              name: type.name,
              paid: type.paid,
              allocated: type.allocated,
            },
            fileId: meta?.id,
            filename: meta?.filename,
            mime: meta?.mime,
            status: 'Pending',
            cancelling: false,
          },
        });
        const applicationId = app.id,
          slots: Prisma.LeaveSlotCreateManyInput[] = [];
        for (let t = +start; t <= +end; t += 86400000)
          for (const slot of parts)
            slots.push({
              tenantId,
              employeeId,
              applicationId,
              day: new Date(t),
              part: slot,
            });
        await tx.leaveSlot.createMany({ data: slots });
        await tx.leaveEntry.create({
          data: {
            tenantId,
            employeeId,
            cycle,
            typeId,
            applicationId,
            actor,
            amount: days,
            kind: 'Reserve',
            reason: 'Submitted',
          },
        });
        await tx.leaveEvent.create({
          data: {
            tenantId,
            applicationId,
            actor,
            action: 'Submitted',
            revision: 1,
            ...(await startFlow(tx, s, e, app, false)),
            reason: '',
          },
        });
        return { id: applicationId, days };
      });
    return file ? this.storage.save(p.tenantId, file, false, commit) : commit();
  }
  decide(p: Actor, id: string, b: Input) {
    return this.access.run(p, null, true, async (tx, s) => {
      const { tenantId } = s,
        actor = p.actorId,
        where = identity(tenantId, id);
      const a = await tx.leaveApplication.findUniqueOrThrow({
          where,
          include: { leaveEvents: { orderBy: [...eventOrder] } },
        }),
        { employeeId, cycle, typeId } = a;
      const e = await s.person(tx, employeeId),
        me = await s.linked(tx);
      const action = label(b.action),
        reason = label(
          b.reason ?? '',
          1000,
          action !== 'Reject' && action !== 'Reassign',
        );
      check(
        a.cancelling === flag(b.cancelling) &&
          integer(b.version, 1, 100000) === a.leaveEvents.length,
        'Application changed. Refresh before deciding.',
      );
      if (action === 'Withdraw' || action === 'Request cancellation') {
        requireAccess(me?.id === e.id);
        if (action === 'Request cancellation') {
          const rule = a.snapshot as Rule;
          check(
            rule.application?.cancellationAllowed !== false,
            'Cancellation is disabled for this leave type.',
          );
          check(a.start >= s.today, 'Only upcoming leave may be cancelled.');
        }
      } else {
        check(
          ['Approve', 'Reject', 'Reassign'].includes(action),
          'Invalid action.',
        );
        if (action === 'Approve' && !a.cancelling)
          check(
            eligible.includes(e.status) && e.joiningDate <= a.start,
            'Ineligible employee.',
          );
      }
      await assertAttendanceOpen(tx, tenantId, employeeId, a.start, a.end);
      const revision = a.leaveEvents.length + 1;
      const step =
        action === 'Request cancellation'
          ? null
          : await advance(tx, s, e, a, action, b);
      const metadata = step?.metadata ?? (await startFlow(tx, s, e, a, true));
      if (step?.intermediate || step?.reassign) {
        check(a.status === 'Pending' || a.cancelling, 'Already decided.');
        await tx.leaveEvent.create({
          data: {
            tenantId,
            applicationId: id,
            actor,
            reason,
            action: step.reassign
              ? 'Reassign'
              : a.cancelling
                ? 'Approve cancellation stage'
                : 'Approve stage',
            revision,
            ...metadata,
          },
        });
        return { status: a.status, cancelling: a.cancelling };
      }
      const { entries, release, ...data } = transition(
        a.status,
        a.cancelling,
        action,
        a.days,
      );
      const event = a.cancelling ? action + ' cancellation' : action;
      for (const entry of entries)
        await tx.leaveEntry.create({
          data: {
            tenantId,
            employeeId,
            cycle,
            typeId,
            applicationId: id,
            actor,
            reason: event,
            ...entry,
          },
        });
      if (release)
        await tx.leaveSlot.deleteMany({
          where: { tenantId, applicationId: id },
        });
      await tx.leaveEvent.create({
        data: {
          tenantId,
          applicationId: id,
          actor,
          action: event,
          reason,
          revision,
          ...metadata,
        },
      });
      await tx.leaveApplication.update({ where, data });
      return data;
    });
  }
  accrualRequests(p: Actor) {
    return this.access.run(p, null, false, async (tx, s) => {
      const d = await directory(tx, s);
      const rows = await tx.leaveAccrualRequest.findMany({
        where: { tenantId: s.tenantId, employee: s.people },
        include: {
          employee: { select: employeeFields },
          type: true,
          events: { orderBy: { stage: 'asc' } },
        },
        orderBy: { created: 'desc' },
      });
      return rows.flatMap((row) => {
        const own = row.employee.membershipId === p.actorId;
        const resolution = resolveApprovalStage(
          d,
          row.employee,
          [row.actor],
          (row.stages as ApprovalStage[])[row.stageIndex],
          'tenant.leave.approve',
          { allowManagerWithoutPermission: true },
        );
        const canReview =
          row.status === 'Pending' &&
          resolution.canReview(s) &&
          row.createdBy !== p.userId;
        return own || s.has('leave.manage') || canReview
          ? [
              {
                ...row,
                employeeName: [
                  row.employee.code,
                  row.employee.firstName,
                  row.employee.lastName,
                ]
                  .filter(Boolean)
                  .join(' '),
                canReview,
              },
            ]
          : [];
      });
    });
  }
  decideAccrual(p: Actor, id: string, b: Input) {
    return this.access.run(p, null, true, async (tx, s) => {
      const tenantId = s.tenantId,
        where = identity(tenantId, id);
      const initial = await tx.leaveAccrualRequest.findUniqueOrThrow({ where });
      const employee = await active(tx, s, initial.employeeId);
      const resolution = resolveApprovalStage(
        await directory(tx, s),
        employee,
        [initial.actor],
        (initial.stages as ApprovalStage[])[initial.stageIndex],
        'tenant.leave.approve',
        { allowManagerWithoutPermission: true },
      );
      requireAccess(initial.createdBy !== p.userId && resolution.canReview(s));
      check(
        initial.status === 'Pending' &&
          initial.stageIndex === integer(b.stage, 0, 19),
        'Accrual request changed.',
      );
      const action = label(b.action);
      check(
        ['Approve', 'Reject'].includes(action),
        'Invalid accrual decision.',
      );
      const reason = label(b.reason ?? '', 1000, action === 'Approve');
      const config = await settings(tx, s);
      check(
        +initial.cycle === +config.cycle,
        'Accrual request belongs to a closed cycle.',
      );
      await account(tx, s, [employee], true);
      const row = await tx.leaveAccrualRequest.findUniqueOrThrow({ where });
      if (row.status !== 'Pending') return row;
      await tx.leaveAccrualEvent.create({
        data: {
          tenantId,
          requestId: id,
          stage: row.stageIndex,
          action,
          actor: p.actorId,
          reason,
        },
      });
      if (
        action === 'Approve' &&
        row.stageIndex + 1 < (row.stages as ApprovalStage[]).length
      )
        return tx.leaveAccrualRequest.update({
          where,
          data: { stageIndex: row.stageIndex + 1 },
        });
      if (action === 'Approve')
        await tx.leaveEntry.create({
          data: {
            tenantId,
            employeeId: row.employeeId,
            typeId: row.typeId,
            cycle: row.cycle,
            amount: row.amount,
            kind: 'Accrual',
            actor: p.actorId,
            reason: 'Earned entitlement: ' + row.policyId,
            accrualEvidence: {
              ...(row.evidence as Prisma.InputJsonObject),
              requestId: row.id,
            },
          },
        });
      return tx.leaveAccrualRequest.update({
        where,
        data: { status: action === 'Approve' ? 'Approved' : 'Rejected' },
      });
    });
  }
  encashments(p: Actor) {
    return this.access.run(p, null, false, async (tx, s) => {
      const d = await directory(tx, s);
      const rows = await tx.leaveEncashmentRequest.findMany({
        where: { tenantId: s.tenantId, employee: s.people },
        include: {
          employee: { select: employeeFields },
          type: true,
          events: { orderBy: { stage: 'asc' } },
        },
        orderBy: { created: 'desc' },
      });
      return rows.flatMap((row) => {
        const own = row.employee.membershipId === p.actorId;
        const stages = row.stages as ApprovalStage[];
        const resolution = resolveApprovalStage(
          d,
          row.employee,
          [row.actor],
          stages[row.stageIndex],
          'tenant.leave.approve',
          { allowManagerWithoutPermission: true },
        );
        const canReview =
          row.status === 'Pending' &&
          resolution.canReview(s) &&
          row.createdBy !== p.userId;
        return own || s.has('leave.manage') || canReview
          ? [
              {
                ...row,
                employeeName: [
                  row.employee.code,
                  row.employee.firstName,
                  row.employee.lastName,
                ]
                  .filter(Boolean)
                  .join(' '),
                canReview,
                canWithdraw:
                  row.status === 'Pending' && row.actor === p.actorId,
              },
            ]
          : [];
      });
    });
  }
  requestEncashment(p: Actor, b: Input) {
    return this.access.run(p, null, true, async (tx, s) => {
      const tenantId = s.tenantId;
      const employeeId = b.employeeId
        ? uuid(label(b.employeeId))
        : (await s.self(tx)).id;
      const employee = await active(tx, s, employeeId);
      const own = employee.membershipId === p.actorId;
      if (!own) s.need('leave.manage');
      const { employees, config } = await account(tx, s, [employee], true);
      const balance = employees[0].balances.find(
        (row) => row.type.id === b.typeId,
      );
      const rule = balance?.rule.encashment;
      check(
        balance?.type.active &&
          balance.type.allocated &&
          balance.available !== null &&
          rule &&
          employees[0].policyId,
        'Leave encashment is unavailable for this leave type.',
      );
      requireAccess(own ? rule.employeeAllowed : rule.hrAllowed);
      const days = decimal(b.days);
      check(
        days.gt(0) && days.lte(balance.available) && days.lte(rule.maximum),
        'Requested encashment days exceed the available balance or policy cap.',
      );
      const alreadyRequested = await tx.leaveEncashmentRequest.aggregate({
        where: {
          tenantId,
          employeeId,
          cycle: config.cycle,
          typeId: balance.type.id,
          status: { in: ['Pending', 'Approved'] },
        },
        _sum: { days: true },
      });
      check(
        new D(alreadyRequested._sum.days ?? 0).plus(days).lte(rule.maximum),
        'Leave encashment cycle cap reached.',
      );
      const formula = encashmentFormula(
        await tx.formulaVersion.findFirst({
          where: { tenantId, id: rule.formulaVersionId },
        }),
        s.today,
      );
      const stages = rule.approval;
      check(stages && stages.length > 0, 'Encashment approval route required.');
      const resolution = resolveApprovalStage(
        await directory(tx, s),
        employee,
        [p.actorId],
        stages[0],
        'tenant.leave.approve',
        { allowManagerWithoutPermission: true },
      );
      check(
        resolution.assigned.length || resolution.adminRoute,
        'No independent encashment approver available.',
      );
      const request = await tx.leaveEncashmentRequest.create({
        data: {
          tenantId,
          employeeId,
          policyId: employees[0].policyId,
          typeId: balance.type.id,
          cycle: config.cycle,
          days,
          formulaVersionId: rule.formulaVersionId,
          stages,
          reason: label(b.reason),
          actor: p.actorId,
          createdBy: p.userId,
        },
      });
      await tx.leaveEntry.create({
        data: {
          tenantId,
          employeeId,
          cycle: config.cycle,
          typeId: balance.type.id,
          encashmentId: request.id,
          kind: 'EncashReserve',
          amount: days,
          actor: p.actorId,
          reason: 'Leave encashment requested',
        },
      });
      return request;
    });
  }
  decideEncashment(p: Actor, id: string, b: Input) {
    return this.access.run(p, null, true, async (tx, s) => {
      const tenantId = s.tenantId;
      const where = identity(tenantId, id);
      const request = await tx.leaveEncashmentRequest.findUniqueOrThrow({
        where,
      });
      const employee = await active(tx, s, request.employeeId);
      check(
        request.status === 'Pending' &&
          request.stageIndex === integer(b.stage, 0, 19),
        'Encashment request changed. Refresh before deciding.',
      );
      const action = label(b.action);
      check(
        ['Approve', 'Reject', 'Withdraw'].includes(action),
        'Invalid decision.',
      );
      const reason = label(b.reason ?? '', 1000, action === 'Approve');
      if (action === 'Withdraw') requireAccess(request.actor === p.actorId);
      else {
        const stages = request.stages as ApprovalStage[];
        const resolution = resolveApprovalStage(
          await directory(tx, s),
          employee,
          [request.actor],
          stages[request.stageIndex],
          'tenant.leave.approve',
          { allowManagerWithoutPermission: true },
        );
        requireAccess(
          request.createdBy !== p.userId && resolution.canReview(s),
        );
      }
      await tx.leaveEncashmentEvent.create({
        data: {
          tenantId,
          requestId: request.id,
          stage: request.stageIndex,
          action,
          actor: p.actorId,
          reason,
        },
      });
      const stages = request.stages as ApprovalStage[];
      if (action === 'Approve' && request.stageIndex + 1 < stages.length)
        return tx.leaveEncashmentRequest.update({
          where,
          data: { stageIndex: request.stageIndex + 1 },
        });

      let payoutAmount: Prisma.Decimal | null = null;
      let dailyRate: Prisma.Decimal | null = null;
      if (action === 'Approve') {
        dailyRate = decimal(b.dailyRate);
        check(dailyRate.gt(0), 'A positive verified daily rate is required.');
        const version = await tx.formulaVersion.findFirst({
          where: { tenantId, id: request.formulaVersionId },
        });
        const formula = encashmentFormula(version, s.today);
        payoutAmount = new D(
          evaluate(formula, {
            LEAVE_DAYS: request.days.toString(),
            DAILY_RATE: dailyRate.toString(),
          }),
        ).toDecimalPlaces(2, D.ROUND_HALF_UP);
        check(
          payoutAmount.gt(0),
          'Encashment formula must return a positive payout.',
        );
        const month = iso(s.today).slice(0, 7);
        const period = await tx.payrollPeriod.findUnique({
          where: { tenantId_month: { tenantId, month } },
        });
        check(
          period,
          'Create the current payroll period before approving encashment.',
        );
        await tx.payrollAdjustment.create({
          data: {
            tenantId,
            employeeId: request.employeeId,
            periodId: period.id,
            kind: 'EARNING',
            amount: payoutAmount,
            reason: 'Leave encashment · ' + request.days.toString() + ' days',
            status: 'APPROVED',
            createdBy: p.userId,
            reviewedBy: p.userId,
          },
        });
        await tx.leaveEntry.create({
          data: {
            tenantId,
            employeeId: request.employeeId,
            cycle: request.cycle,
            typeId: request.typeId,
            encashmentId: request.id,
            kind: 'Encashment',
            amount: request.days,
            actor: p.actorId,
            reason: 'Approved leave encashment',
          },
        });
      }
      await tx.leaveEntry.create({
        data: {
          tenantId,
          employeeId: request.employeeId,
          cycle: request.cycle,
          typeId: request.typeId,
          encashmentId: request.id,
          kind: 'EncashRelease',
          amount: request.days.neg(),
          actor: p.actorId,
          reason: action === 'Approve' ? 'Encashment approved' : action,
        },
      });
      return tx.leaveEncashmentRequest.update({
        where,
        data: {
          status:
            action === 'Approve'
              ? 'Approved'
              : action === 'Reject'
                ? 'Rejected'
                : 'Withdrawn',
          ...(action === 'Approve' && dailyRate && payoutAmount
            ? { dailyRate, payoutAmount }
            : {}),
        },
      });
    });
  }
  conversions(p: Actor) {
    return this.access.run(p, null, false, async (tx, s) => {
      const d = await directory(tx, s);
      const rows = await tx.leaveConversion.findMany({
        where: { tenantId: s.tenantId, employee: s.people },
        include: {
          employee: { select: employeeFields },
          application: { select: { start: true, end: true } },
          sourceType: true,
          targetType: true,
          events: { orderBy: { stage: 'asc' } },
        },
        orderBy: { created: 'desc' },
      });
      return rows.flatMap((row) => {
        const own = row.employee.membershipId === p.actorId;
        const stages = row.stages as ApprovalStage[];
        const resolution = resolveApprovalStage(
          d,
          row.employee,
          [row.actor],
          stages[row.stageIndex],
          'tenant.leave.approve',
          { allowManagerWithoutPermission: true },
        );
        const canReview =
          row.status === 'Pending' &&
          resolution.canReview(s) &&
          row.createdBy !== p.userId;
        return own || s.has('leave.manage') || canReview
          ? [
              {
                ...row,
                employeeName: [
                  row.employee.code,
                  row.employee.firstName,
                  row.employee.lastName,
                ]
                  .filter(Boolean)
                  .join(' '),
                canReview,
                canWithdraw:
                  row.status === 'Pending' && row.actor === p.actorId,
              },
            ]
          : [];
      });
    });
  }
  requestConversion(p: Actor, b: Input) {
    return this.access.run(p, null, true, async (tx, s) => {
      const tenantId = s.tenantId;
      const employeeId = b.employeeId
        ? uuid(label(b.employeeId))
        : (await s.self(tx)).id;
      const employee = await active(tx, s, employeeId);
      const own = employee.membershipId === p.actorId;
      if (!own) s.need('leave.manage');
      const { employees, config } = await account(tx, s, [employee], true);
      const { cycle } = config;
      const application = b.applicationId
        ? await tx.leaveApplication.findFirstOrThrow({
            where: {
              ...identity(tenantId, uuid(label(b.applicationId))),
              employeeId,
            },
          })
        : null;
      if (application) {
        check(
          application.status === 'Approved' && !application.cancelling,
          'Only approved leave applications can be converted.',
        );
        check(
          +application.cycle === +cycle,
          'Applied leave conversion is limited to the active leave cycle.',
        );
        check(
          application.policyId === employees[0].policyId,
          'Applied leave conversion requires the active leave policy.',
        );
        await assertAttendanceOpen(
          tx,
          tenantId,
          employeeId,
          application.start,
          application.end,
        );
        const pending = await tx.leaveConversion.count({
          where: { tenantId, applicationId: application.id, status: 'Pending' },
        });
        check(
          !pending,
          'This leave application already has a pending conversion.',
        );
      }
      const source = employees[0].balances.find(
        (balance) =>
          balance.type.id === (application?.typeId ?? b.sourceTypeId),
      );
      const rule = source?.rule.conversion;
      check(
        source?.type.active &&
          source.type.allocated &&
          source.available !== null &&
          rule &&
          employees[0].policyId,
        'Balance conversion is unavailable.',
      );
      requireAccess(own ? rule.employeeAllowed : rule.hrAllowed);
      const target = employees[0].balances.find(
        (balance) => balance.type.id === rule.targetTypeId,
      );
      check(
        target?.type.active && target.type.allocated,
        'Conversion target unavailable.',
      );
      const amount = decimal(b.amount);
      if (application)
        check(
          amount.eq(application.days),
          'Applied leave conversion must preserve the approved duration.',
        );
      const targetAmount = application
        ? application.days
        : amount
            .div(rule.sourceQuantity)
            .mul(rule.targetQuantity)
            .toDecimalPlaces(4, D.ROUND_DOWN);
      check(
        amount.gt(0) &&
          targetAmount.gt(0) &&
          (application || source.available.gte(amount)),
        'Insufficient balance or invalid conversion quantity.',
      );
      if (application)
        check(
          target.available !== null && target.available.gte(targetAmount),
          'Insufficient target leave balance.',
        );
      if (rule.maximum) {
        const used = await tx.leaveConversion.aggregate({
          where: {
            tenantId,
            employeeId,
            cycle,
            sourceTypeId: source.type.id,
            status: { in: ['Pending', 'Approved'] },
          },
          _sum: { sourceAmount: true },
        });
        check(
          new D(used._sum.sourceAmount ?? 0).plus(amount).lte(rule.maximum),
          'Conversion limit reached.',
        );
      }
      const stages = rule.approval!;
      const resolution = resolveApprovalStage(
        await directory(tx, s),
        employee,
        [p.actorId],
        stages[0],
        'tenant.leave.approve',
        { allowManagerWithoutPermission: true },
      );
      check(
        resolution.assigned.length || resolution.adminRoute,
        'No independent conversion approver available.',
      );
      const row = await tx.leaveConversion.create({
        data: {
          tenantId,
          employeeId,
          ...(application ? { applicationId: application.id } : {}),
          cycle,
          policyId: employees[0].policyId,
          sourceTypeId: source.type.id,
          targetTypeId: target.type.id,
          sourceAmount: amount,
          targetAmount,
          stages,
          reason: label(b.reason),
          actor: p.actorId,
          createdBy: p.userId,
        },
      });
      await tx.leaveEntry.create({
        data: {
          tenantId,
          employeeId,
          cycle,
          typeId: application ? target.type.id : source.type.id,
          conversionId: row.id,
          kind: 'ConversionReserve',
          amount,
          actor: p.actorId,
          reason: 'Conversion requested',
        },
      });
      return row;
    });
  }
  decideConversion(p: Actor, id: string, b: Input) {
    return this.access.run(p, null, true, async (tx, s) => {
      const tenantId = s.tenantId;
      const where = identity(tenantId, id);
      const row = await tx.leaveConversion.findUniqueOrThrow({ where });
      const employee = await s.person(tx, row.employeeId);
      check(
        row.status === 'Pending' && row.stageIndex === integer(b.stage, 0, 19),
        'Conversion changed. Refresh before deciding.',
      );
      const action = label(b.action);
      const reason = label(b.reason ?? '', 1000, action === 'Approve');
      if (action === 'Withdraw') requireAccess(row.actor === p.actorId);
      else {
        check(
          ['Approve', 'Reject'].includes(action),
          'Invalid conversion decision.',
        );
        const resolution = resolveApprovalStage(
          await directory(tx, s),
          employee,
          [row.actor],
          (row.stages as ApprovalStage[])[row.stageIndex],
          'tenant.leave.approve',
          { allowManagerWithoutPermission: true },
        );
        requireAccess(row.createdBy !== p.userId && resolution.canReview(s));
      }
      await tx.leaveConversionEvent.create({
        data: {
          tenantId,
          conversionId: row.id,
          stage: row.stageIndex,
          action,
          actor: p.actorId,
          reason,
        },
      });
      if (
        action === 'Approve' &&
        row.stageIndex + 1 < (row.stages as ApprovalStage[]).length
      ) {
        return tx.leaveConversion.update({
          where,
          data: { stageIndex: row.stageIndex + 1 },
        });
      }
      const base = {
        tenantId,
        employeeId: row.employeeId,
        cycle: row.cycle,
        conversionId: row.id,
        actor: p.actorId,
        reason: action,
      };
      if (action === 'Approve') {
        const employeeRow = await active(tx, s, row.employeeId);
        await account(tx, s, [employeeRow], true);
        const application = row.applicationId
          ? await tx.leaveApplication.findFirstOrThrow({
              where: {
                ...identity(tenantId, row.applicationId),
                employeeId: row.employeeId,
              },
            })
          : null;
        if (application) {
          check(
            application.status === 'Approved' &&
              !application.cancelling &&
              application.typeId === row.sourceTypeId &&
              application.days.eq(row.sourceAmount),
            'Approved leave changed. Refresh the conversion request.',
          );
          await assertAttendanceOpen(
            tx,
            tenantId,
            row.employeeId,
            application.start,
            application.end,
          );
          const targetBalance = await tx.leaveEntry.findMany({
            where: {
              tenantId,
              employeeId: row.employeeId,
              cycle: row.cycle,
              typeId: row.targetTypeId,
            },
          });
          const targetType = await tx.leaveType.findFirstOrThrow({
            where: { tenantId, id: row.targetTypeId },
          });
          check(
            !targetType.allocated ||
              totals(targetBalance, true, true)
                .available!.plus(row.targetAmount)
                .gte(row.targetAmount),
            'Insufficient target leave balance.',
          );
          await tx.leaveEntry.create({
            data: {
              tenantId,
              employeeId: row.employeeId,
              cycle: row.cycle,
              typeId: row.sourceTypeId,
              applicationId: application.id,
              kind: 'Restore',
              amount: row.sourceAmount.neg(),
              actor: p.actorId,
              reason: 'Applied leave converted to ' + targetType.name,
            },
          });
          await tx.leaveEntry.create({
            data: {
              tenantId,
              employeeId: row.employeeId,
              cycle: row.cycle,
              typeId: row.targetTypeId,
              conversionId: row.id,
              kind: 'Use',
              amount: row.targetAmount,
              actor: p.actorId,
              reason: 'Applied leave converted from ' + application.typeId,
            },
          });
          const targetRule = await tx.leaveRule.findFirstOrThrow({
            where: {
              tenantId,
              policyId: application.policyId,
              typeId: row.targetTypeId,
            },
          });
          await tx.leaveApplication.update({
            where: identity(tenantId, application.id),
            data: {
              typeId: row.targetTypeId,
              snapshot: {
                ...(targetRule.config as Prisma.InputJsonObject),
                name: targetType.name,
                paid: targetType.paid,
                allocated: targetType.allocated,
              },
            },
          });
          await tx.leaveEvent.create({
            data: {
              tenantId,
              applicationId: application.id,
              actor: p.actorId,
              action: 'Converted leave type',
              reason: row.reason,
              revision:
                (await tx.leaveEvent.count({
                  where: { tenantId, applicationId: application.id },
                })) + 1,
            },
          });
        }
        const ledger = await tx.leaveEntry.findMany({
          where: {
            tenantId,
            employeeId: row.employeeId,
            cycle: row.cycle,
            typeId: row.sourceTypeId,
          },
        });
        check(
          totals(ledger, true, true).available!.gte(0),
          'Source balance is insufficient after accrual adjustments.',
        );
        // Reservations and debits are paired within the serialized ledger transaction.
        if (!application)
          await tx.leaveEntry.createMany({
            data: [
              {
                ...base,
                typeId: row.sourceTypeId,
                kind: 'ConversionDebit',
                amount: row.sourceAmount,
              },
              {
                ...base,
                typeId: row.targetTypeId,
                kind: 'ConversionCredit',
                amount: row.targetAmount,
              },
            ],
          });
      }
      await tx.leaveEntry.create({
        data: {
          ...base,
          typeId: row.applicationId ? row.targetTypeId : row.sourceTypeId,
          kind: 'ConversionRelease',
          amount: row.sourceAmount.neg(),
        },
      });
      return tx.leaveConversion.update({
        where,
        data: {
          status:
            action === 'Approve'
              ? 'Approved'
              : action === 'Reject'
                ? 'Rejected'
                : 'Withdrawn',
        },
      });
    });
  }
  file(p: Actor, id: string) {
    return this.access.run(p, null, false, async (tx, s) => {
      const a = await tx.leaveApplication.findUniqueOrThrow({
        where: identity(s.tenantId, id),
        include: { leaveEvents: { orderBy: [...eventOrder] } },
      });
      const e = await s.person(tx, a.employeeId);
      requireAccess(
        monitor(s) ||
          progress(await directory(tx, s), s, e, a).review ||
          e.id === (await s.self(tx)).id,
      );
      check(a.fileId && a.mime && a.filename, 'No attachment.');
      return this.storage.open(s.tenantId, a.fileId, a.mime, a.filename, false);
    });
  }
}
