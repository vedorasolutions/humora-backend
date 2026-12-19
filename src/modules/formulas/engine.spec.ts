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
