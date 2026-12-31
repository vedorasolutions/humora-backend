import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { evaluate, type Rule } from '../formulas/engine.js';
import {
  attendanceCases,
  attendanceConfig,
} from '../../../test/attendance-cases.js';
import {
  calculateDay,
  weeklyOffFor,
  applyException,
  exceptionPeriodStart,
  overlapsWorkDate,
  parsePunch,
  shiftWindow,
  summarizeMonth,
  validatePolicy,
  validateShift,
  type Formulas,
  type Punch,
  type ShiftSnapshot,
  type CalendarEvidence,
} from './attendance-math.js';

const sql = readFileSync(
  new URL(
    '../../../prisma/migrations/20261218090000_m20_formula_engine/migration.sql',
    import.meta.url,
  ),
  'utf8',
);
const rows = [
  ...sql.matchAll(
    /INSERT INTO formula_templates VALUES \('([^']+)','[^']+',(?:true|false),'(\{.*\})'::jsonb\);/g,
  ),
];
const catalogue = Object.fromEntries(
  rows.map(([, code, definition]) => [code, JSON.parse(definition) as Rule]),
);
const formulas = Object.fromEntries(
  Object.keys(attendanceCases).map((key) => {
    const rule = catalogue[key];
    return [
      key,
      {
        id: key,
        inputs: Object.fromEntries(
          Object.entries(rule.variables).filter(
            ([name]) => !Object.hasOwn(rule.parameters, name),
          ),
        ),
        calculate: (inputs: Record<string, unknown>) => evaluate(rule, inputs),
      },
    ];
  }),
) as Formulas;
const shift: ShiftSnapshot = {
  startTime: '22:00',
  endTime: '06:00',
  timeZone: 'Asia/Kolkata',
  branchId: 'branch',
  branchName: 'Branch',
  shiftName: 'Night',
};
const workDate = new Date('2026-12-01');
const work: CalendarEvidence = {
  holiday: false,
  weeklyOff: false,
  paidLeave: '0.00',
  unpaidLeave: '0.00',
  leaveParts: [],
};
const punch = (direction: Punch['direction'], occurredAt: string) =>
  parsePunch({ direction, occurredAt });
