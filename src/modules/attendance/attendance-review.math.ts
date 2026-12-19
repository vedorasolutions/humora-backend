import { createHash } from 'node:crypto';
import { check } from '../people/access.js';
import { day, dayMs, iso } from './attendance-math.js';

export function monthRange(value: unknown) {
  check(
    typeof value === 'string' && /^\d{4}-\d{2}$/.test(value),
    'Select month YYYY-MM',
  );
  const start = day(value + '-01');
  const end = new Date(
    Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0),
  );
  return {
    start,
    end,
    days: Array.from(
      { length: (+end - +start) / dayMs + 1 },
      (_, i) => new Date(+start + i * dayMs),
    ),
    month: iso(start).slice(0, 7),
  };
}
function canonical(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => [k, canonical(v)]),
    );
  return value;
}
export function attendanceDigest(value: unknown) {
  return createHash('sha256')
    .update(JSON.stringify(canonical(value)))
    .digest('hex');
}
export function sameAttendance(left: unknown, right: unknown) {
  return attendanceDigest(left) === attendanceDigest(right);
}
export function eligibleDates(
  period: ReturnType<typeof monthRange>,
  employee: { joiningDate: Date; lastWorkingDate: Date | null },
) {
  return period.days.filter(
    (d) =>
      d >= employee.joiningDate &&
      (!employee.lastWorkingDate || d <= employee.lastWorkingDate),
  );
}
export function approvalExclusions(
  review: { createdActorId: string; createdBy: string },
  decisions: { action: string; actorId: string; actorUserId: string }[],
) {
  const approved = decisions.filter(
    (d) => d.action === 'APPROVE_STAGE' || d.action === 'APPROVE',
  );
  return {
    actors: [review.createdActorId, ...approved.map((d) => d.actorId)],
    users: [review.createdBy, ...approved.map((d) => d.actorUserId)],
  };
}
export function canAdvance(
  status: string,
  index: number,
  expected: number,
  count: number,
) {
  return (
    status === 'SUBMITTED' &&
    Number.isInteger(expected) &&
    index === expected &&
    index >= 0 &&
    index < count
  );
}
