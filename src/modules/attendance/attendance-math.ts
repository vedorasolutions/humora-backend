import { Decimal } from '../formulas/engine.js';
import { check, date } from '../people/access.js';

export type InputType = 'decimal' | 'list';
type Input = string | string[];
export type Formula = {
  id: string;
  inputs: Record<string, InputType | 'text'>;
  calculate: (values: Record<string, unknown>) => string;
};
const dailySpecs = {
  'ATT-001': { SHIFT_END: 'decimal', SHIFT_START: 'decimal' },
  'ATT-002': { SHIFT_DURATION: 'decimal', SCHEDULED_BREAK: 'decimal' },
  'ATT-003': { VALID_IN_OUT_INTERVALS: 'list' },
  'ATT-004': {
    GROSS_WORKED_MINUTES: 'decimal',
    UNPAID_BREAK_WITHIN_INTERVALS: 'decimal',
  },
  'ATT-005': { NET_WORKED_MINUTES: 'decimal' },
  'ATT-006': {
    FIRST_IN: 'decimal',
    SHIFT_START: 'decimal',
    LATE_GRACE: 'decimal',
  },
  'ATT-007': {
    SHIFT_END: 'decimal',
    LAST_OUT: 'decimal',
    EARLY_GRACE: 'decimal',
  },
  'ATT-008': { STANDARD_MINUTES: 'decimal', NET_WORKED_MINUTES: 'decimal' },
  'ATT-009': { NET_WORKED_MINUTES: 'decimal', OT_THRESHOLD: 'decimal' },
} as const;
const monthlySpecs = {
  'ATT-011': {
    PRESENT_DAY_EQUIVALENTS: 'decimal',
    ELIGIBLE_WORKING_DAYS: 'decimal',
  },
  'ATT-012': { LATE_COUNT: 'decimal', ALLOWED_LATE_COUNT: 'decimal' },
  'ATT-014': { EARLY_DEPARTURE_EVENTS: 'list' },
  'MAT-001': { DAYS_IN_MONTH: 'decimal' },
  'MAT-002': { SCHEDULED_WORKING_DATES: 'list' },
  'MAT-003': { FULL_PRESENT_DAYS: 'list' },
  'MAT-004': { HALF_PRESENT_DAYS: 'list' },
  'MAT-005': { FULL_PRESENT_DAYS: 'decimal', HALF_PRESENT_DAYS: 'decimal' },
  'MAT-006': { PAID_LEAVE_DAY_FRACTIONS: 'list' },
  'MAT-007': { UNPAID_LEAVE_DAY_FRACTIONS: 'list' },
  'MAT-008': { ABSENT_DAY_FRACTIONS: 'list' },
  'MAT-009': { ELIGIBLE_HOLIDAY_DATES: 'list' },
  'MAT-010': { ELIGIBLE_WEEKLY_OFF_DATES: 'list' },
  'MAT-011': { ELIGIBLE_PAID_OFF_DATES: 'list' },
  'MAT-015': { LATE_ARRIVAL_EVENTS: 'list' },
  'MAT-016': { UNRESOLVED_ATTENDANCE_DATES: 'list' },
} as const;
export const specs = { ...dailySpecs, ...monthlySpecs };
export type FormulaCode = keyof typeof specs;
export type Formulas = Record<FormulaCode, Formula>;
export type WeeklyOffPattern = {
  type:
    'BRANCH' | 'NONE' | 'FIXED' | 'ALTERNATE' | 'WEEK_SPECIFIC' | 'ROTATIONAL';
  days: number[];
  weekNumbers?: number[];
  anchor?: string;
  cycleLength?: number;
  cycleDays?: number[];
};
export type ExceptionRule = {
  type: 'LATE' | 'EARLY';
  markAfterMinutes: number;
  period: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'QUARTERLY';
  thresholds: {
    minMarks: number;
    maxMarks?: number;
    action: 'WARNING' | 'HALF_DAY' | 'REVIEW';
  }[];
};
export type PolicyConfig = {
  fullDayMinutes: number;
  halfDayMinutes: number;
  scheduledBreakMinutes: number;
  breakMode: 'FIXED' | 'PUNCHED' | 'NONE';
  calculationBasis?: 'TOTAL_WORKING_HOURS' | 'FIRST_IN_LAST_OUT';
  minimumMinutes?: number;
  weeklyOffPattern?: WeeklyOffPattern;
  exceptions?: ExceptionRule[];
  overtimeLimits?: {
    minMinutes: number;
    maxMinutes?: number;
    allowHolidayAttendance: boolean;
    allowWeeklyOffAttendance: boolean;
    holidayOvertime: boolean;
    weeklyOffOvertime: boolean;
  };
  shiftStartTime?: string;
  shiftEndTime?: string;
  flexibleStartWindow?: { beforeMinutes: number; afterMinutes: number };
  enabled?: boolean;
  effectiveTo?: string;
  description?: string;
  scope?: {
    branchIds: string[];
    categoryIds: string[];
    departmentIds: string[];
    designationIds: string[];
    gradeIds: string[];
  };
  lateGraceMinutes: number;
  earlyGraceMinutes: number;
  overtimeThresholdMinutes: number;
  allowedLateCount: number;
  overtimeOnWorkDays: boolean;
  overtimeOnOffDays: boolean;
  paidHoliday: boolean;
  paidWeeklyOff: boolean;
  punchBeforeMinutes: number;
  punchAfterMinutes: number;
};
export type ShiftSnapshot = {
  startTime: string;
  endTime: string;
  timeZone: string;
  branchId: string;
  branchName: string;
  shiftName: string;
};
export type Punch = { occurredAt: string; direction: 'IN' | 'OUT' };
export type CalendarEvidence = {
  holiday: boolean;
  weeklyOff: boolean;
  paidLeave: string;
  unpaidLeave: string;
  leaveParts: ('AM' | 'PM')[];
};
export type TraceCall = {
  code: FormulaCode;
  versionId: string;
  inputs: Record<string, Input>;
  output: string;
};
export type DayStatus =
  | 'PENDING'
  | 'PRESENT'
  | 'HALF_DAY'
  | 'ABSENT'
  | 'LEAVE'
  | 'HOLIDAY'
  | 'WEEKLY_OFF';