const full = [
  punch('IN', '2026-12-01T22:30:00+05:30'),
  punch('OUT', '2026-12-02T07:00:00+05:30'),
];
describe('attendance catalogue calculations', () => {
  it('checks the required catalogue formulas against explicit assertions', () => {
    for (const [key, c] of Object.entries(attendanceCases))
      expect(evaluate(catalogue[key], c.inputs), key).toBe(c.expected);
  });
  it('uses actual overnight instants, grace, thresholds and eligible overtime', () => {
    const { result, trace } = calculateDay(
      attendanceConfig,
      shift,
      workDate,
      full,
      work,
      false,
      formulas,
    );
    expect(result).toMatchObject({
      status: 'PRESENT',
      shiftDuration: '480.00',
      standardMinutes: '420.00',
      netWorkedMinutes: '510.00',
      lateMinutes: '15.00',
      earlyMinutes: '0.00',
      eligibleOvertimeMinutes: '30.00',
    });
    expect(trace.map((t) => t.code)).toContain('ATT-009');
    expect(shiftWindow(workDate, shift)).toEqual({
      start: Date.parse('2026-12-01T22:00:00+05:30'),
      end: Date.parse('2026-12-02T06:00:00+05:30'),
    });
  });
  it('uses actual elapsed minutes through spring DST transitions', () => {
    const window = shiftWindow(new Date('2026-03-07'), {
      ...shift,
      timeZone: 'America/New_York',
    });
    expect((window.end - window.start) / 60000).toBe(420);
    expect(() =>
      parsePunch({ direction: 'IN', occurredAt: '2026-12-01T22:00:00' }),
    ).toThrow('offset');
  });
  it('does not deduct a punched gap twice', () => {
    const punches = [
      punch('IN', '2026-12-01T22:00:00+05:30'),
      punch('OUT', '2026-12-02T01:00:00+05:30'),
      punch('IN', '2026-12-02T02:00:00+05:30'),
      punch('OUT', '2026-12-02T06:00:00+05:30'),
    ];
    const result = calculateDay(
      { ...attendanceConfig, breakMode: 'FIXED' },
      shift,
      workDate,
      punches,
      work,
      false,
      formulas,
    ).result;
    expect(result.grossWorkedMinutes).toBe('420.00');
    expect(result.netWorkedMinutes).toBe('420.00');
  });
  it('keeps missing or malformed punches pending and permits explicit absence', () => {
    expect(
      calculateDay(attendanceConfig, shift, workDate, [], work, false, formulas)
        .result.status,
    ).toBe('PENDING');
    expect(
      calculateDay(
        attendanceConfig,
        shift,
        workDate,
        [full[0]],
        work,
        false,
        formulas,
      ).result.netWorkedMinutes,
    ).toBeNull();
    expect(
      calculateDay(attendanceConfig, shift, workDate, [], work, true, formulas)
        .result,
    ).toMatchObject({
      status: 'ABSENT',
      explicitAbsent: true,
      absentFraction: '1.00',
    });
  });
  it('classifies full and half leave and overlapping holidays and weekly offs', () => {
    const leave = calculateDay(
      attendanceConfig,
      shift,
      workDate,
      [],
      { ...work, paidLeave: '1.00', leaveParts: ['AM', 'PM'] },
      false,
      formulas,
    ).result;
    expect(leave).toMatchObject({ status: 'LEAVE', paidLeaveFraction: '1.00' });
    const half = calculateDay(
      attendanceConfig,
      shift,
      workDate,
      [
        punch('IN', '2026-12-02T02:00:00+05:30'),
        punch('OUT', '2026-12-02T06:00:00+05:30'),
      ],
      { ...work, paidLeave: '0.50', leaveParts: ['AM'] },
      false,
      formulas,
    ).result;
    expect(half).toMatchObject({
      status: 'HALF_DAY',
      presentFraction: '0.50',
      paidLeaveFraction: '0.50',
    });
    const off = calculateDay(
      attendanceConfig,
      shift,
      workDate,
      [],
      { ...work, holiday: true, weeklyOff: true },
      false,
      formulas,
    ).result;
    expect(off).toMatchObject({
      status: 'HOLIDAY',
      paidOff: true,
      scheduledWorking: false,
    });
  });
  it('includes independently verified classified absence in the approved monthly total', () => {
    const result = calculateDay(
      attendanceConfig,
      shift,
      workDate,
      [
        punch('IN', '2026-12-01T22:00:00+05:30'),
        punch('OUT', '2026-12-01T23:00:00+05:30'),
      ],
      work,
      false,
      formulas,
    ).result;
    expect(result.status).toBe('ABSENT');
    const row = { date: '2026-12-01', scheduledWorking: true, result };
    expect(
      summarizeMonth([row], 31, attendanceConfig, formulas).recordedAbsenceDays,
    ).toBe('0.00');
    expect(
      summarizeMonth(
        [{ ...row, verified: true }],
        31,
        attendanceConfig,
        formulas,
      ).recordedAbsenceDays,
    ).toBe('1.00');
  });
  it('calculates monthly measures without counting overlapping off days twice or pending as absence', () => {
    const present = calculateDay(
      attendanceConfig,
      shift,
      workDate,
      full,
      work,
      false,
      formulas,
    ).result;
    const off = calculateDay(
      attendanceConfig,
      shift,
      workDate,
      [],
      { ...work, holiday: true, weeklyOff: true },
      false,
      formulas,
    ).result;
    const absent = calculateDay(
      attendanceConfig,
      shift,
      workDate,
      [],
      work,
      true,
      formulas,
    ).result;
    const summary = summarizeMonth(
      [
        {
          date: '2026-12-01',
          scheduledWorking: true,
          result: present,
          revisionId: 'r1',
        },
        {
          date: '2026-12-02',
          scheduledWorking: false,
          result: off,
          revisionId: 'r2',
        },
        {
          date: '2026-12-03',
          scheduledWorking: true,
          result: absent,
          revisionId: 'r3',
        },
        { date: '2026-12-04', scheduledWorking: true, result: null },
      ],
      31,
      attendanceConfig,
      formulas,
    );
    expect(summary).toMatchObject({
      calendarDays: '31.00',
      workingDays: '3.00',
      presentDays: '1.00',
      recordedAbsenceDays: '1.00',
      holidayDays: '1.00',
      weeklyOffDays: '0.00',
      paidOffDays: '1.00',
      pendingCount: '1.00',
      eligibleOvertimeMinutes: '30.00',
      dailyRevisionIds: ['r1', 'r2', 'r3'],
    });
  });
  it('flags work intervals shared between adjacent work dates', () => {
    const overlapping = [
      punch('IN', '2026-12-02T06:30:00+05:30'),
      punch('OUT', '2026-12-02T08:00:00+05:30'),
    ];
    expect(overlapsWorkDate(full, overlapping)).toBe(true);
    const result = calculateDay(
      attendanceConfig,
      shift,
      workDate,
      full,
      work,
      false,
      formulas,
      ['2026-12-02'],
    ).result;
    expect(result.status).toBe('PENDING');
    expect(result.netWorkedMinutes).toBeNull();
    expect(result.pendingReason).toContain('Overlapping');
  });
  it('validates tenant policy thresholds and assigned shift obligation', () => {
    expect(() =>
      validatePolicy({ ...attendanceConfig, halfDayMinutes: 500 }),
    ).toThrow();
    expect(() =>
      validateShift({ ...attendanceConfig, fullDayMinutes: 600 }, shift),
    ).toThrow();
    expect(validatePolicy(attendanceConfig)).toEqual(attendanceConfig);
  });
});

