import { Decimal } from '../formulas/engine.js';
import { check } from '../people/access.js';

export const categories = [
  'EARNING',
  'EMPLOYEE_DEDUCTION',
  'EMPLOYER_CONTRIBUTION',
  'OTHER_CTC',
] as const;
export type Category = (typeof categories)[number];
export type InputType = 'decimal' | 'list' | 'text';
export type Binding =
  { input: string } | { component: string } | { components: string[] };
export type Bindings = Record<string, Binding>;
export type Formula = {
  inputs: Record<string, InputType>;
  calculate: (inputs: Record<string, unknown>) => string;
};
export type Line = {
  code: string;
  name: string;
  category: Category;
  proratable: boolean;
  componentId: string;
  formulaVersionId: string;
  bindings: Bindings;
  formula: Formula;
};
export const totalSpecs = {
  gross: { code: 'SAL-011', inputs: { EARNING_COMPONENTS: 'list' } },
  deductions: { code: 'DED-006', inputs: { APPLICABLE_DEDUCTIONS: 'list' } },
  net: {
    code: 'DED-007',
    inputs: { GROSS_PAYABLE_EARNINGS: 'decimal', TOTAL_DEDUCTIONS: 'decimal' },
  },
  annualCtc: { code: 'SAL-013', inputs: { ANNUAL_CTC_COMPONENTS: 'list' } },
  monthlyCtc: { code: 'SAL-001', inputs: { ANNUAL_CTC: 'decimal' } },
} as const;
export type TotalKey = keyof typeof totalSpecs;
export type Totals = Record<TotalKey, Formula>;
export function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
export function code(value: unknown): string {
  check(
    typeof value === 'string' && /^[A-Z][A-Z0-9_]{0,39}$/.test(value),
    'Use an uppercase code of up to 40 characters',
  );
  return value;
}
export function money(value: string, precision: number) {
  check(
    typeof value === 'string' && /^-?\d{1,40}(\.\d{1,20})?$/.test(value),
    'Invalid decimal result',
  );
  const number = new Decimal(value);
  check(
    number.isFinite() && number.gte(0) && number.lt('1e30'),
    'Salary amount must be nonnegative and bounded',
  );
  return number.toFixed(precision);
}
export function plan(lines: Line[]) {
  check(
    lines.length > 0 && lines.length <= 100,
    'Structure requires 1–100 components',
  );
  const byCode = new Map(lines.map((line) => [line.code, line]));
  check(byCode.size === lines.length, 'Duplicate component code');
  const inputs: Record<string, InputType> = Object.create(null);
  const dependencies = new Map<string, string[]>();
  for (const line of lines) {
    check(object(line.bindings), 'Component bindings required');
    const required = Object.entries(line.formula.inputs).filter(
      ([key]) => key !== 'manualAuthorizer',
    );
    check(
      Object.keys(line.bindings).length === required.length,
      'Bind every formula input: ' + line.code,
    );
    const refs: string[] = [];
    for (const [key, type] of required) {
      const binding = line.bindings[key];
      check(
        object(binding) && Object.keys(binding).length === 1,
        'Invalid binding: ' + line.code + '.' + key,
      );
      if ('input' in binding) {
        const name = code(binding.input);
        check(
          !Object.hasOwn(inputs, name) || inputs[name] === type,
          'Conflicting input type: ' + name,
        );
        inputs[name] = type;
      } else if ('component' in binding) {
        check(type === 'decimal', 'Component reference requires decimal input');
        refs.push(code(binding.component));
      } else {
        check(
          type === 'list' &&
            'components' in binding &&
            Array.isArray(binding.components) &&
            binding.components.length <= 100,
          'Component list requires list input',
        );
        const list = binding.components.map(code);
        check(
          new Set(list).size === list.length,
          'Duplicate component in list',
        );
        refs.push(...list);
      }
    }
    dependencies.set(line.code, refs);
  }
  const visiting = new Set<string>(),
    done = new Set<string>(),
    order: Line[] = [];
  function visit(key: string) {
    check(!visiting.has(key), 'Circular component dependency: ' + key);
    if (done.has(key)) return;
    const line = byCode.get(key);
    check(line, 'Unknown component dependency: ' + key);
    visiting.add(key);
    dependencies.get(key)!.forEach(visit);
    visiting.delete(key);
    done.add(key);
    order.push(line);
  }
  lines.forEach((line) => visit(line.code));
  check(
    lines.some((line) => line.category === 'EARNING'),
    'At least one earning component required',
  );
  return { order, inputs };
}
export function calculateSalary(
  lines: Line[],
  totals: Totals,
  inputs: Record<string, unknown>,
  precision: number,
  actorId: string,
  monthlyUnits?: number,
) {
  const configuration = plan(lines);
  check(
    object(inputs) &&
      Object.keys(inputs).length === Object.keys(configuration.inputs).length,
    'Supply every salary input',
  );
  for (const [key, type] of Object.entries(configuration.inputs)) {
    check(Object.hasOwn(inputs, key), 'Missing salary input: ' + key);
    const value = inputs[key];
    if (type === 'text')
      check(
        typeof value === 'string' &&
          value.trim().length > 0 &&
          value.length <= 500,
        'Invalid text input: ' + key,
      );
    else if (type === 'list')
      check(
        Array.isArray(value) &&
          value.length <= 10000 &&
          value.every(
            (v) => typeof v === 'string' && /^-?\d{1,30}(\.\d{1,20})?$/.test(v),
          ),
        'Invalid decimal list: ' + key,
      );
    else
      check(
        typeof value === 'string' && /^-?\d{1,30}(\.\d{1,20})?$/.test(value),
        'Invalid decimal input: ' + key,
      );
  }
  const values: Record<string, string> = Object.create(null);
  const amounts: Record<Category, string[]> = {
    EARNING: [],
    EMPLOYEE_DEDUCTION: [],
    EMPLOYER_CONTRIBUTION: [],
    OTHER_CTC: [],
  };
  const components = configuration.order.map((line) => {
    const formulaInputs: Record<string, unknown> = Object.create(null);
    for (const [key, binding] of Object.entries(line.bindings)) {
      formulaInputs[key] =
        'input' in binding
          ? inputs[binding.input]
          : 'component' in binding
            ? values[binding.component]
            : binding.components.map((c) => values[c]);
    }
    if (Object.hasOwn(line.formula.inputs, 'manualAuthorizer'))
      formulaInputs.manualAuthorizer = actorId;
    const unitAmount = money(line.formula.calculate(formulaInputs), precision);
    const amount =
      monthlyUnits === undefined
        ? unitAmount
        : money(
            new Decimal(unitAmount).times(monthlyUnits).toString(),
            precision,
          );
    values[line.code] = unitAmount;
    amounts[line.category].push(amount);
    return {
      code: line.code,
      name: line.name,
      category: line.category,
      proratable: line.proratable,
      componentId: line.componentId,
      formulaVersionId: line.formulaVersionId,
      amount,
      ...(monthlyUnits === undefined ? {} : { unitAmount }),
    };
  });
  const sum = (list: string[]) =>
    list.reduce((total, v) => total.plus(v), new Decimal(0)).toFixed(precision);
  const gross = money(
    totals.gross.calculate({ EARNING_COMPONENTS: amounts.EARNING }),
    precision,
  );
  const deductions = money(
    totals.deductions.calculate({
      APPLICABLE_DEDUCTIONS: amounts.EMPLOYEE_DEDUCTION,
    }),
    precision,
  );
  const employerContributions = sum(amounts.EMPLOYER_CONTRIBUTION);
  const otherCtc = sum(amounts.OTHER_CTC);
  const net = money(
    totals.net.calculate({
      GROSS_PAYABLE_EARNINGS: gross,
      TOTAL_DEDUCTIONS: deductions,
    }),
    precision,
  );
  // Annualization is a unit conversion for the monthly salary setup cycle.
  const annualComponents = [
    ...amounts.EARNING,
    ...amounts.EMPLOYER_CONTRIBUTION,
    ...amounts.OTHER_CTC,
  ].map((amount) => new Decimal(amount).times(12).toFixed(precision));
  const annualCtc = money(
    totals.annualCtc.calculate({ ANNUAL_CTC_COMPONENTS: annualComponents }),
    precision,
  );
  const monthlyCtc = money(
    totals.monthlyCtc.calculate({ ANNUAL_CTC: annualCtc }),
    precision,
  );
  // Reconcile approved totals with the category ledger, including tenant overrides.
  check(
    gross === sum(amounts.EARNING) &&
      deductions === sum(amounts.EMPLOYEE_DEDUCTION),
    'Formula totals do not reconcile with component categories',
  );
  check(
    new Decimal(gross).minus(deductions).eq(net),
    'Net salary does not reconcile',
  );
  check(
    annualCtc === sum(annualComponents) &&
      monthlyCtc ===
        sum([
          ...amounts.EARNING,
          ...amounts.EMPLOYER_CONTRIBUTION,
          ...amounts.OTHER_CTC,
        ]),
    'CTC does not reconcile',
  );
  return {
    components,
    gross,
    employeeDeductions: deductions,
    employerContributions,
    otherCtc,
    net,
    monthlyCtc,
    annualCtc,
  };
}
