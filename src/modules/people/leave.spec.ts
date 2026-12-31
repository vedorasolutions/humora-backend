import {
  D,
  credits,
  earnedEntitlement,
  serviceMonths,
  cycleStart,
  iso,
  parseRule,
  duration,
  totals,
  transition,
} from './leave.math.js';
const rule = parseRule(
  {
    typeId: '21ef2e47-8e60-443b-9ec3-43de2748e171',
    annual: '10',
    frequency: 'Annual',
    rounding: 'Exact',
    threshold: 50,
    min: '0.5',
    max: '30',
    advance: 0,
    back: 0,
    full: true,
    half: true,
    sandwich: false,
    attachment: false,
    prorate: false,
  },
  true,
);
const start = new Date('2026-01-01'),
  end = new Date('2026-12-31');
it('anchors the active cycle in the previous year when necessary', () => {
  expect(iso(cycleStart(start, 4))).toBe('2025-04-01');
  expect(iso(cycleStart(start, 1))).toBe('2026-01-01');
});
it('credits once annually and only after joining', () => {
  expect(credits(rule, start, end, start)).toEqual([]);
  expect(
    credits(rule, start, start, end).map((x) => x.amount.toString()),
  ).toEqual(['10']);
});
it.each([
  ['Exact', '5.0411'],
  ['Up', '6'],
  ['Down', '5'],
  ['Threshold', '5'],
])(
  'prorates the inclusive 184 days remaining with %s',
  (rounding, expected) => {
    const r = { ...rule, prorate: true, rounding };
    expect(
      credits(r, start, new Date('2026-07-01'), end)[0].amount.toString(),
    ).toBe(expected);
  },
);
it('applies an inclusive threshold and caps the final monthly total', () => {
  const r = {
    ...rule,
    frequency: 'Monthly',
    rounding: 'Threshold',
    annual: '6',
  };
  expect(credits(r, start, start, start)[0].amount.toString()).toBe('1');
  expect(credits({ ...r, threshold: 51 }, start, start, start)).toEqual([]);
  for (const rounding of ['Exact', 'Up', 'Down', 'Threshold']) {
    const rows = credits({ ...r, annual: '10', rounding }, start, start, end);
    expect(rows.reduce((n, x) => n.plus(x.amount), new D(0)).toString()).toBe(
      '10',
    );
    expect(new Set(rows.map((x) => iso(x.period))).size).toBe(rows.length);
  }
});
it('catches up only elapsed months and prorates the joining month', () => {
  const r = { ...rule, frequency: 'Monthly', prorate: true };
  const rows = credits(
    r,
    start,
    new Date('2026-07-16'),
    new Date('2026-08-01'),
  );
  expect(rows.map((x) => x.amount.toString())).toEqual(['0.4384', '0.8493']);
});
it('excludes holidays and ISO weekly offs and sandwiches only between workdays', () => {
  const from = new Date('2026-01-02'),
    to = new Date('2026-01-07');
  const holidays = new Set(['2026-01-05', '2026-01-07']);
  for (const sandwich of [false, true]) {
    expect(
      duration(
        { ...rule, sandwich },
        from,
        to,
        'Full',
        start,
        [6, 7],
        holidays,
      ).toString(),
    ).toBe(sandwich ? '5' : '2');
  }
  for (const part of ['AM', 'PM'])
    expect(
      duration(rule, from, from, part, start, [], holidays).toString(),
    ).toBe('0.5');
  expect(() => duration(rule, from, to, 'AM', start, [], holidays)).toThrow();
  expect(() =>
    duration(rule, from, from, 'Full', start, [5], holidays),
  ).toThrow();
  expect(() =>
    duration({ ...rule, advance: 2 }, from, to, 'Full', start, [], holidays),
  ).toThrow();
});
it('rejects conflicting configurations', () => {
  for (const change of [
    { advance: 1, back: 1 },
    { min: '2', max: '1' },
    { full: false, half: false },
    { half: false },
    { threshold: 100 },
  ])
    expect(() => parseRule({ ...rule, ...change }, true)).toThrow();
  expect(() => parseRule(rule, false)).toThrow();
});
it('keeps approval neutral and restores only after cancellation approval', () => {
  const days = new D(1);
  const ledger = [
    { kind: 'Credit', amount: days },
    { kind: 'Reserve', amount: days },
  ];
  ledger.push(...transition('Pending', false, 'Approve', days).entries);
  expect(totals(ledger, true).available?.toString()).toBe('0');
  expect(() => transition('Approved', false, 'Approve', days)).toThrow();
  expect(transition('Approved', true, 'Reject', days).entries).toEqual([]);
  ledger.push(...transition('Approved', true, 'Approve', days).entries);
  expect(totals(ledger, true).available?.toString()).toBe('1');
  expect(() =>
    totals([...ledger, { kind: 'Adjustment', amount: new D(-2) }], true),
  ).toThrow();
});

it('earns whole thresholds or proportional leave from verified eligible units', () => {
  const earned = parseRule(
    {
      ...rule,
      frequency: 'Working hours',
      earningThreshold: '42',
      earningQuantity: '1',
      proportional: false,
      includeHoliday: false,
      includeWeeklyOff: false,
    },
    true,
  );
  expect(credits(earned, start, start, end)).toEqual([]);
  for (const [hours, amount] of [
    [41, '0'],
    [84, '2'],
    [85, '2'],
    [169, '4'],
  ] as const) {
    expect(earnedEntitlement(earned, new D(hours)).toString()).toBe(amount);
  }
  expect(
    earnedEntitlement(
      { ...earned, accrual: { ...earned.accrual!, proportional: true } },
      new D(63),
    ).toString(),
  ).toBe('1.5');
  expect(earnedEntitlement(earned, new D(10000)).toString()).toBe('10');
  expect(serviceMonths(new Date('2026-01-31'), new Date('2026-02-28'))).toBe(1);
});

it('requires ascending approval duration bands with an unrestricted final band', () => {
  const stages = [{ primary: 'Reporting manager', fallback: '' }];
  const parsed = parseRule(
    {
      ...rule,
      applicationBands: [
        { maximum: '2', stages },
        { maximum: '5', stages },
        { maximum: null, stages },
      ],
    },
    true,
  );
  expect(parsed.applicationBands?.map((band) => band.maximum)).toEqual([
    '2',
    '5',
    null,
  ]);
  expect(() =>
    parseRule(
      {
        ...rule,
        applicationBands: [
          { maximum: '5', stages },
          { maximum: '2', stages },
          { maximum: null, stages },
        ],
      },
      true,
    ),
  ).toThrow();
  expect(() =>
    parseRule({ ...rule, applicationBands: [{ maximum: '5', stages }] }, true),
  ).toThrow();
});
