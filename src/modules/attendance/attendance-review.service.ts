import { invalidatePayrollReviews } from '../payroll/payroll-review-state.js';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, type AttendanceDaily, type Employee } from '@prisma/client';
import {
  Access,
  type Actor,
  type Scope,
  type Tx,
  check,
  uuid,
  serialize,
} from '../people/access.js';
import {
  directory,
  resolveApprovalStage,
  type ApprovalStage,
} from '../people/workflow.js';
import { label } from '../people/leave.math.js';
import { AttendanceService } from './attendance.service.js';
import { assertAttendanceOpen } from './attendance-lock.js';
import { iso, isRecord, day } from './attendance-math.js';
import {
  monthRange,
  attendanceDigest,
  sameAttendance,
  eligibleDates,
  approvalExclusions,
  canAdvance,
} from './attendance-review.math.js';

const permission = 'tenant.attendance.approve';
const json = (value: unknown) =>
  JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
const reviewInclude = {
  workflow: true,
  decisions: { orderBy: { sequence: 'asc' } },
  snapshot: { include: { payrollUsages: true } },
} satisfies Prisma.AttendanceMonthReviewInclude;
type Review = Prisma.AttendanceMonthReviewGetPayload<{
  include: typeof reviewInclude;
}>;
type Blocker = {
  code: string;
  message: string;
  date?: string;
  referenceId?: string;
};
type Cache = ReturnType<AttendanceService['reviewCache']>;
export type WorkflowBody = {
  name: string;
  effectiveFrom: string;
  stages: ApprovalStage[];
};
export type SubmitBody = { employeeId: string; month: string; reason?: string };
export type StageBody = { stage: number; reason?: string };
export type BulkBody = {
  reviews: { id: string; stage: number }[];
  reason?: string;
};

