import { describe, expect, it } from 'vitest';
import { evaluate, validate, validateGraph, type Rule } from './engine.js';
const rule = (
  expression: string,
  variables: Rule['variables'] = {},
  parameters: Rule['parameters'] = {},
): Rule => ({
  kind: 'formula',
  expression,
  variables,
  parameters,
  dependencies: {},
  precision: 2,
  tests: [],
});
describe('formula engine', () => {
  it('evaluates decimal rates and tenant parameter overrides', () => {
    const hra = rule(
      'BASIC * RATE',
      { BASIC: 'decimal', RATE: 'decimal' },
      { RATE: '0.40' },
    );
    expect(evaluate(hra, { BASIC: '25000' })).toBe('10000.00');
    expect(
      evaluate({ ...hra, parameters: { RATE: '0.50' } }, { BASIC: '25000' }),
    ).toBe('12500.00');
    expect(evaluate(rule('0.1 + 0.2'), {})).toBe('0.30');
  });
  it('rejects unsafe syntax, unknown variables, wrong types and zero denominators', () => {
    expect(() => validate(rule('process.exit()'))).toThrow();
    expect(() => validate(rule('UNKNOWN + 1'))).toThrow();
    expect(() => validate(rule('A + 1', { A: 'list' }))).toThrow();
    expect(() => evaluate(rule('1 / 0'), {})).toThrow('Division by zero');
  });
  it('handles lazy conditions, rounding and list aggregation', () => {
    expect(
      evaluate(
        rule('IF(HOURS >= 450, 1, IF(HOURS >= 240, 0.5, 0))', {
          HOURS: 'decimal',
        }),
        { HOURS: '449' },
      ),
    ).toBe('0.50');
    expect(evaluate(rule('IF(1 == 1, 1, 1 / 0)'), {})).toBe('1.00');
    expect(evaluate(rule('SUM(A)', { A: 'list' }), { A: ['0.1', '0.2'] })).toBe(
      '0.30',
    );
    expect(evaluate(rule('ROUND(2.345, 2)'), {})).toBe('2.35');
  });
  it('supports slabs with half-open ranges and rejects overlapping bands', () => {
    const slab = {
      ...rule('WAGES', { WAGES: 'decimal' }),
      kind: 'slab',
      slabs: [
        { min: '0', max: '100', value: '0' },
        { min: '100', max: '200', value: '10' },
      ],
    };
    expect(evaluate(slab, { WAGES: '100' })).toBe('10.00');
    expect(() =>
      validate({
        ...slab,
        slabs: [...slab.slabs, { min: '150', max: '300', value: '20' }],
      }),
    ).toThrow();
  });
  it('rejects circular and missing dependencies', () => {
    const a = {
      ...rule('X', { X: 'decimal' }),
      dependencies: { X: 'SAL-002' },
    };
    const b = {
      ...rule('X', { X: 'decimal' }),
      dependencies: { X: 'SAL-001' },
    };
    expect(() => validateGraph({ 'SAL-001': a, 'SAL-002': b })).toThrow(
      'Circular',
    );
    expect(() => validateGraph({ 'SAL-001': a })).toThrow('Missing');
  });
});

import { readFileSync } from 'node:fs';
describe('catalogue migration', () => {
  it('contains exactly 84 unique templates, with valid nonstatutory rules', () => {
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
    expect(rows).toHaveLength(84);
    expect(new Set(rows.map((r) => r[1])).size).toBe(84);
    for (const [, code, definition] of rows) {
      if (code.startsWith('STAT-')) continue;
      const rule = JSON.parse(definition) as Rule;
      expect(() => validate(rule), code).not.toThrow();
      if (code === 'SAL-001') {
        expect(rule.expression).toBe('ANNUAL_CTC / 12');
        expect(rule.dependencies).toEqual({});
        expect(rule.parameters).toEqual({});
        expect(rule.precision).toBe(2);
        expect(evaluate(rule, { ANNUAL_CTC: '120000' })).toBe('10000.00');
        expect(evaluate(rule, { ANNUAL_CTC: '0' })).toBe('0.00');
        expect(evaluate(rule, { ANNUAL_CTC: '100' })).toBe('8.33');
        expect(evaluate(rule, { ANNUAL_CTC: '0.06' })).toBe('0.01');
        expect(
          evaluate(rule, { ANNUAL_CTC: '999999999999999999999999999999' }),
        ).toBe('83333333333333333333333333333.25');
        for (const invalid of [
          '-0.001',
          null,
          undefined,
          'abc',
          '1000000000000000000000000000000',
        ])
          expect(() => evaluate(rule, { ANNUAL_CTC: invalid })).toThrow();
        expect(() => evaluate(rule, {})).toThrow();
      }
      for (const test of rule.tests)
        expect(evaluate(rule, test.inputs), code).toBe(test.expected);
    }
  });
});