export type DailyResult = {
  status: DayStatus;
  pendingReason: string | null;
  exceptionMarks?: {
    type: ExceptionRule['type'];
    count: number;
    action?: string;
  }[];
  shiftDuration: string;
  standardMinutes: string;
  grossWorkedMinutes: string | null;
  netWorkedMinutes: string | null;
  workingHours: string | null;
  lateMinutes: string | null;
  earlyMinutes: string | null;
  shortfallMinutes: string | null;
  eligibleOvertimeMinutes: string | null;
  presentFraction: string;
  paidLeaveFraction: string;
  unpaidLeaveFraction: string;
  absentFraction: string;
  explicitAbsent: boolean;
  paidOff: boolean;
  offDayWorked: boolean;
  scheduledWorking: boolean;
  holiday: boolean;
  weeklyOff: boolean;
};
export function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
export function day(value: unknown) {
  check(typeof value === 'string', 'Work date required');
  return date(value);
}
export const iso = (value: Date) => value.toISOString().slice(0, 10);
export const dayMs = 86400000;
export function validatePolicy(value: unknown): PolicyConfig {
  check(isRecord(value), 'Attendance policy configuration required');
  const numeric = {
    fullDayMinutes: [0, 1440],
    halfDayMinutes: [0, 1440],
    scheduledBreakMinutes: [0, 1439],
    lateGraceMinutes: [0, 720],
    earlyGraceMinutes: [0, 720],
    overtimeThresholdMinutes: [0, 1440],
    allowedLateCount: [0, 31],
    punchBeforeMinutes: [0, 720],
    punchAfterMinutes: [0, 720],
  };
  const booleans = [
    'overtimeOnWorkDays',
    'overtimeOnOffDays',
    'paidHoliday',
    'paidWeeklyOff',
  ];
  check(
    Object.keys(value).every(
      (key) =>
        Object.hasOwn(numeric, key) ||
        booleans.includes(key) ||
        [
          'breakMode',
          'calculationBasis',
          'minimumMinutes',
          'shiftStartTime',
          'shiftEndTime',
          'flexibleStartWindow',
          'enabled',
          'effectiveTo',
          'description',
          'scope',
          'weeklyOffPattern',
          'overtimeLimits',
          'exceptions',
        ].includes(key),
    ),
    'Unexpected or missing policy fields',
  );
  for (const [key, [min, max]] of Object.entries(numeric)) {
    const n = value[key];
    check(
      typeof n === 'number' && Number.isInteger(n) && n >= min && n <= max,
      'Invalid policy value: ' + key,
    );
  }
  for (const key of booleans)
    check(typeof value[key] === 'boolean', 'Invalid policy flag: ' + key);
  check(
    ['FIXED', 'PUNCHED', 'NONE'].includes(String(value.breakMode)),
    'Invalid break handling',
  );
  const config = value as PolicyConfig;
  if (config.flexibleStartWindow !== undefined) {
    check(
      isRecord(config.flexibleStartWindow) &&
        Number.isInteger(config.flexibleStartWindow.beforeMinutes) &&
        config.flexibleStartWindow.beforeMinutes >= 0 &&
        config.flexibleStartWindow.beforeMinutes <= 720 &&
        Number.isInteger(config.flexibleStartWindow.afterMinutes) &&
        config.flexibleStartWindow.afterMinutes >= 0 &&
        config.flexibleStartWindow.afterMinutes <= 720,
      'Invalid flexible shift start window',
    );
  }
  check(
    config.fullDayMinutes >= config.halfDayMinutes,
    'Full-day threshold must be at least half-day threshold',
  );
  if (config.calculationBasis !== undefined) {
    check(
      ['TOTAL_WORKING_HOURS', 'FIRST_IN_LAST_OUT'].includes(
        config.calculationBasis,
      ),
      'Invalid calculation basis',
    );
  }
  if (config.minimumMinutes !== undefined) {
    check(
      Number.isInteger(config.minimumMinutes) &&
        config.minimumMinutes > 0 &&
        config.minimumMinutes <= config.halfDayMinutes &&
        config.halfDayMinutes < config.fullDayMinutes,
      'Require 0 < minimum <= half day < full day',
    );
  }
  if (
    config.shiftStartTime !== undefined ||
    config.shiftEndTime !== undefined
  ) {
    check(
      typeof config.shiftStartTime === 'string' &&
        typeof config.shiftEndTime === 'string',
      'Both policy shift clocks are required',
    );
    const duration =
      (clockMinutes(config.shiftEndTime) -
        clockMinutes(config.shiftStartTime) +
        1440) %
      1440;
    check(
      duration > config.scheduledBreakMinutes &&
        config.fullDayMinutes <= duration - config.scheduledBreakMinutes,
      'Invalid policy shift override',
    );
  }
  if (config.enabled !== undefined)
    check(typeof config.enabled === 'boolean', 'Invalid enabled status');
  if (config.effectiveTo !== undefined) day(config.effectiveTo);
  if (config.description !== undefined)
    check(
      typeof config.description === 'string' &&
        config.description.length <= 1000,
      'Invalid description',
    );
  if (config.scope !== undefined) {
    check(
      isRecord(config.scope) && Object.keys(config.scope).length === 5,
      'Invalid policy scope',
    );
    for (const key of [
      'branchIds',
      'categoryIds',
      'departmentIds',
      'designationIds',
      'gradeIds',
    ] as const) {
      const ids = config.scope[key];
      check(
        Array.isArray(ids) &&
          ids.length <= 500 &&
          new Set(ids).size === ids.length &&
          ids.every((id) => typeof id === 'string'),
        'Invalid scope selection',
      );
    }
    check(
      config.scope.branchIds.length && config.scope.categoryIds.length,
      'Select branches and employee categories',
    );
  }
  if (config.weeklyOffPattern !== undefined) {
    const pattern = config.weeklyOffPattern;
    check(
      isRecord(pattern) &&
        [
          'BRANCH',
          'NONE',
          'FIXED',
          'ALTERNATE',
          'WEEK_SPECIFIC',
          'ROTATIONAL',
        ].includes(pattern.type),
      'Invalid weekly off pattern',
    );
    const validDays = (values: unknown, min: number, max: number) =>
      Array.isArray(values) &&
      values.length > 0 &&
      new Set(values).size === values.length &&
      values.every((v) => Number.isInteger(v) && v >= min && v <= max);
    if (['FIXED', 'ALTERNATE', 'WEEK_SPECIFIC'].includes(pattern.type))
      check(validDays(pattern.days, 1, 7), 'Select ISO weekdays');
    if (pattern.type === 'WEEK_SPECIFIC')
      check(validDays(pattern.weekNumbers, 1, 5), 'Select weeks of month');
    if (pattern.type === 'ALTERNATE' || pattern.type === 'ROTATIONAL')
      day(pattern.anchor);
    if (pattern.type === 'ROTATIONAL')
      check(
        Number.isInteger(pattern.cycleLength) &&
          pattern.cycleLength! >= 1 &&
          pattern.cycleLength! <= 366 &&
          validDays(pattern.cycleDays, 1, pattern.cycleLength!),
        'Select valid rotation cycle and off days',
      );
  }
  if (config.overtimeLimits !== undefined) {
    const limits = config.overtimeLimits;
    check(
      isRecord(limits) &&
        Number.isInteger(limits.minMinutes) &&
        limits.minMinutes >= 1 &&
        limits.minMinutes <= 1440,
      'Set a positive overtime minimum',
    );
    check(
      limits.maxMinutes === undefined ||
        (Number.isInteger(limits.maxMinutes) &&
          limits.maxMinutes >= limits.minMinutes &&
          limits.maxMinutes <= 1440),
      'Overtime maximum must cover minimum',
    );
    for (const key of [
      'allowHolidayAttendance',
      'allowWeeklyOffAttendance',
      'holidayOvertime',
      'weeklyOffOvertime',
    ] as const)
      check(typeof limits[key] === 'boolean', 'Invalid overtime day-type flag');
    check(
      !limits.holidayOvertime || limits.allowHolidayAttendance,
      'Holiday overtime requires attendance permission',
    );
    check(
      !limits.weeklyOffOvertime || limits.allowWeeklyOffAttendance,
      'Weekly off overtime requires attendance permission',
    );
  }
  if (config.exceptions !== undefined) {
    check(
      Array.isArray(config.exceptions) &&
        config.exceptions.length <= 2 &&
        new Set(config.exceptions.map((r) => r.type)).size ===
          config.exceptions.length,
      'Configure independent late and early rules',
    );
    for (const rule of config.exceptions) {
      check(
        isRecord(rule) &&
          ['LATE', 'EARLY'].includes(rule.type) &&
          ['DAILY', 'WEEKLY', 'MONTHLY', 'QUARTERLY'].includes(rule.period) &&
          Number.isInteger(rule.markAfterMinutes) &&
          rule.markAfterMinutes >= 1 &&
          rule.markAfterMinutes <= 1440,
        'Invalid exception rule',
      );
      check(
        Array.isArray(rule.thresholds) &&
          rule.thresholds.length > 0 &&
          rule.thresholds.length <= 30,
        'Choose threshold actions',
      );
      const rows = [...rule.thresholds].sort((a, b) => a.minMarks - b.minMarks);
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        check(
          Number.isInteger(row.minMarks) &&
            row.minMarks >= 1 &&
            (row.maxMarks === undefined ||
              (Number.isInteger(row.maxMarks) &&
                row.maxMarks >= row.minMarks)) &&
            ['WARNING', 'HALF_DAY', 'REVIEW'].includes(row.action),
          'Invalid exception threshold',
        );
        if (i > 0)
          check(
            rows[i - 1].maxMarks !== undefined &&
              rows[i - 1].maxMarks! < row.minMarks,
            'Exception thresholds overlap',
          );
      }
    }
  }
  return config;
}
export function weeklyOffFor(
  pattern: WeeklyOffPattern | undefined,
  workDate: Date,
  branchDays: number[],
) {
  const weekday = workDate.getUTCDay() || 7;
  if (!pattern || pattern.type === 'BRANCH')
    return branchDays.includes(weekday);
  if (pattern.type === 'NONE') return false;
  if (pattern.type === 'FIXED') return pattern.days.includes(weekday);
  if (pattern.type === 'WEEK_SPECIFIC')
    return (
      pattern.days.includes(weekday) &&
      pattern.weekNumbers!.includes(Math.ceil(workDate.getUTCDate() / 7))
    );
  const elapsed = Math.floor((+workDate - +day(pattern.anchor)) / dayMs);
  if (pattern.type === 'ALTERNATE')
    return (
      pattern.days.includes(weekday) &&
      ((Math.floor(elapsed / 7) % 2) + 2) % 2 === 0
    );
  const length = pattern.cycleLength!;
  return pattern.cycleDays!.includes(
    (((elapsed % length) + length) % length) + 1,
  );
}
export function policyInputs(config: PolicyConfig): Record<string, string> {
  return {
    LATE_GRACE: String(config.lateGraceMinutes),
    EARLY_GRACE: String(config.earlyGraceMinutes),
    OT_THRESHOLD: String(config.overtimeThresholdMinutes),
    ALLOWED_LATE_COUNT: String(config.allowedLateCount),
  };
}
function clockMinutes(value: string) {
  check(/^([01]\d|2[0-3]):[0-5]\d$/.test(value), 'Invalid shift clock time');
  const [h, m] = value.split(':').map(Number);
  return h * 60 + m;
}
export function validateShift(config: PolicyConfig, shift: ShiftSnapshot) {
  const start = clockMinutes(shift.startTime),
    end = clockMinutes(shift.endTime);
  check(start !== end, 'Shift start and end must differ');
  const minutes = (end - start + 1440) % 1440;
  check(
    config.scheduledBreakMinutes < minutes &&
      config.fullDayMinutes <= minutes - config.scheduledBreakMinutes,
    'Attendance thresholds or break exceed shift obligation',
  );
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: shift.timeZone });
  } catch {
    check(false, 'Invalid shift timezone');
  }
}
// Resolve wall-clock instants with Intl offsets sampled on either side of DST changes.
// For repeated local clock times choose the earlier instant; nonexistent times are rejected.
function localInstant(workDate: string, time: string, timeZone: string) {
  const target = Date.parse(workDate + 'T' + time + ':00Z');
  const format = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  function wall(instant: number) {
    const parts = Object.fromEntries(
      format
        .formatToParts(new Date(instant))
        .filter((p) => p.type !== 'literal')
        .map((p) => [p.type, p.value]),
    );
    return Date.parse(
      parts.year +
        '-' +
        parts.month +
        '-' +
        parts.day +
        'T' +
        parts.hour +
        ':' +
        parts.minute +
        ':' +
        parts.second +
        'Z',
    );
  }
  const offsets = new Set(
    [-36, -12, 0, 12, 36].map((h) => {
      const sample = target + h * 3600000;
      return wall(sample) - sample;
    }),
  );
  const matches = [...offsets]
    .map((offset) => target - offset)
    .filter((instant) => wall(instant) === target)
    .sort((a, b) => a - b);
  check(
    matches.length > 0,
    'Shift clock time does not exist in the assigned timezone',
  );
  return matches[0];
}
export function shiftWindow(workDate: Date, shift: ShiftSnapshot) {
  const overnight = clockMinutes(shift.endTime) < clockMinutes(shift.startTime);
  const start = localInstant(iso(workDate), shift.startTime, shift.timeZone);
  const end = localInstant(
    iso(new Date(+workDate + (overnight ? dayMs : 0))),
    shift.endTime,
    shift.timeZone,
  );
  check(
    end > start && end - start <= 26 * 3600000,
    'Invalid elapsed shift duration',
  );
  return { start, end };
}
export function attendanceWindow(
  workDate: Date,
  shift: ShiftSnapshot,
  config: PolicyConfig,
  punches: Punch[] = [],
) {
  const scheduled = shiftWindow(workDate, shift);
  const flex = config.flexibleStartWindow;
  if (!flex) return scheduled;
  const firstIn = punches
    .filter((punch) => punch.direction === 'IN')
    .map((punch) => Date.parse(punch.occurredAt))
    .sort((a, b) => a - b)[0];
  if (firstIn === undefined) return scheduled;
  check(
    firstIn >= scheduled.start - flex.beforeMinutes * 60000 &&
      firstIn <= scheduled.start + flex.afterMinutes * 60000,
    'First IN punch is outside the flexible shift start window',
  );
  return {
    start: firstIn,
    end: firstIn + (scheduled.end - scheduled.start),
  };
}
export function parsePunch(value: unknown): Punch {
  check(
    isRecord(value) &&
      typeof value.occurredAt === 'string' &&
      typeof value.direction === 'string',
    'Timestamp and punch direction required',
  );
  check(['IN', 'OUT'].includes(value.direction), 'Invalid punch direction');
  check(
    /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(
      value.occurredAt,
    ),
    'Timestamp requires an explicit timezone offset',
  );
  day(value.occurredAt.slice(0, 10));
  const instant = new Date(value.occurredAt);
  check(Number.isFinite(+instant), 'Invalid punch timestamp');
  return {
    direction: value.direction as Punch['direction'],
    occurredAt: instant.toISOString(),
  };
}
export function checkWindow(
  punch: Punch,
  window: { start: number; end: number },
  config: PolicyConfig,
) {
  const time = +new Date(punch.occurredAt);
  check(
    time >= window.start - config.punchBeforeMinutes * 60000 &&
      time <= window.end + config.punchAfterMinutes * 60000,
    'Punch outside assigned shift capture window',
  );
}
function minute(ms: number) {
  return new Decimal(ms).div(60000).toFixed(6);
}
const decimal = (value: string | number) => new Decimal(value);
const sum = (values: string[]) =>
  values.reduce((total, v) => total.plus(v), decimal(0)).toFixed(2);
