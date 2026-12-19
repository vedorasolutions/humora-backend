import { ConflictException } from '@nestjs/common';
import type { Tx } from '../people/access.js';

/** Use inside the serialized tenant transaction shared by attendance and leave. */
export async function assertAttendanceOpen(
  tx: Tx,
  tenantId: string,
  employeeId: string,
  from: Date,
  to?: Date,
) {
  const review = await tx.attendanceMonthReview.findFirst({
    where: {
      tenantId,
      employeeId,
      status: { in: ['APPROVED', 'LOCKED'] },
      monthEnd: { gte: from },
      ...(to ? { monthStart: { lte: to } } : {}),
    },
    select: { monthStart: true, status: true },
  });
  if (review)
    throw new ConflictException(
      'Attendance period ' +
        review.monthStart.toISOString().slice(0, 7) +
        ' is ' +
        review.status.toLowerCase() +
        '. Controlled reopening is required.',
    );
}