@Injectable()
export class AttendanceReviewService {
  constructor(
    private readonly access: Access,
    private readonly attendance: AttendanceService,
  ) {}
  private audit(
    tx: Tx,
    actor: Actor,
    action: string,
    type: string,
    targetId: string,
    metadata?: Prisma.InputJsonValue,
  ) {
    return tx.tenantAuditEvent.create({
      data: {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        actorMembershipId: actor.membershipId,
        platformActorId: actor.companyPermissions ? actor.userId : null,
        action: 'attendance.' + action,
        targetType: type,
        targetId,
        metadata,
      },
    });
  }
  private async pending(
    tx: Tx,
    scope: Scope,
    employeeId: string,
    start: Date,
    end: Date,
  ): Promise<Blocker[]> {
    const leaves = await tx.leaveApplication.findMany({
      where: {
        tenantId: scope.tenantId,
        employeeId,
        start: { lte: end },
        end: { gte: start },
        OR: [{ status: 'Pending' }, { cancelling: true }],
      },
      select: {
        id: true,
        start: true,
        end: true,
        status: true,
        cancelling: true,
      },
      orderBy: { start: 'asc' },
    });
    const corrections = await tx.attendanceCorrection.findMany({
      where: {
        tenantId: scope.tenantId,
        employeeId,
        workDate: { gte: start, lte: end },
        status: 'PENDING',
      },
      select: { id: true, workDate: true },
      orderBy: { workDate: 'asc' },
    });
    return [
      ...leaves.map((l) => ({
        code: 'LEAVE_PENDING',
        message:
          (l.cancelling ? 'Leave cancellation' : 'Leave application') +
          ' unresolved (' +
          iso(l.start) +
          ' to ' +
          iso(l.end) +
          ')',
        date: iso(l.start),
        referenceId: l.id,
      })),
      ...corrections.map((c) => ({
        code: 'CORRECTION_PENDING',
        message: 'Attendance regularization unresolved',
        date: iso(c.workDate),
        referenceId: c.id,
      })),
    ];
  }
  private async freshness(
    tx: Tx,
    scope: Scope,
    employee: Employee,
    row: AttendanceDaily,
    cache: Cache,
  ): Promise<Blocker | null> {
    try {
      const current = await this.attendance.currentDay(
        tx,
        scope,
        employee,
        row.workDate,
        cache.formulas,
        cache.calendars,
      );
      if (
        !current ||
        !sameAttendance(current, {
          assignmentId: row.assignmentId,
          correctionId: row.correctionId,
          status: row.status,
          result: row.result,
          trace: row.trace,
        })
      )
        return {
          code: 'STALE',
          message:
            'Attendance evidence changed; recalculate and verify the new revision',
          date: iso(row.workDate),
          referenceId: row.id,
        };
    } catch (error) {
      if (error instanceof BadRequestException)
        return {
          code: 'STALE',
          message:
            'Attendance configuration or evidence is no longer valid: ' +
            error.message,
          date: iso(row.workDate),
          referenceId: row.id,
        };
      throw error;
    }
    return null;
  }
  private shiftComplete(row: AttendanceDaily) {
    const trace = row.trace as { window?: { end?: string } };
    const end = Date.parse(trace.window?.end ?? '');
    return Number.isFinite(end) && end <= Date.now();
  }
  verify(actor: Actor, id: string, verified: boolean, reason: unknown) {
    return this.access.run(
      actor,
      'attendance.verify',
      true,
      async (tx, scope) => {
        const row = await tx.attendanceDaily.findFirst({
          where: {
            tenantId: actor.tenantId,
            id: uuid(id),
            employee: scope.people,
          },
        });
        if (!row) throw new NotFoundException('Daily attendance not found');
        const employee = await scope.person(tx, row.employeeId);
        await assertAttendanceOpen(
          tx,
          actor.tenantId,
          row.employeeId,
          row.workDate,
          row.workDate,
        );
        const latest = await tx.attendanceDaily.findFirst({
          where: {
            tenantId: actor.tenantId,
            employeeId: row.employeeId,
            workDate: row.workDate,
          },
          orderBy: { revision: 'desc' },
          select: { id: true },
        });
        check(latest?.id === row.id, 'Review the latest daily calculation');
        if (verified) {
          if (
            (await scope.ownsEmployee(tx, employee)) ||
            row.createdBy === actor.userId
          )
            throw new ForbiddenException(
              'Independent daily verification required',
            );
          check(
            row.status !== 'PENDING',
            'Resolve attendance exceptions before verification',
          );
          check(this.shiftComplete(row), 'Attendance shift has not ended');
          check(
            !(
              await this.pending(
                tx,
                scope,
                row.employeeId,
                row.workDate,
                row.workDate,
              )
            ).length,
            'Resolve applicable leave and regularization requests before verification',
          );
          const stale = await this.freshness(
            tx,
            scope,
            employee,
            row,
            this.attendance.reviewCache(),
          );
          check(!stale, stale?.message ?? 'Attendance is stale');
        }
        const previous = await tx.attendanceVerification.findFirst({
          where: { tenantId: actor.tenantId, dailyId: row.id },
          orderBy: { sequence: 'desc' },
        });
        const decision = await tx.attendanceVerification.create({
          data: {
            tenantId: actor.tenantId,
            employeeId: row.employeeId,
            workDate: row.workDate,
            dailyId: row.id,
            sequence: (previous?.sequence ?? 0) + 1,
            status: verified ? 'VERIFIED' : 'EXCEPTION',
            reason: label(reason, 500),
            createdBy: actor.userId,
          },
        });
        await this.audit(
          tx,
          actor,
          verified ? 'daily.verify' : 'daily.exception',
          'attendance_verification',
          decision.id,
          json({
            dailyId: row.id,
            employeeId: row.employeeId,
            workDate: iso(row.workDate),
            status: decision.status,
          }),
        );
        return decision;
      },
      15000,
    );
  }
  workflows(actor: Actor) {
    return this.access.run(
      actor,
      'attendance.read',
      false,
      async (tx, scope) => {
        const rows = await tx.attendanceReviewWorkflow.findMany({
          where: { tenantId: actor.tenantId, policyId: null },
          orderBy: { version: 'desc' },
        });
        const editable =
          scope.has('attendance.manage') && scope.branches === undefined;
        return {
          rows,
          options: editable
            ? (await directory(tx, scope, permission)).options
            : [],
          editable,
        };
      },
    );
  }
  createWorkflow(actor: Actor, body: WorkflowBody) {
    return this.access.run(
      actor,
      'attendance.manage',
      true,
      async (tx, scope) => {
        if (scope.branches !== undefined)
          throw new ForbiddenException(
            'Company-wide access required for attendance approval hierarchy',
          );
        check(
          isRecord(body) &&
            Array.isArray(body.stages) &&
            body.stages.length >= 1 &&
            body.stages.length <= 5,
          'Configure one to five approval stages',
        );
        const { options } = await directory(tx, scope, permission);
        const stages = body.stages.map((stage) => {
          check(isRecord(stage), 'Invalid approval stage');
          const primary = label(stage.primary, 256),
            fallback = label(stage.fallback ?? '', 256, true);
          check(
            options.some((o) => o.id === primary) &&
              (!fallback || options.some((o) => o.id === fallback)) &&
              primary !== fallback,
            'Choose distinct authorized primary and fallback approvers',
          );
          return { primary, fallback };
        });
        const effectiveFrom = day(body.effectiveFrom);
        const previous = await tx.attendanceReviewWorkflow.findFirst({
          where: { tenantId: actor.tenantId, policyId: null },
          orderBy: { version: 'desc' },
        });
        const latest = await tx.attendanceReviewWorkflow.findFirst({
          where: { tenantId: actor.tenantId },
          orderBy: { version: 'desc' },
        });
        check(
          !previous || effectiveFrom > previous.effectiveFrom,
          'Effective date must follow previous workflow version',
        );
        const row = await tx.attendanceReviewWorkflow.create({
          data: {
            tenantId: actor.tenantId,
            name: label(body.name, 120),
            version: (latest?.version ?? 0) + 1,
            effectiveFrom,
            stages: json(stages),
            createdBy: actor.userId,
          },
        });
        await this.audit(
          tx,
          actor,
          'workflow.create',
          'attendance_review_workflow',
          row.id,
        );
        return row;
      },
    );
  }
  private async latestReview(
    tx: Tx,
    scope: Scope,
    employeeId: string,
    period: ReturnType<typeof monthRange>,
  ) {
    return tx.attendanceMonthReview.findFirst({
      where: { tenantId: scope.tenantId, employeeId, monthStart: period.start },
      orderBy: { version: 'desc' },
      include: reviewInclude,
    });
  }
  private async workflow(
    tx: Tx,
    scope: Scope,
    period: ReturnType<typeof monthRange>,
    employeeId: string,
  ) {
    const assignment = await tx.attendanceAssignment.findFirst({
      where: {
        tenantId: scope.tenantId,
        employeeId,
        effectiveFrom: { lte: period.end },
      },
      orderBy: { effectiveFrom: 'desc' },
    });
    if (assignment) {
      const embedded = await tx.attendanceReviewWorkflow.findFirst({
        where: { tenantId: scope.tenantId, policyId: assignment.policyId },
      });
      if (embedded) return embedded;
    }
    return tx.attendanceReviewWorkflow.findFirst({
      where: {
        tenantId: scope.tenantId,
        policyId: null,
        effectiveFrom: { lte: period.end },
      },
      orderBy: { effectiveFrom: 'desc' },
    });
  }
  private async build(
    tx: Tx,
    scope: Scope,
    employee: Employee,
    period: ReturnType<typeof monthRange>,
  ) {
    const dates = eligibleDates(period, employee),
      blockers: Blocker[] = [];
    if (!dates.length)
      blockers.push({
        code: 'NO_ELIGIBLE_DATES',
        message: 'No eligible employment dates in this month',
      });
    if (dates.some((d) => d > scope.today))
      blockers.push({
        code: 'PERIOD_INCOMPLETE',
        message: 'The eligible attendance period has not ended',
      });
    if (dates.length)
      blockers.push(
        ...(await this.pending(
          tx,
          scope,
          employee.id,
          dates[0],
          dates[dates.length - 1],
        )),
      );
    const records = await tx.attendanceDaily.findMany({
      where: {
        tenantId: scope.tenantId,
        employeeId: employee.id,
        workDate: { gte: period.start, lte: period.end },
      },
      orderBy: [{ workDate: 'asc' }, { revision: 'desc' }],
      include: { verifications: { orderBy: { sequence: 'desc' }, take: 1 } },
    });
    const latest = new Map<string, (typeof records)[number]>();
    for (const row of records) {
      const key = iso(row.workDate);
      if (!latest.has(key)) latest.set(key, row);
    }
    const cache = this.attendance.reviewCache(),
      daily = [];
    for (const d of dates) {
      const key = iso(d);
      if (d > scope.today) continue;
      const record = latest.get(key),
        verification = record?.verifications[0];
      if (!record) {
        blockers.push({
          code: 'UNCALCULATED',
          message: 'Daily attendance has not been calculated',
          date: key,
        });
        daily.push({
          workDate: key,
          status: 'UNCALCULATED',
          verification: null,
        });
        continue;
      }
      if (record.status === 'PENDING')
        blockers.push({
          code: 'ATTENDANCE_PENDING',
          message: 'Daily attendance exception is unresolved',
          date: key,
          referenceId: record.id,
        });
      if (!verification || verification.status !== 'VERIFIED')
        blockers.push({
          code: verification ? 'EXCEPTION' : 'UNVERIFIED',
          message:
            verification?.reason ??
            'Latest daily revision has not been verified',
          date: key,
          referenceId: record.id,
        });
      else if (record.status !== 'PENDING') {
        if (!this.shiftComplete(record))
          blockers.push({
            code: 'SHIFT_INCOMPLETE',
            message: 'Attendance shift has not ended',
            date: key,
            referenceId: record.id,
          });
        const stale = await this.freshness(tx, scope, employee, record, cache);
        if (stale) blockers.push(stale);
      }
      daily.push({
        workDate: key,
        dailyId: record.id,
        revision: record.revision,
        assignmentId: record.assignmentId,
        correctionId: record.correctionId,
        status: record.status,
        result: record.result,
        trace: record.trace,
        verification: verification ?? null,
      });
    }
    let summary = null;
    if (dates.some((d) => d <= scope.today)) {
      try {
        summary = await this.attendance.reviewSummary(
          tx,
          scope,
          employee,
          period.month,
          cache,
          blockers.length === 0,
        );
      } catch (error) {
        if (error instanceof BadRequestException)
          blockers.push({ code: 'SUMMARY_INVALID', message: error.message });
        else throw error;
      }
    }
    if (!summary)
      blockers.push({
        code: 'SUMMARY_UNAVAILABLE',
        message:
          'Monthly attendance summary is unavailable; review attendance assignments',
      });
    const data = {
      employeeId: employee.id,
      employeeCode: employee.code,
      branchId: employee.branchId,
      joiningDate: iso(employee.joiningDate),
      lastWorkingDate: employee.lastWorkingDate
        ? iso(employee.lastWorkingDate)
        : null,
      month: period.month,
      monthStart: iso(period.start),
      monthEnd: iso(period.end),
      daily,
      summary: summary
        ? {
            ...summary,
            verifiedAbsenceDays:
              blockers.length === 0 ? summary.recordedAbsenceDays : null,
          }
        : null,
    };
    return { data, blockers, ready: blockers.length === 0 };
  }
  preview(actor: Actor, employeeId: string, month: string) {
    return this.access.run(
      actor,
      'attendance.read',
      false,
      async (tx, scope) => {
        const employee = await scope.person(tx, employeeId),
          period = monthRange(month);
        const review = await this.latestReview(tx, scope, employeeId, period);
        if (review?.snapshot && ['APPROVED', 'LOCKED'].includes(review.status))
          return {
            data: review.snapshot.data,
            blockers: [],
            ready: false,
            review,
            workflow: review.workflow,
          };
        const live = await this.build(tx, scope, employee, period),
          workflow =
            review?.status === 'SUBMITTED'
              ? review.workflow
              : await this.workflow(tx, scope, period, employee.id);
        if (!workflow)
          live.blockers.push({
            code: 'NO_WORKFLOW',
            message: 'Configure an effective attendance approval hierarchy',
          });
        return { ...live, ready: live.blockers.length === 0, review, workflow };
      },
      30000,
    );
  }
  months(actor: Actor, month: string, page: number, limit: number) {
    return this.access.run(
      actor,
      'attendance.read',
      false,
      async (tx, scope) => {
        const period = monthRange(month);
        check(
          Number.isInteger(page) &&
            page >= 1 &&
            page <= 100000 &&
            Number.isInteger(limit) &&
            limit >= 1 &&
            limit <= 50,
          'Invalid review page',
        );
        const where: Prisma.EmployeeWhereInput = {
          ...scope.people,
          joiningDate: { lte: period.end },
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
        const reviews = await tx.attendanceMonthReview.findMany({
          where: {
            tenantId: actor.tenantId,
            monthStart: period.start,
            employeeId: { in: employees.map((e) => e.id) },
          },
          orderBy: { version: 'desc' },
          include: {
            workflow: {
              select: { id: true, name: true, version: true, stages: true },
            },
            decisions: {
              select: { action: true, actorId: true, actorUserId: true },
            },
            snapshot: {
              select: { id: true, payrollUsages: { select: { id: true } } },
            },
          },
        });
        const latest = new Map<string, (typeof reviews)[number]>();
        for (const review of reviews)
          if (!latest.has(review.employeeId))
            latest.set(review.employeeId, review);
        const d = scope.has('attendance.approve')
          ? await directory(tx, scope, permission)
          : undefined;
        const rows = [];
        for (const employee of employees) {
          const r = latest.get(employee.id);
          const route =
            r?.status === 'SUBMITTED' && d
              ? await this.routing(tx, scope, employee, r, r.stageIndex, d)
              : null;
          rows.push({
            employeeId: employee.id,
            employeeCode: employee.code,
            employeeName: [employee.firstName, employee.lastName]
              .filter(Boolean)
              .join(' '),
            review: r
              ? {
                  id: r.id,
                  version: r.version,
                  status: r.status,
                  stageIndex: r.stageIndex,
                  stageCount: r.stageCount,
                  workflow: {
                    id: r.workflow.id,
                    name: r.workflow.name,
                    version: r.workflow.version,
                  },
                  createdBy: r.createdBy,
                  snapshotId: r.snapshot?.id ?? null,
                  payrollFinalized: !!r.snapshot?.payrollUsages.length,
                  canApprove: !!route?.canReview,
                  assigned: route?.assigned ?? [],
                }
              : null,
          });
        }
        return { month, page, limit, total, rows };
      },
    );
  }
  private async findReview(tx: Tx, scope: Scope, id: string) {
    const review = await tx.attendanceMonthReview.findFirst({
      where: { tenantId: scope.tenantId, id: uuid(id), employee: scope.people },
      include: reviewInclude,
    });
    if (!review)
      throw new NotFoundException('Monthly attendance review not found');
    return review;
  }
  private async routing(
    tx: Tx,
    scope: Scope,
    employee: Employee,
    review: {
      createdActorId: string;
      createdBy: string;
      stageIndex: number;
      workflow: { stages: Prisma.JsonValue };
      decisions: { action: string; actorId: string; actorUserId: string }[];
    },
    index = review.stageIndex,
    cachedDirectory?: Awaited<ReturnType<typeof directory>>,
  ) {
    const stages = review.workflow.stages as ApprovalStage[],
      stage = stages[index];
    if (!stage)
      return {
        assigned: [] as { id: string; name: string }[],
        canReview: false,
        available: false,
      };
    const excluded = approvalExclusions(review, review.decisions);
    const d = cachedDirectory ?? (await directory(tx, scope, permission)),
      resolution = resolveApprovalStage(
        d,
        employee,
        excluded.actors,
        stage,
        permission,
      );
    return {
      assigned: resolution.assigned.map((u) => ({ id: u.id, name: u.name })),
      available: resolution.assigned.length > 0 || resolution.adminRoute,
      canReview:
        scope.has('attendance.approve') &&
        !(await scope.ownsEmployee(tx, employee)) &&
        !excluded.users.includes(scope.actor.userId) &&
        resolution.canReview(scope),
    };
  }
  detail(actor: Actor, id: string) {
    return this.access.run(
      actor,
      'attendance.read',
      false,
      async (tx, scope) => {
        const review = await this.findReview(tx, scope, id),
          employee = await scope.person(tx, review.employeeId);
        const route = await this.routing(tx, scope, employee, review);
        const audit = await tx.tenantAuditEvent.findMany({
          where: {
            tenantId: actor.tenantId,
            targetType: 'attendance_month_review',
            targetId: review.id,
          },
          select: {
            id: true,
            action: true,
            actorUserId: true,
            createdAt: true,
            metadata: true,
          },
          orderBy: { createdAt: 'asc' },
        });
        const history = await tx.attendanceMonthReview.findMany({
          where: {
            tenantId: actor.tenantId,
            employeeId: review.employeeId,
            monthStart: review.monthStart,
          },
          select: {
            id: true,
            version: true,
            status: true,
            createdAt: true,
            snapshot: { select: { id: true } },
          },
          orderBy: { version: 'desc' },
        });
        return {
          review,
          history,
          route,
          audit,
          employee: {
            id: employee.id,
            code: employee.code,
            name: [employee.firstName, employee.lastName]
              .filter(Boolean)
              .join(' '),
          },
          canApprove: review.status === 'SUBMITTED' && route.canReview,
          payrollFinalized: !!review.snapshot?.payrollUsages.length,
        };
      },
    );
  }
  private async decision(
    tx: Tx,
    actor: Actor,
    reviewId: string,
    sequence: number,
    stageIndex: number,
    action: string,
    reason: string,
  ) {
    await tx.attendanceReviewDecision.create({
      data: {
        tenantId: actor.tenantId,
        reviewId,
        sequence,
        stageIndex,
        action,
        actorUserId: actor.userId,
        actorId: actor.actorId,
        reason,
      },
    });
    await this.audit(
      tx,
      actor,
      'month.' + action.toLowerCase(),
      'attendance_month_review',
      reviewId,
      json({ sequence, stageIndex, reason }),
    );
  }
  submit(actor: Actor, body: SubmitBody) {
    return this.access.run(
      actor,
      'attendance.manage',
      true,
      async (tx, scope) => {
        check(isRecord(body), 'Monthly review request required');
        const employee = await scope.person(tx, body.employeeId),
          period = monthRange(body.month);
        const previous = await this.latestReview(
          tx,
          scope,
          employee.id,
          period,
        );
        check(
          !previous ||
            !['SUBMITTED', 'APPROVED', 'LOCKED'].includes(previous.status),
          'An active review already exists',
        );
        const workflow = await this.workflow(tx, scope, period, employee.id);
        check(workflow, 'Configure effective attendance approval hierarchy');
        const live = await this.build(tx, scope, employee, period);
        check(
          live.ready,
          'Resolve attendance review blockers: ' + live.blockers[0]?.message,
        );
        const stages = workflow.stages as ApprovalStage[],
          d = await directory(tx, scope, permission);
        const first = resolveApprovalStage(
          d,
          employee,
          [actor.actorId],
          stages[0],
          permission,
        );
        check(
          first.assigned.length > 0 || first.adminRoute,
          'No independent approver available for the first stage',
        );
        const data = json(live.data);
        const review = await tx.attendanceMonthReview.create({
          data: {
            tenantId: actor.tenantId,
            employeeId: employee.id,
            workflowId: workflow.id,
            monthStart: period.start,
            monthEnd: period.end,
            version: (previous?.version ?? 0) + 1,
            stageCount: stages.length,
            data,
            digest: attendanceDigest(data),
            createdBy: actor.userId,
            createdActorId: actor.actorId,
          },
        });
        await this.decision(
          tx,
          actor,
          review.id,
          1,
          0,
          'SUBMIT',
          label(body.reason ?? 'Submitted monthly attendance', 500),
        );
        return review;
      },
      30000,
    );
  }
  private async assertCurrent(
    tx: Tx,
    scope: Scope,
    employee: Employee,
    review: Review,
  ) {
    const live = await this.build(
      tx,
      scope,
      employee,
      monthRange(iso(review.monthStart).slice(0, 7)),
    );
    if (!live.ready)
      throw new ConflictException(
        'Resolve attendance review blockers: ' + live.blockers[0]?.message,
      );
    if (attendanceDigest(json(live.data)) !== review.digest)
      throw new ConflictException(
        review.status === 'APPROVED'
          ? 'Approved attendance evidence changed. Reopen and recalculate.'
          : 'Attendance changed after submission. Withdraw or reject the review and submit again.',
      );
  }
  private async approveOne(
    tx: Tx,
    scope: Scope,
    review: Review,
    body: StageBody,
  ) {
    const actor = scope.actor;
    check(
      canAdvance(
        review.status,
        review.stageIndex,
        body.stage,
        review.stageCount,
      ),
      'Approval stage changed; refresh the review',
    );
    const employee = await scope.person(tx, review.employeeId),
      route = await this.routing(tx, scope, employee, review);
    if (!route.canReview)
      throw new ForbiddenException(
        'Independent configured stage approver required',
      );
    await this.assertCurrent(tx, scope, employee, review);
    const next = review.stageIndex + 1,
      final = next === review.stageCount;
    if (!final) {
      const hypothetical = {
        ...review,
        decisions: [
          ...review.decisions,
          {
            action: 'APPROVE_STAGE',
            actorUserId: actor.userId,
            actorId: actor.actorId,
          } as Review['decisions'][number],
        ],
      };
      const nextRoute = await this.routing(
        tx,
        scope,
        employee,
        hypothetical,
        next,
      );
      check(
        nextRoute.available,
        'No independent approver available for the next stage',
      );
    }
    const approvedAt = new Date();
    const updated = await tx.attendanceMonthReview.update({
      where: { id: review.id },
      data: final
        ? {
            status: 'APPROVED',
            stageIndex: next,
            approvedBy: actor.userId,
            approvedAt,
          }
        : { stageIndex: next },
    });
    await this.decision(
      tx,
      actor,
      review.id,
      review.decisions.length + 1,
      review.stageIndex,
      final ? 'APPROVE' : 'APPROVE_STAGE',
      label(body.reason ?? 'Approved attendance', 500),
    );
    if (!final) return updated;
    const history = await tx.attendanceReviewDecision.findMany({
      where: { tenantId: actor.tenantId, reviewId: review.id },
      orderBy: { sequence: 'asc' },
    });
    const snapshot = await tx.attendanceSnapshot.create({
      data: {
        tenantId: actor.tenantId,
        employeeId: review.employeeId,
        monthStart: review.monthStart,
        reviewId: review.id,
        data: json(review.data),
        approvalHistory: json(history),
        digest: review.digest,
        approvedBy: actor.userId,
        approvedAt,
      },
    });
    return { ...updated, snapshotId: snapshot.id };
  }
  approve(actor: Actor, id: string, body: StageBody) {
    return this.access.run(
      actor,
      'attendance.approve',
      true,
      async (tx, scope) => {
        check(isRecord(body), 'Approval stage required');
        return this.approveOne(
          tx,
          scope,
          await this.findReview(tx, scope, id),
          body,
        );
      },
      30000,
    );
  }
  bulkApprove(actor: Actor, body: BulkBody) {
    return this.access.run(
      actor,
      'attendance.approve',
      true,
      async (tx, scope) => {
        check(
          isRecord(body) &&
            Array.isArray(body.reviews) &&
            body.reviews.length >= 1 &&
            body.reviews.length <= 10,
          'Select one to ten reviews',
        );
        const ids = body.reviews.map((r) => {
          check(isRecord(r), 'Invalid review selection');
          return uuid(r.id);
        });
        check(new Set(ids).size === ids.length, 'Duplicate review selection');
        const results = [];
        for (const [index, id] of ids.entries())
          results.push(
            await this.approveOne(
              tx,
              scope,
              await this.findReview(tx, scope, id),
              { stage: body.reviews[index].stage, reason: body.reason },
            ),
          );
        return results;
      },
      60000,
    );
  }
  closeRequest(
    actor: Actor,
    id: string,
    action: 'REJECT' | 'WITHDRAW',
    body: StageBody,
  ) {
    return this.access.run(
      actor,
      action === 'REJECT' ? 'attendance.approve' : 'attendance.manage',
      true,
      async (tx, scope) => {
        check(isRecord(body), 'Review decision required');
        const review = await this.findReview(tx, scope, id),
          employee = await scope.person(tx, review.employeeId);
        check(
          canAdvance(
            review.status,
            review.stageIndex,
            body.stage,
            review.stageCount,
          ),
          'Review stage changed',
        );
        if (action === 'WITHDRAW') {
          if (review.createdBy !== actor.userId)
            throw new ForbiddenException(
              'Only the submitter can withdraw this review',
            );
        } else if (!(await this.routing(tx, scope, employee, review)).canReview)
          throw new ForbiddenException(
            'Independent configured stage approver required',
          );
        const reason = label(body.reason, 500);
        const updated = await tx.attendanceMonthReview.update({
          where: { id: review.id },
          data: { status: action === 'REJECT' ? 'REJECTED' : 'WITHDRAWN' },
        });
        await this.decision(
          tx,
          actor,
          review.id,
          review.decisions.length + 1,
          review.stageIndex,
          action,
          reason,
        );
        return updated;
      },
    );
  }
  lock(actor: Actor, id: string, reason: unknown) {
    return this.access.run(
      actor,
      'attendance.lock',
      true,
      async (tx, scope) => {
        const review = await this.findReview(tx, scope, id),
          employee = await scope.person(tx, review.employeeId);
        check(
          review.status === 'APPROVED' && review.snapshot,
          'Approved snapshot required',
        );
        if (await scope.ownsEmployee(tx, employee))
          throw new ForbiddenException('Cannot lock your own attendance');
        await this.assertCurrent(tx, scope, employee, review);
        const updated = await tx.attendanceMonthReview.update({
          where: { id: review.id },
          data: {
            status: 'LOCKED',
            lockedBy: actor.userId,
            lockedAt: new Date(),
          },
        });
        await this.decision(
          tx,
          actor,
          review.id,
          review.decisions.length + 1,
          review.stageIndex,
          'LOCK',
          label(reason ?? 'Locked approved attendance', 500),
        );
        return { ...updated, snapshotId: review.snapshot.id };
      },
      30000,
    );
  }
  reopen(actor: Actor, id: string, reason: unknown) {
    return this.access.run(
      actor,
      'attendance.reopen',
      true,
      async (tx, scope) => {
        const review = await this.findReview(tx, scope, id),
          employee = await scope.person(tx, review.employeeId);
        check(
          ['APPROVED', 'LOCKED'].includes(review.status) && review.snapshot,
          'Approved or locked attendance required',
        );
        if (await scope.ownsEmployee(tx, employee))
          throw new ForbiddenException('Cannot reopen your own attendance');
        if (review.snapshot.payrollUsages.length)
          throw new ConflictException(
            'Attendance is linked to finalized payroll',
          );
        const why = label(reason, 500);
        const payrollPeriod = await tx.payrollPeriod.findFirst({
          where: {
            tenantId: actor.tenantId,
            month: iso(review.monthStart).slice(0, 7),
          },
        });
        if (payrollPeriod)
          await invalidatePayrollReviews(
            tx,
            actor,
            payrollPeriod.id,
            employee.id,
            'Attendance snapshot reopened',
          );
        const updated = await tx.attendanceMonthReview.update({
          where: { id: review.id },
          data: {
            status: 'REOPENED',
            reopenedBy: actor.userId,
            reopenedAt: new Date(),
          },
        });
        await this.decision(
          tx,
          actor,
          review.id,
          review.decisions.length + 1,
          review.stageIndex,
          'REOPEN',
          why,
        );
        return updated;
      },
    );
  }
  /** Called by future payroll finalization in the same tenant transaction. No HTTP payroll endpoint. */
  async linkFinalizedPayroll(
    tx: Tx,
    actor: Actor,
    snapshotId: string,
    payrollReference: string,
  ) {
    await serialize(tx, actor.tenantId);
    const reference = label(payrollReference, 200);
    const snapshot = await tx.attendanceSnapshot.findFirst({
      where: {
        tenantId: actor.tenantId,
        id: uuid(snapshotId),
        review: { status: 'LOCKED' },
      },
    });
    check(
      snapshot,
      'Payroll finalization requires a locked attendance snapshot',
    );
    const existing = await tx.attendancePayrollUsage.findFirst({
      where: {
        tenantId: actor.tenantId,
        snapshotId: snapshot.id,
        payrollReference: reference,
      },
    });
    if (existing) return existing;
    const usage = await tx.attendancePayrollUsage.create({
      data: {
        tenantId: actor.tenantId,
        snapshotId: snapshot.id,
        payrollReference: reference,
        linkedBy: actor.userId,
      },
    });
    await this.audit(
      tx,
      actor,
      'payroll.finalized_link',
      'attendance_month_review',
      snapshot.reviewId,
      json({ snapshotId: snapshot.id, payrollReference: reference }),
    );
    return usage;
  }
}