function invoke(
  formulas: Formulas,
  trace: TraceCall[],
  code: FormulaCode,
  values: Record<string, Input>,
) {
  const formula = formulas[code];
  const inputs = Object.fromEntries(
    Object.keys(formula.inputs).map((key) => {
      check(
        Object.hasOwn(values, key),
        'Missing formula input: ' + code + '.' + key,
      );
      return [key, values[key]];
    }),
  );
  const output = formula.calculate(inputs);
  check(
    decimal(output).isFinite() && decimal(output).gte(0),
    'Invalid attendance formula result: ' + code,
  );
  trace.push({ code, versionId: formula.id, inputs, output });
  return output;
}
export function pairedIntervals(punches: Punch[]) {
  if (punches.length > 100) return null;
  const ordered = [...punches].sort(
    (a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt),
  );
  const intervals: { start: number; end: number }[] = [];
  for (let i = 0; i < ordered.length; i += 2) {
    const first = ordered[i],
      last = ordered[i + 1];
    const start = Date.parse(first.occurredAt),
      end = last ? Date.parse(last.occurredAt) : NaN;
    if (
      first.direction !== 'IN' ||
      last?.direction !== 'OUT' ||
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      end <= start ||
      (i > 0 && start <= intervals[intervals.length - 1].end)
    )
      return null;
    intervals.push({ start, end });
  }
  return intervals;
}
export function overlapsWorkDate(left: Punch[], right: Punch[]) {
  const a = pairedIntervals(left),
    b = pairedIntervals(right);
  return (
    !!a &&
    !!b &&
    a.some((i) => b.some((j) => i.start < j.end && j.start < i.end))
  );
}
export function calculateDay(
  config: PolicyConfig,
  shift: ShiftSnapshot,
  workDate: Date,
  punches: Punch[],
  calendar: CalendarEvidence,
  explicitAbsent: boolean,
  formulas: Formulas,
  conflictingDates: string[] = [],
) {
  const trace: TraceCall[] = [];
  const call = (code: FormulaCode, values: Record<string, Input>) =>
    invoke(formulas, trace, code, values);
  const window = attendanceWindow(workDate, shift, config, punches);
  const duration = call('ATT-001', {
    SHIFT_START: '0',
    SHIFT_END: minute(window.end - window.start),
  });
  const standard = call('ATT-002', {
    SHIFT_DURATION: duration,
    SCHEDULED_BREAK: String(config.scheduledBreakMinutes),
  });
  check(decimal(standard).gt(0), 'Positive scheduled obligation required');
  const totalLeave = decimal(calendar.paidLeave).plus(calendar.unpaidLeave);
  check(
    totalLeave.gte(0) && totalLeave.lte(1),
    'Invalid approved leave fractions',
  );
  const off = calendar.holiday || calendar.weeklyOff;
  const scheduledWorking = !off;
  const result: DailyResult = {
    status: 'PENDING',
    pendingReason: null,
    shiftDuration: duration,
    standardMinutes: standard,
    grossWorkedMinutes: null,
    netWorkedMinutes: null,
    workingHours: null,
    lateMinutes: null,
    earlyMinutes: null,
    shortfallMinutes: null,
    eligibleOvertimeMinutes: null,
    presentFraction: '0.00',
    paidLeaveFraction: calendar.paidLeave,
    unpaidLeaveFraction: calendar.unpaidLeave,
    absentFraction: '0.00',
    explicitAbsent: false,
    paidOff: false,
    offDayWorked: false,
    scheduledWorking,
    holiday: calendar.holiday,
    weeklyOff: calendar.weeklyOff,
  };
  const ordered = [...punches].sort(
    (a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt),
  );
  const intervals = pairedIntervals(ordered);
  let invalid = conflictingDates.length
    ? 'Overlapping work intervals on ' + conflictingDates.join(', ')
    : null;
  for (const punch of ordered.slice(0, 100)) {
    try {
      checkWindow(punch, window, config);
    } catch {
      invalid = 'Punch outside assigned shift capture window';
    }
  }
  if (invalid || !intervals) {
    result.pendingReason =
      invalid ?? 'Unpaired, overlapping or invalid punch sequence';
    return { result, trace, window };
  }
  if (!ordered.length && !explicitAbsent && !off && totalLeave.lt(1)) {
    result.pendingReason = 'Missing punches on scheduled work date';
    return { result, trace, window };
  }
  const span =
    config.calculationBasis === 'FIRST_IN_LAST_OUT' && intervals.length > 0;
  const workingIntervals = span
    ? [{ start: intervals[0].start, end: intervals[intervals.length - 1].end }]
    : intervals;
  const gross = call('ATT-003', {
    VALID_IN_OUT_INTERVALS: workingIntervals.map((i) =>
      minute(i.end - i.start),
    ),
  });
  // Fixed break is reduced by already punched gaps inside the scheduled shift.
  const gaps = intervals
    .slice(1)
    .reduce(
      (total, i, index) =>
        total +
        Math.max(
          0,
          Math.min(i.start, window.end) -
            Math.max(intervals[index].end, window.start),
        ),
      0,
    );
  const fixedBreak =
    span && config.breakMode === 'PUNCHED'
      ? decimal(gross).minus(
          intervals.reduce(
            (sum, i) => sum.plus(minute(i.end - i.start)),
            decimal(0),
          ),
        )
      : span && config.breakMode === 'FIXED'
        ? Decimal.min(
            decimal(gross),
            decimal(config.scheduledBreakMinutes).times(
              totalLeave.eq('0.5') ? '0.5' : '1',
            ),
          )
        : config.breakMode === 'FIXED' && intervals.length
          ? Decimal.min(
              decimal(gross),
              intervals.reduce(
                (total, i) =>
                  total.plus(
                    minute(
                      Math.max(
                        0,
                        Math.min(i.end, window.end) -
                          Math.max(i.start, window.start),
                      ),
                    ),
                  ),
                decimal(0),
              ),
              Decimal.max(
                0,
                decimal(config.scheduledBreakMinutes)
                  .times(totalLeave.eq('0.5') ? '0.5' : '1')
                  .minus(minute(gaps)),
              ),
            )
          : decimal(0);
  const net = call('ATT-004', {
    GROSS_WORKED_MINUTES: gross,
    UNPAID_BREAK_WITHIN_INTERVALS: fixedBreak.toFixed(6),
  });
  const hours = call('ATT-005', { NET_WORKED_MINUTES: net });
  result.grossWorkedMinutes = gross;
  result.netWorkedMinutes = net;
  result.workingHours = hours;
  result.lateMinutes = '0.00';
  result.earlyMinutes = '0.00';
  result.shortfallMinutes = '0.00';
  result.eligibleOvertimeMinutes = '0.00';
  const overtime = () => {
    const computed = decimal(
      call('ATT-009', {
        NET_WORKED_MINUTES: net,
        OT_THRESHOLD: String(config.overtimeThresholdMinutes),
      }),
    );
    const limits = config.overtimeLimits;
    if (!limits) return computed.toFixed(2);
    if (computed.lt(limits.minMinutes)) return '0.00';
    return Decimal.min(computed, limits.maxMinutes ?? computed).toFixed(2);
  };
  if (totalLeave.eq(1)) {
    result.status = 'LEAVE';
    return { result, trace, window };
  }
  if (off) {
    result.status = calendar.holiday ? 'HOLIDAY' : 'WEEKLY_OFF';
    result.paidOff = calendar.holiday
      ? config.paidHoliday
      : config.paidWeeklyOff;
    result.offDayWorked = decimal(net).gt(0);
    const limits = config.overtimeLimits;
    const allowed =
      !limits ||
      (calendar.holiday
        ? limits.allowHolidayAttendance
        : limits.allowWeeklyOffAttendance);
    if (!allowed && result.offDayWorked) {
      result.status = 'PENDING';
      result.pendingReason =
        'Attendance on this non-working day requires review';
      return { result, trace, window };
    }
    const eligible = limits
      ? calendar.holiday
        ? limits.holidayOvertime
        : limits.weeklyOffOvertime
      : config.overtimeOnOffDays;
    if (eligible && result.offDayWorked)
      result.eligibleOvertimeMinutes = overtime();
    return { result, trace, window };
  }
  const halfLeave = totalLeave.eq('0.5');
  const midpoint = (window.start + window.end) / 2;
  const obligationStart =
    halfLeave && calendar.leaveParts.includes('AM') ? midpoint : window.start;
  const obligationEnd =
    halfLeave && calendar.leaveParts.includes('PM') ? midpoint : window.end;
  const obligation = halfLeave ? decimal(standard).div(2) : decimal(standard);
  // Only work in the remaining half counts toward that half's presence.
  const presenceIntervals =
    span && config.breakMode === 'PUNCHED' ? intervals : workingIntervals;
  const overlaps = presenceIntervals.map((i) =>
    minute(
      Math.max(
        0,
        Math.min(i.end, obligationEnd) - Math.max(i.start, obligationStart),
      ),
    ),
  );
  const within = overlaps.reduce((total, v) => total.plus(v), decimal(0));
  const remainingIntervals = halfLeave
    ? presenceIntervals
        .map((i) => ({
          start: Math.max(i.start, obligationStart),
          end: Math.min(i.end, obligationEnd),
        }))
        .filter((i) => i.end > i.start)
    : workingIntervals;
  const remainingGaps = remainingIntervals
    .slice(1)
    .reduce(
      (total, i, index) =>
        total + Math.max(0, i.start - remainingIntervals[index].end),
      0,
    );
  const remainingBreak =
    config.breakMode === 'FIXED' && remainingIntervals.length
      ? Decimal.min(
          within,
          Decimal.max(
            0,
            decimal(config.scheduledBreakMinutes)
              .div(2)
              .minus(minute(remainingGaps)),
          ),
        )
      : decimal(0);
  const presenceMinutes = halfLeave
    ? Decimal.max(0, within.minus(remainingBreak))
    : decimal(net);
  if (remainingIntervals.length) {
    const first = remainingIntervals[0],
      last = remainingIntervals[remainingIntervals.length - 1];
    result.lateMinutes = call('ATT-006', {
      FIRST_IN: minute(first.start - window.start),
      SHIFT_START: minute(obligationStart - window.start),
      LATE_GRACE: String(config.lateGraceMinutes),
    });
    result.earlyMinutes = call('ATT-007', {
      SHIFT_END: minute(obligationEnd - window.start),
      LAST_OUT: minute(last.end - window.start),
      EARLY_GRACE: String(config.earlyGraceMinutes),
    });
  }
  result.shortfallMinutes = call('ATT-008', {
    STANDARD_MINUTES: obligation.toFixed(6),
    NET_WORKED_MINUTES: presenceMinutes.toFixed(6),
  });
  if (config.overtimeOnWorkDays) result.eligibleOvertimeMinutes = overtime();
  if (explicitAbsent) {
    result.status = 'ABSENT';
    result.absentFraction = decimal(1).minus(totalLeave).toFixed(2);
    result.explicitAbsent = true;
  } else if (halfLeave) {
    result.status = presenceMinutes.gte(obligation) ? 'HALF_DAY' : 'ABSENT';
    result.presentFraction = result.status === 'HALF_DAY' ? '0.50' : '0.00';
    result.absentFraction = result.status === 'ABSENT' ? '0.50' : '0.00';
  } else if (
    config.minimumMinutes !== undefined &&
    presenceMinutes.gt(0) &&
    presenceMinutes.lt(config.minimumMinutes)
  ) {
    result.pendingReason = 'Working time below policy minimum';
  } else if (presenceMinutes.gte(config.fullDayMinutes)) {
    result.status = 'PRESENT';
    result.presentFraction = '1.00';
  } else if (presenceMinutes.gte(config.halfDayMinutes)) {
    result.status = 'HALF_DAY';
    result.presentFraction = '0.50';
    result.absentFraction = '0.50';
  } else {
    result.status = 'ABSENT';
    result.absentFraction = '1.00';
  }
  return { result, trace, window };
}
export type SummaryDay = {
  date: string;
  scheduledWorking: boolean;
  result: DailyResult | null;
  revisionId?: string;
  verified?: boolean;
};
export function summarizeMonth(
  days: SummaryDay[],
  calendarDays: number,
  config: PolicyConfig,
  formulas: Formulas,
) {
  const trace: TraceCall[] = [];
  const call = (code: FormulaCode, values: Record<string, Input>) =>
    invoke(formulas, trace, code, values);
  // Date ordinals uniquely identify days for catalogue COUNT functions.
  const records = days
    .filter((d) => d.result !== null)
    .map((d) => ({ ...d, result: d.result! }));
  const ids = (items: SummaryDay[]) =>
    items.map((d) => String(Date.parse(d.date) / dayMs));
  const select = (predicate: (r: DailyResult) => boolean) =>
    ids(records.filter((d) => predicate(d.result)));
  const working = call('MAT-002', {
    SCHEDULED_WORKING_DATES: ids(days.filter((d) => d.scheduledWorking)),
  });
  const present = call('MAT-003', {
    FULL_PRESENT_DAYS: select((r) => r.presentFraction === '1.00'),
  });
  const half = call('MAT-004', {
    HALF_PRESENT_DAYS: select((r) => r.presentFraction === '0.50'),
  });
  const equivalents = call('MAT-005', {
    FULL_PRESENT_DAYS: present,
    HALF_PRESENT_DAYS: half,
  });
  const paidLeave = call('MAT-006', {
    PAID_LEAVE_DAY_FRACTIONS: records.map((d) => d.result.paidLeaveFraction),
  });
  const unpaidLeave = call('MAT-007', {
    UNPAID_LEAVE_DAY_FRACTIONS: records.map(
      (d) => d.result.unpaidLeaveFraction,
    ),
  });
  const recordedAbsence = call('MAT-008', {
    ABSENT_DAY_FRACTIONS: records
      .filter((d) => d.result.explicitAbsent || d.verified)
      .map((d) => d.result.absentFraction),
  });
  const holidays = call('MAT-009', {
    ELIGIBLE_HOLIDAY_DATES: select((r) => r.status === 'HOLIDAY'),
  });
  const weeklyOffs = call('MAT-010', {
    ELIGIBLE_WEEKLY_OFF_DATES: select((r) => r.status === 'WEEKLY_OFF'),
  });
  const paidOff = call('MAT-011', {
    ELIGIBLE_PAID_OFF_DATES: select((r) => r.paidOff),
  });
  const late = call('MAT-015', {
    LATE_ARRIVAL_EVENTS: select(
      (r) => r.lateMinutes !== null && decimal(r.lateMinutes).gt(0),
    ),
  });
  const pending = call('MAT-016', {
    UNRESOLVED_ATTENDANCE_DATES: ids(
      days.filter((d) => !d.result || d.result.status === 'PENDING'),
    ),
  });
  const early = call('ATT-014', {
    EARLY_DEPARTURE_EVENTS: select(
      (r) => r.earlyMinutes !== null && decimal(r.earlyMinutes).gt(0),
    ),
  });
  const excessLate = call('ATT-012', {
    LATE_COUNT: late,
    ALLOWED_LATE_COUNT: String(config.allowedLateCount),
  });
  const percentage = decimal(working).gt(0)
    ? call('ATT-011', {
        PRESENT_DAY_EQUIVALENTS: equivalents,
        ELIGIBLE_WORKING_DAYS: working,
      })
    : null;
  const periodDays = call('MAT-001', { DAYS_IN_MONTH: String(calendarDays) });
  return {
    calendarDays: periodDays,
    workingDays: working,
    presentDays: present,
    halfDays: half,
    presentEquivalents: equivalents,
    paidLeaveDays: paidLeave,
    unpaidLeaveDays: unpaidLeave,
    recordedAbsenceDays: recordedAbsence,
    classifiedAbsenceDays: sum(records.map((d) => d.result.absentFraction)),
    holidayDays: holidays,
    weeklyOffDays: weeklyOffs,
    paidOffDays: paidOff,
    lateCount: late,
    excessLateCount: excessLate,
    earlyDepartureCount: early,
    pendingCount: pending,
    uncalculatedDays: days.filter((d) => !d.result).length,
    attendancePercentage: percentage,
    eligibleOvertimeMinutes: sum(
      records.map((d) => d.result.eligibleOvertimeMinutes ?? '0'),
    ),
    trace,
    dailyRevisionIds: records.map((d) => d.revisionId),
  };
}

