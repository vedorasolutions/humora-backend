import type {
  FormulaCode,
  PolicyConfig,
} from '../src/modules/attendance/attendance-math.js';
export const attendanceConfig: PolicyConfig = {
  fullDayMinutes: 420,
  halfDayMinutes: 210,
  scheduledBreakMinutes: 60,
  breakMode: 'PUNCHED',
  lateGraceMinutes: 15,
  earlyGraceMinutes: 15,
  overtimeThresholdMinutes: 480,
  allowedLateCount: 2,
  overtimeOnWorkDays: true,
  overtimeOnOffDays: true,
  paidHoliday: true,
  paidWeeklyOff: true,
  punchBeforeMinutes: 120,
  punchAfterMinutes: 120,
};
export const attendanceCases: Record<
  FormulaCode,
  { inputs: Record<string, unknown>; expected: string }
> = {
  'ATT-001': {
    inputs: { SHIFT_START: '0', SHIFT_END: '480' },
    expected: '480.00',
  },
  'ATT-002': {
    inputs: { SHIFT_DURATION: '480', SCHEDULED_BREAK: '60' },
    expected: '420.00',
  },
  'ATT-003': {
    inputs: { VALID_IN_OUT_INTERVALS: ['240', '240'] },
    expected: '480.00',
  },
  'ATT-004': {
    inputs: {
      GROSS_WORKED_MINUTES: '480',
      UNPAID_BREAK_WITHIN_INTERVALS: '60',
    },
    expected: '420.00',
  },
  'ATT-005': { inputs: { NET_WORKED_MINUTES: '420' }, expected: '7.00' },
  'ATT-006': {
    inputs: { FIRST_IN: '30', SHIFT_START: '0' },
    expected: '15.00',
  },
  'ATT-007': {
    inputs: { SHIFT_END: '480', LAST_OUT: '450' },
    expected: '15.00',
  },
  'ATT-008': {
    inputs: { STANDARD_MINUTES: '420', NET_WORKED_MINUTES: '400' },
    expected: '20.00',
  },
  'ATT-009': { inputs: { NET_WORKED_MINUTES: '540' }, expected: '60.00' },
  'ATT-011': {
    inputs: { PRESENT_DAY_EQUIVALENTS: '2', ELIGIBLE_WORKING_DAYS: '4' },
    expected: '50.00',
  },
  'ATT-012': {
    inputs: { LATE_COUNT: '4', ALLOWED_LATE_COUNT: '2' },
    expected: '2.00',
  },
  'ATT-014': {
    inputs: { EARLY_DEPARTURE_EVENTS: ['1', '2', '2'] },
    expected: '2.00',
  },
  'MAT-001': { inputs: { DAYS_IN_MONTH: '31' }, expected: '31.00' },
  'MAT-002': {
    inputs: { SCHEDULED_WORKING_DATES: ['1', '2', '2'] },
    expected: '2.00',
  },
  'MAT-003': { inputs: { FULL_PRESENT_DAYS: ['1', '2'] }, expected: '2.00' },
  'MAT-004': { inputs: { HALF_PRESENT_DAYS: ['1', '2'] }, expected: '2.00' },
  'MAT-005': {
    inputs: { FULL_PRESENT_DAYS: '2', HALF_PRESENT_DAYS: '2' },
    expected: '3.00',
  },
  'MAT-006': {
    inputs: { PAID_LEAVE_DAY_FRACTIONS: ['0.5', '1'] },
    expected: '1.50',
  },
  'MAT-007': {
    inputs: { UNPAID_LEAVE_DAY_FRACTIONS: ['0.5', '1'] },
    expected: '1.50',
  },
  'MAT-008': {
    inputs: { ABSENT_DAY_FRACTIONS: ['0.5', '1'] },
    expected: '1.50',
  },
  'MAT-009': {
    inputs: { ELIGIBLE_HOLIDAY_DATES: ['1', '2'] },
    expected: '2.00',
  },
  'MAT-010': {
    inputs: { ELIGIBLE_WEEKLY_OFF_DATES: ['1', '2'] },
    expected: '2.00',
  },
  'MAT-011': {
    inputs: { ELIGIBLE_PAID_OFF_DATES: ['1', '1', '2'] },
    expected: '2.00',
  },
  'MAT-015': {
    inputs: { LATE_ARRIVAL_EVENTS: ['1', '2', '2'] },
    expected: '2.00',
  },
  'MAT-016': {
    inputs: { UNRESOLVED_ATTENDANCE_DATES: ['1', '2'] },
    expected: '2.00',
  },
};
