import type { Actor, Tx } from '../people/access.js';
import { check } from '../people/access.js';
import type { PayrollReview } from '@prisma/client';

export async function assertPayrollOpen(
  tx: Tx,
  tenantId: string,
  periodId: string,
  employeeId: string,
) {
  check(
    !(await tx.finalizedPayroll.findFirst({
      where: { tenantId, periodId, employeeId },
      select: { id: true },
    })) &&
      !(await tx.payrollPeriodLock.findFirst({
        where: { tenantId, periodId },
        select: { id: true },
      })),
    'Finalized payroll is locked',
  );
}
export async function recordPayrollDecision(
  tx: Tx,
  actor: Actor,
  review: PayrollReview,
  action: string,
  reason: string,
) {
  const previous = await tx.payrollDecision.findFirst({
    where: { tenantId: actor.tenantId, reviewId: review.id },
    orderBy: { sequence: 'desc' },
  });
  await tx.payrollDecision.create({
    data: {
      tenantId: actor.tenantId,
      reviewId: review.id,
      sequence: (previous?.sequence ?? 0) + 1,
      stageIndex: review.stageIndex,
      action,
      actorId: actor.actorId,
      actorUserId: actor.userId,
      reason,
    },
  });
  await tx.tenantAuditEvent.create({
    data: {
      tenantId: actor.tenantId,
      actorUserId: actor.userId,
      actorMembershipId: actor.membershipId,
      platformActorId: actor.companyPermissions ? actor.userId : null,
      action: 'payroll.review.' + action.toLowerCase(),
      targetType: 'payroll_review',
      targetId: review.id,
      metadata: { reason, stage: review.stageIndex },
    },
  });
}
export async function invalidatePayrollReviews(
  tx: Tx,
  actor: Actor,
  periodId: string,
  employeeId: string,
  reason: string,
) {
  const reviews = await tx.payrollReview.findMany({
    where: {
      tenantId: actor.tenantId,
      periodId,
      employeeId,
      status: { in: ['SUBMITTED', 'APPROVED'] },
    },
  });
  for (const review of reviews) {
    await tx.payrollReview.update({
      where: { id: review.id },
      data: { status: 'INVALIDATED' },
    });
    await recordPayrollDecision(tx, actor, review, 'INVALIDATE', reason);
  }
}

/** Invalidate affected open reviews within the existing tenant write transaction. */
export async function invalidatePayrollFromMonth(
  tx: Tx,
  actor: Actor,
  month: string,
  reason: string,
  employeeId?: string,
  formulaCode?: string,
) {
  const periods = await tx.payrollPeriod.findMany({
    where: { tenantId: actor.tenantId, month: { gte: month } },
    select: { id: true },
  });
  if (!periods.length) return;
  const reviews = await tx.payrollReview.findMany({
    where: {
      tenantId: actor.tenantId,
      periodId: { in: periods.map((p) => p.id) },
      status: { in: ['SUBMITTED', 'APPROVED'] },
      ...(employeeId ? { employeeId } : {}),
    },
  });
  for (const review of reviews) {
    if (formulaCode) {
      const draft = await tx.payrollDraft.findUniqueOrThrow({
        where: { id: review.draftId },
      });
      const data = draft.data as { trace?: { code: string }[] };
      if (!data.trace?.some((t) => t.code === formulaCode)) continue;
    }
    await invalidatePayrollReviews(
      tx,
      actor,
      review.periodId,
      review.employeeId,
      reason,
    );
  }
}