describe('configuration types', () => {
  it('handles fixed, percentage and manual rules with explicit controls', () => {
    expect(
      evaluate(
        {
          ...rule('AMOUNT', { AMOUNT: 'decimal' }, { AMOUNT: '1500' }),
          kind: 'fixed',
          currency: 'INR',
        },
        {},
      ),
    ).toBe('1500.00');
    expect(
      evaluate(
        {
          ...rule(
            'BASE * RATE',
            { BASE: 'decimal', RATE: 'decimal' },
            { RATE: '0.40' },
          ),
          kind: 'percentage',
        },
        { BASE: '25000' },
      ),
    ).toBe('10000.00');
    const manual = { ...rule('AMOUNT', { AMOUNT: 'decimal' }), kind: 'manual' };
    expect(() => evaluate(manual, { AMOUNT: '100' })).toThrow(
      'Manual authorizer',
    );
    expect(
      evaluate(manual, {
        AMOUNT: '100',
        manualAuthorizer: 'Reviewer',
        manualReason: 'Approved incentive',
      }),
    ).toBe('100.00');
  });
  it('counts deduplicated eligible dates and rejects out-of-range outputs', () => {
    expect(
      evaluate(
        rule('COUNT_ELIGIBLE_DAYS(START, END, BASIS)', {
          START: 'decimal',
          END: 'decimal',
          BASIS: 'list',
        }),
        { START: '10', END: '12', BASIS: ['10', '10', '12', '13'] },
      ),
    ).toBe('2.00');
    expect(() => evaluate({ ...rule('1 - 2'), minimum: '0' }, {})).toThrow(
      'minimum',
    );
  });
});

describe('SAL-014 target gross salary', () => {
  const migration = readFileSync(
    new URL(
      '../../../prisma/migrations/20261226120000_m31_target_gross_salary/migration.sql',
      import.meta.url,
    ),
    'utf8',
  );
  const targetGross = JSON.parse(
    migration.match(/rule = '(\{.*\})'::jsonb/)![1],
  ) as Rule;
  const inputs = {
    MONTHLY_CTC: '50000',
    EMPLOYER_CONTRIBUTIONS: '2357.14',
    OTHER_CTC_COSTS: '500',
  };

  it('validates the updated catalogue rule and its test cases', () => {
    expect(() => validate(targetGross)).not.toThrow();
    expect(targetGross.precision).toBe(2);
    expect(targetGross.minimum).toBe('0');
    for (const test of targetGross.tests)
      expect(evaluate(targetGross, test.inputs)).toBe(test.expected);
    expect(evaluate(targetGross, inputs)).toBe('47142.86');
  });

  it('rejects negative, null and missing amounts and costs exceeding CTC', () => {
    for (const key of Object.keys(inputs)) {
      for (const invalid of ['-0.001', null, undefined])
        expect(() =>
          evaluate(targetGross, { ...inputs, [key]: invalid }),
        ).toThrow();
    }
    expect(() =>
      evaluate(targetGross, {
        ...inputs,
        EMPLOYER_CONTRIBUTIONS: '49500.01',
      }),
    ).toThrow('minimum');
  });

  it('reconciles the reverse CTC example using resolved employer costs', () => {
    const gross = evaluate(
      rule(
        '(MONTHLY_CTC - OTHER_CTC_COSTS) / (1 + BASIC_RATE * EMPLOYER_RATE)',
        {
          MONTHLY_CTC: 'decimal',
          OTHER_CTC_COSTS: 'decimal',
          BASIC_RATE: 'decimal',
          EMPLOYER_RATE: 'decimal',
        },
        { BASIC_RATE: '0.5', EMPLOYER_RATE: '0.1' },
      ),
      { MONTHLY_CTC: '50000', OTHER_CTC_COSTS: '500' },
    );
    const basic = evaluate(
      rule('TARGET_GROSS * 0.5', { TARGET_GROSS: 'decimal' }),
      { TARGET_GROSS: gross },
    );
    const contribution = evaluate(rule('BASIC * 0.1', { BASIC: 'decimal' }), {
      BASIC: basic,
    });
    expect(gross).toBe('47142.86');
    expect(basic).toBe('23571.43');
    expect(contribution).toBe('2357.14');
    expect(
      evaluate(targetGross, {
        ...inputs,
        EMPLOYER_CONTRIBUTIONS: contribution,
      }),
    ).toBe(gross);
    expect(
      evaluate(
        rule('GROSS + EMPLOYER_CONTRIBUTIONS + OTHER_CTC_COSTS', {
          GROSS: 'decimal',
          EMPLOYER_CONTRIBUTIONS: 'decimal',
          OTHER_CTC_COSTS: 'decimal',
        }),
        {
          GROSS: gross,
          EMPLOYER_CONTRIBUTIONS: contribution,
          OTHER_CTC_COSTS: '500',
        },
      ),
    ).toBe('50000.00');
  });
});

