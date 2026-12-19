import { captureOutputContext } from '../payroll-outputs/output-context.js';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import {
  Prisma,
  type Employee,
  type PayrollReview,
  type PayrollDraft,
  type PayrollPeriod,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import {
  Access,
  check,
  uuid,
  type Actor,
  type Scope,
  type Tx,
} from '../people/access.js';
import { label } from '../people/leave.math.js';
import {
  directory,
  resolveApprovalStage,
  type ApprovalStage,
} from '../people/workflow.js';
import {
  attendanceDigest,
  monthRange,
  approvalExclusions,
  canAdvance,
} from '../attendance/attendance-review.math.js';
import { AttendanceReviewService } from '../attendance/attendance-review.service.js';
import {
  reversalData,
  payrollReviewFingerprint,
} from './payroll-review-math.js';
import { PayrollService } from './payroll.service.js';
import {
  assertPayrollOpen,
  recordPayrollDecision,
  invalidatePayrollReviews,
  invalidatePayrollFromMonth,
} from './payroll-review-state.js';
type Body = Record<string, unknown>;
const permission = 'tenant.payroll.approve';
const id = (v: unknown) => uuid(label(v, 64));
const json = (v: unknown): Prisma.InputJsonValue =>
  JSON.parse(JSON.stringify(v));
@Injectable()
export class PayrollReviewService {
  constructor(
    private access: Access,
    private payroll: PayrollService,
    private attendance: AttendanceReviewService,
  ) {}
  private async audit(
    tx: Tx,
    a: Actor,
    action: string,
    targetId: string,
    reason: string,
  ) {
    await tx.tenantAuditEvent.create({
      data: {
        tenantId: a.tenantId,
        actorUserId: a.userId,
        actorMembershipId: a.membershipId,
        platformActorId: a.companyPermissions ? a.userId : null,
        action: 'payroll.' + action,
        targetType: 'payroll',
        targetId,
        metadata: { reason },
      },
    });
  }
  workflows(a: Actor, b?: Body) {
    return this.access.run(
      a,
      b ? 'payroll.configure' : 'payroll.read',
      !!b,
      async (tx, s) => {
        const options = (await directory(tx, s, permission)).options;
        const rows = await tx.payrollWorkflow.findMany({
          where: { tenantId: s.tenantId },
          orderBy: { version: 'desc' },
        });
        if (!b) return { rows, options };
        check(!s.branches, 'Company-wide permission required');
        const { month } = monthRange(b.effectiveMonth);
        check(
          !rows[0] || month >= rows[0].effectiveMonth,
          'Workflow effective month cannot precede the previous version',
        );
        check(
          Array.isArray(b.stages) &&
            b.stages.length >= 1 &&
            b.stages.length <= 5,
          'Select 1–5 approval stages',
        );
        const stages = b.stages.map((v: unknown) => {
          check(v && typeof v === 'object', 'Invalid stage');
          const stage = v as Body,
            primary = label(stage.primary, 256),
            fallback = label(stage.fallback ?? '', 256, true);
          check(
            options.some((o) => o.id === primary) &&
              (!fallback || options.some((o) => o.id === fallback)) &&
              primary !== fallback,
            'Invalid approver selection',
          );
          return { primary, fallback };
        });
        const row = await tx.payrollWorkflow.create({
          data: {
            tenantId: s.tenantId,
            version: (rows[0]?.version ?? 0) + 1,
            effectiveMonth: month,
            stages: json(stages),
            createdBy: a.userId,
          },
        });
        await invalidatePayrollFromMonth(
          tx,
          a,
          month,
          'Effective payroll approval workflow changed',
        );
        await this.audit(
          tx,
          a,
          'workflow.create',
          row.id,
          'Payroll approval workflow version',
        );
        return row;
      },
    );
  }
  private async period(tx: Tx, s: Scope, v: unknown) {
    const p = await tx.payrollPeriod.findFirst({
      where: { tenantId: s.tenantId, id: id(v) },
    });
    check(p, 'Unknown period');
    return p;
  }
  private async review(tx: Tx, s: Scope, v: unknown) {
    const row = await tx.payrollReview.findFirst({
      where: { tenantId: s.tenantId, id: id(v) },
    });
    check(row, 'Unknown review');
    const employee = await s.person(tx, row.employeeId);
    return { row, employee };
  }
  private async draft(tx: Tx, s: Scope, v: unknown) {
    const row = await tx.payrollDraft.findFirst({
      where: { tenantId: s.tenantId, id: id(v) },
    });
    check(row, 'Unknown draft');
    return row;
  }
  private async latest(
    tx: Tx,
    tenantId: string,
    periodId: string,
    employeeId: string,
  ) {
    return tx.payrollDraft.findFirst({
      where: { tenantId, periodId, employeeId },
      orderBy: { revision: 'desc' },
    });
  }
  private async evidence(
    tx: Tx,
    s: Scope,
    p: PayrollPeriod,
    e: Employee,
    draft: PayrollDraft,
  ) {
    const data = await this.payroll.calculate(tx, s, p, e);
    check(
      draft.digest === attendanceDigest(data),
      'Payroll inputs changed; recalculate draft',
    );
    // Keep the Phase 5 digest compatible with existing drafts, and bind review to employee and statutory applicability as well.
    return payrollReviewFingerprint({
      draftId: draft.id,
      data,
      branchId: e.branchId,
      joiningDate: e.joiningDate,
      lastWorkingDate: e.lastWorkingDate,
      requiredCodes: p.requiredCodes,
      statutoryAssessment: p.reason,
    });
  }
  private async route(
    tx: Tx,
    s: Scope,
    e: Employee,
    row: PayrollReview,
    draft: PayrollDraft,
  ) {
    const workflow = await tx.payrollWorkflow.findFirstOrThrow({
      where: { tenantId: s.tenantId, id: row.workflowId },
    });
    const stages = workflow.stages as ApprovalStage[],
      decisions = await tx.payrollDecision.findMany({
        where: { tenantId: s.tenantId, reviewId: row.id },
        orderBy: { sequence: 'asc' },
      });
    const excluded = approvalExclusions(row, decisions);
    const d = await directory(tx, s, permission);
    d.users = d.users.filter(
      (u) => u.userId !== draft.createdBy && !excluded.users.includes(u.userId),
    );
    const stage = stages[row.stageIndex];
    const route = stage
      ? resolveApprovalStage(d, e, excluded.actors, stage, permission)
      : null;
    const independent =
      !(await s.ownsEmployee(tx, e)) &&
      draft.createdBy !== s.actor.userId &&
      !excluded.users.includes(s.actor.userId);
    return {
      stages,
      decisions,
      assigned: route?.assigned.map((u) => ({ id: u.id, name: u.name })) ?? [],
      available: !!route && (route.assigned.length > 0 || route.adminRoute),
      allowed: independent && !!route?.canReview(s),
      independent,
      canFinalize:
        !(await s.ownsEmployee(tx, e)) &&
        draft.createdBy !== s.actor.userId &&
        row.createdBy !== s.actor.userId,
    };
  }
  private async stale(
    tx: Tx,
    s: Scope,
    row: PayrollReview,
    e: Employee,
    draft: PayrollDraft,
  ) {
    try {
      const p = await this.period(tx, s, row.periodId),
        latest = await this.latest(tx, s.tenantId, p.id, e.id);
      check(latest?.id === draft.id, 'A newer payroll draft exists');
      const workflow = await tx.payrollWorkflow.findFirst({
        where: { tenantId: s.tenantId, effectiveMonth: { lte: p.month } },
        orderBy: [{ effectiveMonth: 'desc' }, { version: 'desc' }],
      });
      check(workflow?.id === row.workflowId, 'Approval workflow changed');
      check(
        row.digest === (await this.evidence(tx, s, p, e, draft)),
        'Payroll inputs changed; submit for new approval',
      );
      return null;
    } catch (error) {
      if (!(error instanceof BadRequestException)) throw error;
      return error.message;
    }
  }
  submit(a: Actor, b: Body) {
    return this.access.run(
      a,
      'payroll.process',
      true,
      async (tx, s) => {
        const draft = await this.draft(tx, s, b.draftId),
          e = await s.person(tx, draft.employeeId),
          p = await this.period(tx, s, draft.periodId);
        await assertPayrollOpen(tx, s.tenantId, p.id, e.id);
        check(
          (await this.latest(tx, s.tenantId, p.id, e.id))?.id === draft.id,
          'Select latest draft',
        );
        const digest = await this.evidence(tx, s, p, e, draft);
        const previous = await tx.payrollReview.findFirst({
          where: { tenantId: s.tenantId, periodId: p.id, employeeId: e.id },
          orderBy: { version: 'desc' },
        });
        if (previous && ['SUBMITTED', 'APPROVED'].includes(previous.status)) {
          check(
            !!(await this.stale(
              tx,
              s,
              previous,
              e,
              await this.draft(tx, s, previous.draftId),
            )),
            'An active review already exists',
          );
          await invalidatePayrollReviews(
            tx,
            a,
            p.id,
            e.id,
            'Review evidence changed',
          );
        }
        const workflow = await tx.payrollWorkflow.findFirst({
          where: { tenantId: s.tenantId, effectiveMonth: { lte: p.month } },
          orderBy: [{ effectiveMonth: 'desc' }, { version: 'desc' }],
        });
        check(workflow, 'Configure an effective approval workflow');
        const row = await tx.payrollReview.create({
          data: {
            tenantId: s.tenantId,
            periodId: p.id,
            employeeId: e.id,
            draftId: draft.id,
            workflowId: workflow.id,
            version: (previous?.version ?? 0) + 1,
            digest,
            createdBy: a.userId,
            createdActorId: a.actorId,
          },
        });
        check(
          (await this.route(tx, s, e, row, draft)).available,
          'No independent approver available for first stage',
        );
        await recordPayrollDecision(
          tx,
          a,
          row,
          'SUBMIT',
          label(b.reason ?? 'Submitted payroll for review', 500),
        );
        return row;
      },
      30000,
    );
  }
  list(a: Actor, periodId: string) {
    return this.access.run(a, 'payroll.read', false, async (tx, s) => {
      const p = await this.period(tx, s, periodId),
        employees = await tx.employee.findMany({
          where: s.people,
          select: { id: true },
        });
      const where = {
        tenantId: s.tenantId,
        periodId: p.id,
        employeeId: { in: employees.map((e) => e.id) },
      };
      const reviews = await tx.payrollReview.findMany({
        where,
        orderBy: { version: 'desc' },
      });
      const finalized = await tx.finalizedPayroll.findMany({
        where,
        select: {
          id: true,
          employeeId: true,
          reviewId: true,
          finalizedAt: true,
          finalizedBy: true,
        },
      });
      const reversals = await tx.payrollReversal.findMany({
        where: {
          tenantId: s.tenantId,
          finalizedId: { in: finalized.map((f) => f.id) },
        },
        orderBy: { createdAt: 'desc' },
      });
      return {
        reviews,
        finalized,
        reversals,
        locked: !!(await tx.payrollPeriodLock.findFirst({
          where: { tenantId: s.tenantId, periodId: p.id },
        })),
      };
    });
  }
  detail(a: Actor, v: string) {
    return this.access.run(
      a,
      'payroll.read',
      false,
      async (tx, s) => {
        const { row, employee } = await this.review(tx, s, v),
          draft = await this.draft(tx, s, row.draftId),
          route = await this.route(tx, s, employee, row, draft);
        const finalized = await tx.finalizedPayroll.findFirst({
          where: { tenantId: s.tenantId, reviewId: row.id },
        });
        const period = await this.period(tx, s, row.periodId);
        const exception = ['SUBMITTED', 'APPROVED'].includes(row.status)
          ? await this.stale(tx, s, row, employee, draft)
          : null;
        return {
          review: row,
          statutoryAssessment: {
            requiredCodes: period.requiredCodes,
            reason: period.reason,
            status: period.statutoryReview,
          },
          draft,
          decisions: route.decisions,
          stages: route.stages,
          assigned: route.assigned,
          canApprove: row.status === 'SUBMITTED' && route.allowed && !exception,
          exception,
          finalized,
          canFinalize:
            row.status === 'APPROVED' && route.canFinalize && !exception,
          canWithdraw:
            ['SUBMITTED', 'APPROVED'].includes(row.status) &&
            row.createdBy === a.userId,
        };
      },
      30000,
    );
  }
  batch(a: Actor, b: Body, finalize = false) {
    return this.access.run(
      a,
      finalize ? 'payroll.finalize' : 'payroll.approve',
      true,
      async (tx, s) => {
        check(
          Array.isArray(b.reviews) &&
            b.reviews.length >= 1 &&
            b.reviews.length <= 20,
          'Select 1–20 reviews',
        );
        const ids = b.reviews.map((v: unknown) => {
          check(
            v && typeof v === 'object' && !Array.isArray(v),
            'Invalid review selection',
          );
          return id((v as Body).id);
        });
        check(new Set(ids).size === ids.length, 'Duplicate selection');
        const prepared = [],
          exceptions = [];
        for (const [i, v] of ids.entries()) {
          const { row, employee } = await this.review(tx, s, v),
            draft = await this.draft(tx, s, row.draftId),
            route = await this.route(tx, s, employee, row, draft);
          await assertPayrollOpen(tx, s.tenantId, row.periodId, row.employeeId);
          if (finalize) {
            check(
              row.status === 'APPROVED' &&
                row.stageIndex === route.stages.length,
              'Complete all approval stages first',
            );
            if (!route.canFinalize)
              throw new ForbiddenException('Independent finalizer required');
          } else {
            check(
              canAdvance(
                row.status,
                row.stageIndex,
                b.reviews[i].stage,
                route.stages.length,
              ),
              'Approval stage changed',
            );
            if (!route.allowed)
              throw new ForbiddenException(
                'Independent configured approver required',
              );
          }
          const exception = await this.stale(tx, s, row, employee, draft);
          if (exception) {
            exceptions.push({ id: row.id, exception });
            await invalidatePayrollReviews(
              tx,
              a,
              row.periodId,
              row.employeeId,
              exception,
            );
          }
          prepared.push({ row, draft, route });
        }
        if (exceptions.length) return { status: 'INVALIDATED', exceptions };
        const reason = label(
            b.reason ?? (finalize ? 'Finalized payroll' : 'Approved payroll'),
            500,
          ),
          results = [];
        for (const { row, draft, route } of prepared) {
          if (finalize) {
            const finalId = randomUUID();
            await this.attendance.linkFinalizedPayroll(
              tx,
              a,
              draft.snapshotId,
              finalId,
            );
            // Immutable snapshot includes the exact reviewed data and complete approval history.
            const finalized = await tx.finalizedPayroll.create({
              data: {
                id: finalId,
                tenantId: s.tenantId,
                periodId: row.periodId,
                employeeId: row.employeeId,
                reviewId: row.id,
                draftId: draft.id,
                snapshotId: draft.snapshotId,
                data: json(draft.data),
                digest: draft.digest,
                approvalHistory: json(route.decisions),
                finalizedBy: a.userId,
              },
            });
            await captureOutputContext(tx, a, finalized, 'FINALIZATION');
            await tx.payrollReview.update({
              where: { id: row.id },
              data: { status: 'FINALIZED' },
            });
            await recordPayrollDecision(tx, a, row, 'FINALIZE', reason);
            results.push(finalized);
          } else {
            const next = row.stageIndex + 1,
              last = next === route.stages.length;
            const updated = await tx.payrollReview.update({
              where: { id: row.id },
              data: {
                stageIndex: next,
                status: last ? 'APPROVED' : 'SUBMITTED',
              },
            });
            await recordPayrollDecision(
              tx,
              a,
              row,
              last ? 'APPROVE' : 'APPROVE_STAGE',
              reason,
            );
            if (!last) {
              const employee = await s.person(tx, row.employeeId);
              check(
                (await this.route(tx, s, employee, updated, draft)).available,
                'No independent approver available for next stage',
              );
            }
            results.push(updated);
          }
        }
        return { status: finalize ? 'FINALIZED' : 'APPROVED', results };
      },
      120000,
    );
  }
  reject(a: Actor, v: string, b: Body) {
    return this.access.run(a, 'payroll.approve', true, async (tx, s) => {
      const { row, employee } = await this.review(tx, s, v),
        draft = await this.draft(tx, s, row.draftId),
        route = await this.route(tx, s, employee, row, draft);
      check(
        row.status === 'SUBMITTED' && row.stageIndex === b.stage,
        'Review stage changed',
      );
      if (!route.allowed)
        throw new ForbiddenException(
          'Independent configured reviewer required',
        );
      const updated = await tx.payrollReview.update({
        where: { id: row.id },
        data: { status: 'REJECTED' },
      });
      await recordPayrollDecision(tx, a, row, 'REJECT', label(b.reason, 500));
      return updated;
    });
  }
  withdraw(a: Actor, v: string, b: Body) {
    return this.access.run(a, 'payroll.process', true, async (tx, s) => {
      const { row } = await this.review(tx, s, v);
      check(
        ['SUBMITTED', 'APPROVED'].includes(row.status),
        'Active review required',
      );
      if (row.createdBy !== a.userId)
        throw new ForbiddenException(
          'Only the submitter can withdraw the review',
        );
      await invalidatePayrollReviews(
        tx,
        a,
        row.periodId,
        row.employeeId,
        label(b.reason, 500),
      );
      return { status: 'INVALIDATED' };
    });
  }
  lockPeriod(a: Actor, b: Body) {
    return this.access.run(a, 'payroll.finalize', true, async (tx, s) => {
      check(!s.branches, 'Company-wide permission required');
      const p = await this.period(tx, s, b.periodId),
        r = monthRange(p.month);
      const employees = await tx.employee.findMany({
        where: {
          tenantId: s.tenantId,
          joiningDate: { lte: r.end },
          OR: [
            { lastWorkingDate: null },
            { lastWorkingDate: { gte: r.start } },
          ],
        },
        select: { id: true },
      });
      check(
        employees.length &&
          (await tx.finalizedPayroll.count({
            where: {
              tenantId: s.tenantId,
              periodId: p.id,
              employeeId: { in: employees.map((e) => e.id) },
            },
          })) === employees.length,
        'Finalize every eligible employee before closing the period',
      );
      const row = await tx.payrollPeriodLock.create({
        data: { tenantId: s.tenantId, periodId: p.id, createdBy: a.userId },
      });
      await this.audit(tx, a, 'period.lock', p.id, label(b.reason, 500));
      return row;
    });
  }
  reverse(a: Actor, b: Body) {
    return this.access.run(a, 'payroll.reverse', true, async (tx, s) => {
      const f = await tx.finalizedPayroll.findFirst({
        where: { tenantId: s.tenantId, id: id(b.finalizedId) },
      });
      check(f, 'Unknown finalized payroll');
      await s.person(tx, f.employeeId);
      const row = await tx.payrollReversal.create({
        data: {
          tenantId: s.tenantId,
          finalizedId: f.id,
          createdBy: a.userId,
          reason: label(b.reason, 500),
        },
      });
      await this.audit(tx, a, 'reversal.request', row.id, row.reason);
      return row;
    });
  }
  decideReversal(a: Actor, v: string, b: Body, approve: boolean) {
    return this.access.run(
      a,
      'payroll.review_reversal',
      true,
      async (tx, s) => {
        const row = await tx.payrollReversal.findFirst({
          where: { tenantId: s.tenantId, id: id(v) },
        });
        check(row && row.status === 'PENDING', 'Pending reversal required');
        const f = await tx.finalizedPayroll.findFirstOrThrow({
            where: { tenantId: s.tenantId, id: row.finalizedId },
          }),
          e = await s.person(tx, f.employeeId);
        if (row.createdBy === a.userId || (await s.ownsEmployee(tx, e)))
          throw new ForbiddenException(
            'Independent reversal reviewer required',
          );
        const updated = await tx.payrollReversal.update({
          where: { id: row.id },
          data: {
            status: approve ? 'APPROVED' : 'REJECTED',
            reviewedBy: a.userId,
            reviewedAt: new Date(),
            ...(approve
              ? { reversalData: json(reversalData(f.data, f.digest)) }
              : {}),
          },
        });
        await this.audit(
          tx,
          a,
          approve ? 'reversal.approve' : 'reversal.reject',
          row.id,
          label(b.reason, 500),
        );
        return updated;
      },
    );
  }
}
