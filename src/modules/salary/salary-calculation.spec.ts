import { describe, expect, it } from 'vitest';
import { evaluate, type Rule } from '../formulas/engine.js';
import {
  calculateSalary,
  plan,
  type Line,
  type Formula,
  type Totals,
} from './salary-calculation.js';

function formula(
  expression: string,
  variables: Rule['variables'],
  parameters: Rule['parameters'] = {},
): Formula {
  const rule: Rule = {
    kind: 'formula',
    expression,
    variables,
    parameters,
    dependencies: {},
    precision: 2,
    tests: [],
  };
  return {
    inputs: Object.fromEntries(
      Object.entries(variables).filter(([key]) => !(key in parameters)),
    ),
    calculate: (inputs) => evaluate(rule, inputs),
  };
}
const totals: Totals = {
  gross: formula('SUM(EARNING_COMPONENTS)', { EARNING_COMPONENTS: 'list' }),
  deductions: formula('SUM(APPLICABLE_DEDUCTIONS)', {
    APPLICABLE_DEDUCTIONS: 'list',
  }),
  net: formula('GROSS_PAYABLE_EARNINGS - TOTAL_DEDUCTIONS', {
    GROSS_PAYABLE_EARNINGS: 'decimal',
    TOTAL_DEDUCTIONS: 'decimal',
  }),
  annualCtc: formula('SUM(ANNUAL_CTC_COMPONENTS)', {
    ANNUAL_CTC_COMPONENTS: 'list',
  }),
  monthlyCtc: formula('ANNUAL_CTC / 12', { ANNUAL_CTC: 'decimal' }),
};
const line = (
  code: string,
  category: Line['category'],
  rule: Formula,
  bindings: Line['bindings'] = {},
): Line => ({
  code,
  name: code,
  category,
  proratable: category === 'EARNING',
  componentId: code,
  formulaVersionId: code,
  formula: rule,
  bindings,
});
const basic = line(
  'BASIC',
  'EARNING',
  formula(
    'TARGET_GROSS * BASIC_PERCENTAGE / 100',
    { TARGET_GROSS: 'decimal', BASIC_PERCENTAGE: 'decimal' },
    { BASIC_PERCENTAGE: '50' },
  ),
  { TARGET_GROSS: { input: 'TARGET_GROSS' } },
);
const hra = line(
  'HRA',
  'EARNING',
  formula(
    'BASIC * HRA_RATE',
    { BASIC: 'decimal', HRA_RATE: 'decimal' },
    { HRA_RATE: '0.40' },
  ),
  { BASIC: { component: 'BASIC' } },
);
describe('salary setup calculations', () => {
  it('evaluates pinned component formulas in dependency order and segregates CTC and deductions', () => {
    const deduction = line(
      'LOAN',
      'EMPLOYEE_DEDUCTION',
      formula('MIN(EMI, BALANCE)', { EMI: 'decimal', BALANCE: 'decimal' }),
      { EMI: { input: 'EMI' }, BALANCE: { input: 'BALANCE' } },
    );
    const employer = line(
      'EMPLOYER',
      'EMPLOYER_CONTRIBUTION',
      formula('1600', {}),
    );
    const other = line('OTHER', 'OTHER_CTC', formula('1500', {}));
    const result = calculateSalary(
      [hra, deduction, employer, other, basic],
      totals,
      { TARGET_GROSS: '50000', EMI: '1000', BALANCE: '2000' },
      2,
      'actor',
    );
    expect(result).toMatchObject({
      gross: '35000.00',
      employeeDeductions: '1000.00',
      employerContributions: '1600.00',
      otherCtc: '1500.00',
      net: '34000.00',
      monthlyCtc: '38100.00',
      annualCtc: '457200.00',
    });
    expect(result.components.findIndex((c) => c.code === 'BASIC')).toBeLessThan(
      result.components.findIndex((c) => c.code === 'HRA'),
    );
    expect(result.components.find((c) => c.code === 'BASIC')?.proratable).toBe(
      true,
    );
  });
  it('supports explicit list dependencies and precise decimal aggregation', () => {
    const a = line('A', 'EARNING', formula('0.10', {}));
    const b = line('B', 'EARNING', formula('0.20', {}));
    const c = line(
      'C',
      'EMPLOYER_CONTRIBUTION',
      formula('SUM(BASES)', { BASES: 'list' }),
      { BASES: { components: ['A', 'B'] } },
    );
    const result = calculateSalary([c, b, a], totals, {}, 2, 'actor');
    expect(result.gross).toBe('0.30');
    expect(result.employerContributions).toBe('0.30');
    expect(result.monthlyCtc).toBe('0.60');
  });
  it('rejects circular, missing, duplicate and incompatible component references', () => {
    expect(() => plan([hra])).toThrow('Unknown component dependency');
    expect(() => plan([basic, basic])).toThrow('Duplicate component code');
    expect(() =>
      plan([
        { ...basic, bindings: { TARGET_GROSS: { component: 'HRA' } } },
        hra,
      ]),
    ).toThrow('Circular');
    expect(() =>
      plan([basic, { ...hra, bindings: { BASIC: { components: ['BASIC'] } } }]),
    ).toThrow('Component list');
  });
  it('rejects missing inputs and totals that violate category reconciliation', () => {
    expect(() => calculateSalary([basic], totals, {}, 2, 'actor')).toThrow(
      'Supply every salary input',
    );
    expect(() =>
      calculateSalary(
        [basic],
        { ...totals, gross: formula('0', { EARNING_COMPONENTS: 'list' }) },
        { TARGET_GROSS: '50000' },
        2,
        'actor',
      ),
    ).toThrow('reconcile');
  });
  it('supplies authenticated manual authorizer and retains manual reason', () => {
    const manual: Formula = {
      inputs: {
        AMOUNT: 'decimal',
        manualAuthorizer: 'text',
        manualReason: 'text',
      },
      calculate: (inputs) => {
        expect(inputs.manualAuthorizer).toBe('reviewed-actor');
        expect(inputs.manualReason).toBe('Agreed allowance');
        return '25.00';
      },
    };
    const result = calculateSalary(
      [
        line('MANUAL', 'EARNING', manual, {
          AMOUNT: { input: 'AMOUNT' },
          manualReason: { input: 'REASON' },
        }),
      ],
      totals,
      { AMOUNT: '25', REASON: 'Agreed allowance' },
      2,
      'reviewed-actor',
    );
    expect(result.gross).toBe('25.00');
  });
});
