import { describe, expect, it } from 'vitest';
import {
  approvalExclusions,
  attendanceDigest,
  canAdvance,
  eligibleDates,
  monthRange,
  sameAttendance,
} from './attendance-review.math.js';

describe('attendance review evidence and lifecycle', () => {
  it('hashes serialized evidence consistently and detects changed revisions', () => {
    const date = new Date('2026-12-01T00:00:00Z');
    expect(
      sameAttendance(
        { date, revision: 1 },
        { revision: 1, date: date.toISOString() },
      ),
    ).toBe(true);
    expect(attendanceDigest({ date, revision: 1 })).not.toBe(
      attendanceDigest({ date, revision: 2 }),
    );
    expect(sameAttendance([1, 2], [2, 1])).toBe(false);
  });
  it('includes the last employment date and leap day', () => {
    const period = monthRange('2024-02');
    expect(period.days).toHaveLength(29);
    expect(
      eligibleDates(period, {
        joiningDate: new Date('2024-02-28'),
        lastWorkingDate: new Date('2024-02-29'),
      }),
    ).toEqual(period.days.slice(-2));
    expect(() => monthRange('2026-13')).toThrow();
  });
  it('excludes the submitter and previous approvers by membership and user', () => {
    expect(
      approvalExclusions({ createdActorId: 'submitter', createdBy: 'user1' }, [
        { action: 'SUBMIT', actorId: 'submitter', actorUserId: 'user1' },
        { action: 'APPROVE_STAGE', actorId: 'reviewer', actorUserId: 'user2' },
      ]),
    ).toEqual({ actors: ['submitter', 'reviewer'], users: ['user1', 'user2'] });
  });
  it('rejects stale, exhausted and closed approval stages', () => {
    expect(canAdvance('SUBMITTED', 0, 0, 2)).toBe(true);
    expect(canAdvance('SUBMITTED', 1, 0, 2)).toBe(false);
    expect(canAdvance('SUBMITTED', 2, 2, 2)).toBe(false);
    expect(canAdvance('LOCKED', 0, 0, 2)).toBe(false);
  });
});