it('applies the chosen calculation basis to multiple punch intervals', () => {
  const punches = [
    punch('IN', '2026-12-01T22:00:00+05:30'),
    punch('OUT', '2026-12-02T01:00:00+05:30'),
    punch('IN', '2026-12-02T02:00:00+05:30'),
    punch('OUT', '2026-12-02T06:00:00+05:30'),
  ];
  const total = calculateDay(
    {
      ...attendanceConfig,
      calculationBasis: 'TOTAL_WORKING_HOURS',
      breakMode: 'NONE',
    },
    shift,
    workDate,
    punches,
    work,
    false,
    formulas,
  );
  const span = calculateDay(
    {
      ...attendanceConfig,
      calculationBasis: 'FIRST_IN_LAST_OUT',
      breakMode: 'NONE',
    },
    shift,
    workDate,
    punches,
    work,
    false,
    formulas,
  );
  expect(total.result.netWorkedMinutes).toBe('420.00');
  expect(span.result.netWorkedMinutes).toBe('480.00');
});

it('supports rotational weekly offs and independent threshold actions', () => {
  expect(
    weeklyOffFor(
      {
        type: 'ROTATIONAL',
        days: [],
        cycleLength: 4,
        cycleDays: [4],
        anchor: '2026-12-01',
      },
      new Date('2026-12-04'),
      [],
    ),
  ).toBe(true);
  expect(
    weeklyOffFor(
      {
        type: 'ROTATIONAL',
        days: [],
        cycleLength: 4,
        cycleDays: [4],
        anchor: '2026-12-01',
      },
      new Date('2026-12-05'),
      [],
    ),
  ).toBe(false);
  expect(
    weeklyOffFor({ type: 'NONE', days: [] }, new Date('2026-12-05'), [6]),
  ).toBe(false);
  const { result } = calculateDay(
    attendanceConfig,
    shift,
    workDate,
    full,
    work,
    false,
    formulas,
  );
  const rule = {
    type: 'LATE',
    markAfterMinutes: 1,
    period: 'MONTHLY',
    thresholds: [{ minMarks: 2, action: 'HALF_DAY' }],
  } as const;
  applyException(
    { ...rule, thresholds: [...rule.thresholds] },
    result,
    1,
    false,
  );
  expect(result).toMatchObject({
    status: 'HALF_DAY',
    presentFraction: '0.50',
    absentFraction: '0.50',
    exceptionMarks: [{ type: 'LATE', count: 2, action: 'HALF_DAY' }],
  });
  expect(
    exceptionPeriodStart(
      { ...rule, thresholds: [...rule.thresholds] },
      workDate,
    ),
  ).toEqual(workDate);
});
