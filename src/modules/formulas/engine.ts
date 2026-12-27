import { Prisma } from '@prisma/client';
import { BadRequestException } from '@nestjs/common';

export const Decimal = Prisma.Decimal.clone({
  precision: 50,
  rounding: Prisma.Decimal.ROUND_HALF_UP,
});
type D = Prisma.Decimal;
type Value = D | D[] | boolean;
export type Rule = {
  kind: string;
  expression: string;
  variables: Record<string, 'decimal' | 'list'>;
  parameters: Record<string, string>;
  dependencies: Record<string, string>;
  precision: number;
  tests: { inputs: Record<string, unknown>; expected: string }[];
  currency?: string;
  minimum?: string;
  maximum?: string;
  slabs?: { min: string; max: string; value: string }[];
};
export function ensure(condition: unknown, message: string): asserts condition {
  if (!condition) throw new BadRequestException(message);
}
function decimal(value: unknown): D {
  ensure(
    typeof value === 'string' && /^-?\d{1,30}(\.\d{1,20})?$/.test(value),
    'Expected decimal string',
  );
  return new Decimal(value);
}
function scalar(value: Value): D {
  ensure(Decimal.isDecimal(value), 'Expected scalar decimal');
  return value as D;
}
type Node = { token: string; children: Node[] };
function parse(expression: string): Node {
  ensure(
    typeof expression === 'string' && expression.length <= 2000,
    'Invalid expression length',
  );
  const tokens =
    expression.match(
      /\d+(?:\.\d+)?|[A-Z_][A-Z_0-9]*|>=|<=|==|!=|[+*/(),<>-]|\s+/g,
    ) ?? [];
  ensure(tokens.join('') === expression, 'Invalid expression token');
  const parts = tokens.filter((t) => !/^\s+$/.test(t));
  ensure(parts.length <= 300, 'Expression too complex');
  let index = 0;
  function atom(): Node {
    const token = parts[index++];
    ensure(token, 'Unexpected end of expression');
    if (token === '-') return { token: 'NEG', children: [atom()] };
    if (token === '(') {
      const node = binary(0);
      ensure(parts[index++] === ')', 'Expected closing parenthesis');
      return node;
    }
    ensure(/^(\d|[A-Z_])/.test(token), 'Expected value');
    const children: Node[] = [];
    if (parts[index] === '(') {
      index++;
      children.push(binary(0));
      while (parts[index] === ',') {
        index++;
        children.push(binary(0));
      }
      ensure(parts[index++] === ')', 'Expected closing parenthesis');
      return { token: 'CALL:' + token, children };
    }
    return { token, children };
  }
  const precedence: Record<string, number> = {
    '==': 1,
    '!=': 1,
    '>': 1,
    '<': 1,
    '>=': 1,
    '<=': 1,
    '+': 2,
    '-': 2,
    '*': 3,
    '/': 3,
  };
  function binary(min: number): Node {
    let node = atom();
    while (
      Object.hasOwn(precedence, parts[index]) &&
      precedence[parts[index]] >= min
    ) {
      const token = parts[index++];
      node = { token, children: [node, binary(precedence[token] + 1)] };
    }
    return node;
  }
  const root = binary(0);
  ensure(index === parts.length, 'Unexpected trailing token');
  return root;
}
type Type = 'decimal' | 'list' | 'boolean';
function typeOf(node: Node, vars: Rule['variables']): Type {
  const { token, children } = node;
  if (!children.length) {
    if (/^\d/.test(token)) {
      decimal(token);
      return 'decimal';
    }
    ensure(Object.hasOwn(vars, token), 'Unknown variable: ' + token);
    return vars[token];
  }
  const types = children.map((c) => typeOf(c, vars));
  if (token === 'CALL:IF') {
    ensure(
      types.length === 3 && types[0] === 'boolean' && types[1] === types[2],
      'Invalid IF types',
    );
    return types[1];
  }
  if (token === 'CALL:COUNT_ELIGIBLE_DAYS') {
    ensure(
      types.length === 3 &&
        types[0] === 'decimal' &&
        types[1] === 'decimal' &&
        types[2] === 'list',
      'Expected start, end and eligible day list',
    );
    return 'decimal';
  }
  if (['CALL:SUM', 'CALL:COUNT'].includes(token)) {
    ensure(types.length === 1 && types[0] === 'list', 'Expected list');
    return 'decimal';
  }
  ensure(
    types.every((t) => t === 'decimal'),
    'Expected decimal operands',
  );
  if (['CALL:MIN', 'CALL:MAX'].includes(token))
    ensure(types.length >= 1, 'Expected arguments');
  else if (['CALL:FLOOR', 'CALL:CEIL', 'NEG'].includes(token))
    ensure(types.length === 1, 'Expected one argument');
  else if (
    [
      'CALL:ROUND',
      '+',
      '-',
      '*',
      '/',
      '>',
      '<',
      '>=',
      '<=',
      '==',
      '!=',
    ].includes(token)
  )
    ensure(types.length === 2, 'Expected two arguments');
  else ensure(false, 'Unknown function: ' + token);
  return ['>', '<', '>=', '<=', '==', '!='].includes(token)
    ? 'boolean'
    : 'decimal';
}
function run(node: Node, values: Record<string, Value>): Value {
  const { token, children } = node;
  if (!children.length)
    return /^\d/.test(token) ? decimal(token) : values[token];
  if (token === 'CALL:IF')
    return run(children[run(children[0], values) === true ? 1 : 2], values);
  const args = children.map((c) => run(c, values));
  if (token === 'CALL:SUM')
    return (args[0] as D[]).reduce((a, b) => a.plus(b), new Decimal(0));
  if (token === 'CALL:COUNT')
    return new Decimal(new Set((args[0] as D[]).map((v) => v.toString())).size);
  if (token === 'CALL:COUNT_ELIGIBLE_DAYS') {
    const start = scalar(args[0]),
      end = scalar(args[1]);
    ensure(
      start.isInteger() && end.isInteger(),
      'Expected integer date ordinals',
    );
    const days = args[2] as D[];
    ensure(
      days.every((d) => d.isInteger()),
      'Expected integer date ordinals',
    );
    return new Decimal(
      new Set(
        days.filter((d) => d.gte(start) && d.lte(end)).map((d) => d.toString()),
      ).size,
    );
  }
  const numbers = args.map(scalar),
    [a, b] = numbers;
  switch (token) {
    case '+':
      return a.plus(b);
    case '-':
      return a.minus(b);
    case '*':
      return a.times(b);
    case '/':
      ensure(!b.isZero(), 'Division by zero');
      return a.div(b);
    case 'NEG':
      return a.negated();
    case '>':
      return a.gt(b);
    case '<':
      return a.lt(b);
    case '>=':
      return a.gte(b);
    case '<=':
      return a.lte(b);
    case '==':
      return a.eq(b);
    case '!=':
      return !a.eq(b);
    case 'CALL:MIN':
      return Decimal.min(...numbers);
    case 'CALL:MAX':
      return Decimal.max(...numbers);
    case 'CALL:FLOOR':
      return a.floor();
    case 'CALL:CEIL':
      return a.ceil();
    case 'CALL:ROUND':
      ensure(
        b.isInteger() && b.gte(0) && b.lte(20),
        'Invalid rounding precision',
      );
      return a.toDecimalPlaces(b.toNumber());
    default:
      throw new BadRequestException('Unknown operation');
  }
}
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
export function validate(rule: Rule) {
  ensure(
    record(rule) &&
      [
        'fixed',
        'percentage',
        'formula',
        'conditional',
        'slab',
        'manual',
      ].includes(rule.kind),
    'Invalid rule kind',
  );
  ensure(
    record(rule.variables) &&
      record(rule.parameters) &&
      record(rule.dependencies),
    'Invalid rule mappings',
  );
  ensure(
    Number.isInteger(rule.precision) &&
      rule.precision >= 0 &&
      rule.precision <= 20,
    'Invalid precision',
  );
  ensure(
    Array.isArray(rule.tests) && rule.tests.length <= 100,
    'Invalid tests',
  );
  ensure(Object.keys(rule.variables).length <= 100, 'Too many variables');
  for (const test of rule.tests) {
    ensure(record(test) && record(test.inputs), 'Invalid test case');
    decimal(test.expected);
  }
  for (const [key, type] of Object.entries(rule.variables))
    ensure(
      /^[A-Z][A-Z_0-9]*$/.test(key) && ['decimal', 'list'].includes(type),
      'Invalid variable declaration',
    );
  for (const [key, value] of Object.entries(rule.parameters)) {
    ensure(rule.variables[key] === 'decimal', 'Invalid parameter');
    const number = decimal(value);
    if (key === 'BASIC_PERCENTAGE')
      ensure(
        number.gte(0) && number.lte(100),
        'Basic percentage must be between zero and 100',
      );
    if (key === 'BASIC_AMOUNT')
      ensure(number.gte(0), 'Basic amount must be nonnegative');
  }
  for (const [key, code] of Object.entries(rule.dependencies))
    ensure(
      rule.variables[key] === 'decimal' &&
        !Object.hasOwn(rule.parameters, key) &&
        /^[A-Z]+-\d{3}$/.test(code),
      'Invalid dependency',
    );
  if (rule.minimum !== undefined) decimal(rule.minimum);
  if (rule.maximum !== undefined) decimal(rule.maximum);
  if (rule.minimum !== undefined && rule.maximum !== undefined)
    ensure(
      decimal(rule.minimum).lte(decimal(rule.maximum)),
      'Invalid output range',
    );
  const tree = parse(rule.expression);
  if (rule.kind === 'fixed')
    ensure(
      typeof rule.currency === 'string' && /^[A-Z]{3}$/.test(rule.currency),
      'Fixed rules require currency',
    );
  if (rule.kind === 'fixed')
    ensure(
      Object.keys(rule.variables).every((k) =>
        Object.hasOwn(rule.parameters, k),
      ),
      'Fixed rules require stored parameters',
    );
  if (rule.kind === 'percentage')
    ensure(
      (tree.token === '*' && tree.children.length === 2) ||
        (tree.token === '/' &&
          tree.children[0]?.token === '*' &&
          tree.children[1]?.token === '100' &&
          tree.children[1].children.length === 0),
      'Percentage rules require base multiplied by rate or percentage divided by 100',
    );
  if (rule.kind === 'conditional')
    ensure(
      tree.token === 'CALL:IF',
      'Conditional rules require IF with fallback',
    );
  if (rule.kind === 'manual')
    ensure(
      tree.children.length === 0 &&
        Object.hasOwn(rule.variables, tree.token) &&
        !Object.hasOwn(rule.parameters, tree.token) &&
        !Object.hasOwn(rule.dependencies, tree.token),
      'Manual rules require an explicit input',
    );
  ensure(typeOf(tree, rule.variables) === 'decimal', 'Expected decimal result');
  if (rule.kind === 'slab') {
    ensure(
      Array.isArray(rule.slabs) &&
        rule.slabs.length > 0 &&
        rule.slabs.length <= 100,
      'Invalid slabs',
    );
    let previous: D | undefined;
    for (const slab of rule.slabs) {
      ensure(record(slab), 'Invalid slab');
      const min = decimal(slab.min),
        max = decimal(slab.max);
      decimal(slab.value);
      ensure(
        min.lt(max) && (!previous || min.gte(previous)),
        'Overlapping or invalid slab',
      );
      previous = max;
    }
  }
  return tree;
}
export function evaluate(
  rule: Rule,
  inputs: Record<string, unknown>,
  resolved: Record<string, string> = {},
) {
  const tree = validate(rule);
  ensure(record(inputs), 'Invalid inputs');
  const values: Record<string, Value> = Object.create(null);
  if (rule.kind === 'manual') {
    ensure(
      typeof inputs.manualAuthorizer === 'string' &&
        inputs.manualAuthorizer.trim().length > 0 &&
        inputs.manualAuthorizer.length <= 200,
      'Manual authorizer required',
    );
    ensure(
      typeof inputs.manualReason === 'string' &&
        inputs.manualReason.trim().length > 0 &&
        inputs.manualReason.length <= 500,
      'Manual reason required',
    );
  }
  for (const key of Object.keys(inputs))
    ensure(
      (rule.kind === 'manual' &&
        ['manualAuthorizer', 'manualReason'].includes(key)) ||
        (Object.hasOwn(rule.variables, key) &&
          !Object.hasOwn(rule.parameters, key) &&
          !Object.hasOwn(rule.dependencies, key)),
      'Unexpected input: ' + key,
    );
  for (const [key, type] of Object.entries(rule.variables)) {
    const value = rule.parameters[key] ?? resolved[key] ?? inputs[key];
    if (type === 'list') {
      ensure(
        Array.isArray(value) && value.length <= 10000,
        'Expected bounded list: ' + key,
      );
      values[key] = value.map(decimal);
    } else {
      const number = decimal(value);
      if (key === 'ANNUAL_CTC')
        ensure(number.gte(0), 'Annual CTC must be nonnegative');
      if (
        [
          'MONTHLY_CTC',
          'NON_GROSS_CTC_COMPONENTS',
          'EMPLOYER_CONTRIBUTIONS',
          'OTHER_CTC_COSTS',
        ].includes(key)
      )
        ensure(number.gte(0), 'CTC amount must be nonnegative: ' + key);
      if (key === 'TARGET_GROSS' || key === 'BASIC_AMOUNT')
        ensure(number.gte(0), 'Salary amount must be nonnegative: ' + key);
      if (key === 'BASIC_PERCENTAGE')
        ensure(
          number.gte(0) && number.lte(100),
          'Basic percentage must be between zero and 100',
        );
      if (key.endsWith('_RATE') && key !== 'HOURLY_RATE')
        ensure(
          number.gte(0) && number.lte(1),
          'Rate must be between zero and one: ' + key,
        );
      if (
        [
          'SALARY_DAYS',
          'STANDARD_MONTHLY_HOURS',
          'ELIGIBLE_WORKING_DAYS',
          'REMAINING_PERIODS',
          'PENALTY_GROUP',
        ].includes(key)
      )
        ensure(number.gt(0), 'Positive divisor required: ' + key);
      values[key] = number;
    }
  }
  let result = scalar(run(tree, values));
  if (rule.kind === 'slab') {
    const slab = rule.slabs?.find(
      (s) => result.gte(decimal(s.min)) && result.lt(decimal(s.max)),
    );
    ensure(slab, 'No matching slab');
    result = decimal(slab.value);
  }
  if (rule.minimum !== undefined)
    ensure(result.gte(decimal(rule.minimum)), 'Result below allowed minimum');
  if (rule.maximum !== undefined)
    ensure(result.lte(decimal(rule.maximum)), 'Result above allowed maximum');
  ensure(result.isFinite() && result.abs().lt('1e40'), 'Result out of range');
  return result.toFixed(rule.precision);
}
export function validateGraph(graph: Record<string, Rule>) {
  const visiting = new Set<string>(),
    done = new Set<string>();
  function visit(code: string) {
    ensure(!visiting.has(code), 'Circular dependency: ' + code);
    if (done.has(code)) return;
    ensure(Object.hasOwn(graph, code), 'Missing dependency: ' + code);
    visiting.add(code);
    for (const dependency of Object.values(graph[code].dependencies))
      visit(dependency);
    visiting.delete(code);
    done.add(code);
  }
  Object.keys(graph).forEach(visit);
}