export function exceptionPeriodStart(rule: ExceptionRule, date: Date) {
  if (rule.period === 'DAILY') return date;
  if (rule.period === 'WEEKLY')
    return new Date(+date - ((date.getUTCDay() || 7) - 1) * dayMs);
  return new Date(
    Date.UTC(
      date.getUTCFullYear(),
      rule.period === 'MONTHLY'
        ? date.getUTCMonth()
        : Math.floor(date.getUTCMonth() / 3) * 3,
      1,
    ),
  );
}
export function exceptionMarked(rule: ExceptionRule, result: DailyResult) {
  const minutes =
    rule.type === 'LATE' ? result.lateMinutes : result.earlyMinutes;
  return (
    typeof minutes === 'string' && decimal(minutes).gte(rule.markAfterMinutes)
  );
}
export function applyException(
  rule: ExceptionRule,
  result: DailyResult,
  priorMarks: number,
  regularized: boolean,
) {
  if (!exceptionMarked(rule, result)) return;
  const count = priorMarks + 1;
  const threshold = rule.thresholds.find(
    (row) =>
      count >= row.minMarks &&
      (row.maxMarks === undefined || count <= row.maxMarks),
  );
  (result.exceptionMarks ??= []).push({
    type: rule.type,
    count,
    ...(threshold ? { action: threshold.action } : {}),
  });
  if (
    threshold?.action === 'REVIEW' &&
    !regularized &&
    result.status !== 'PENDING'
  ) {
    result.status = 'PENDING';
    result.pendingReason =
      rule.type === 'LATE'
        ? 'Late arrival threshold requires review'
        : 'Early departure threshold requires review';
  }
  if (threshold?.action === 'HALF_DAY' && result.status === 'PRESENT') {
    result.status = 'HALF_DAY';
    result.presentFraction = '0.50';
    result.absentFraction = '0.50';
  }
}