describe('SAL-002 basic salary', () => {
  const migration = readFileSync(
    new URL(
      '../../../prisma/migrations/20261226130000_m32_basic_salary/migration.sql',
      import.meta.url,
    ),
    'utf8',
  );
  const basic = JSON.parse(
    migration.match(/rule = '(\{.*\})'::jsonb/)![1],
  ) as Rule;

  it('calculates default and configurable percentages with half-up rounding', () => {
    expect(basic.parameters.BASIC_PERCENTAGE).toBe('50');
    for (const test of basic.tests)
      expect(evaluate(basic, test.inputs)).toBe(test.expected);
    for (const [percentage, expected] of [
      ['0', '0.00'],
      ['25.5', '10200.00'],
      ['100', '40000.00'],
    ])
      expect(
        evaluate(
          { ...basic, parameters: { BASIC_PERCENTAGE: percentage } },
          { TARGET_GROSS: '40000' },
        ),
      ).toBe(expected);
  });

  it('rejects invalid percentages and negative gross even at zero percent', () => {
    for (const percentage of ['-0.01', '100.01'])
      expect(() =>
        validate({ ...basic, parameters: { BASIC_PERCENTAGE: percentage } }),
      ).toThrow('percentage');
    expect(() =>
      evaluate(
        { ...basic, parameters: { BASIC_PERCENTAGE: '0' } },
        { TARGET_GROSS: '-1' },
      ),
    ).toThrow('nonnegative');
    expect(() => evaluate(basic, { TARGET_GROSS: null })).toThrow();
    expect(() => evaluate(basic, {})).toThrow();
    const suppliedPercentage = { ...basic, parameters: {} };
    expect(() =>
      evaluate(suppliedPercentage, {
        TARGET_GROSS: '0',
        BASIC_PERCENTAGE: '101',
      }),
    ).toThrow('percentage');
  });

  it('supports fixed basic salary through the existing fixed rule type', () => {
    const fixed: Rule = {
      ...rule(
        'BASIC_AMOUNT',
        { BASIC_AMOUNT: 'decimal' },
        { BASIC_AMOUNT: '20000' },
      ),
      kind: 'fixed',
      currency: 'INR',
      minimum: '0',
    };
    expect(evaluate(fixed, {})).toBe('20000.00');
    expect(evaluate({ ...fixed, parameters: { BASIC_AMOUNT: '0' } }, {})).toBe(
      '0.00',
    );
    expect(() =>
      validate({ ...fixed, parameters: { BASIC_AMOUNT: '-1' } }),
    ).toThrow('nonnegative');
  });
});
