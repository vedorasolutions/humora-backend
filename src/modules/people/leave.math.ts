import { Prisma } from '@prisma/client';
import { check, uuid } from './access.js';
export const D = Prisma.Decimal;
export const iso = (d: Date) => d.toISOString().slice(0, 10);
const day = 86400000;
export function cycleStart(today: Date, month: number) {
  return new Date(
    Date.UTC(
      today.getUTCFullYear() - Number(today.getUTCMonth() + 1 < month),
      month - 1,
      1,
    ),
  );
}
export function monthAt(start: Date, i: number) {
  return new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + i, 1));
}
export function label(value: unknown, max = 1000, optional = false) {
  check(
    typeof value === 'string' &&
      (optional || value.trim()) &&
      value.length <= max,
    'Enter valid text (up to ' + max + ' characters).',
  );
  return value.trim();
}
export function flag(v: unknown) {
  check(typeof v === 'boolean', 'Expected yes or no.');
  return v;
}
export function integer(v: unknown, min = 0, max = 366) {
  check(
    typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max,
    'Expected a whole number from ' + min + ' to ' + max + '.',
  );
  return v;
}
export function decimal(v: unknown) {
  check(
    typeof v === 'string' && /^-?\d{1,4}(\.\d{1,4})?$/.test(v),
    'Use up to four decimal places.',
  );
  return new D(v);
}
export type Input = Record<string, unknown>;
export function parseRule(r: Input, allocated: boolean) {
  check(r && typeof r === 'object', 'Invalid rule.');
  const typeId = uuid(label(r.typeId)),
    annual = decimal(r.annual),
    frequency = label(r.frequency),
    rounding = label(r.rounding),
    threshold = integer(r.threshold, 1, 99);
  const min = decimal(r.min),
    max = decimal(r.max),
    full = flag(r.full),
    half = flag(r.half),
    advance = integer(r.advance),
    back = integer(r.back),
    prorate = flag(r.prorate);
  check(
    ['Annual', 'Monthly'].includes(frequency) &&
      ['Exact', 'Up', 'Down', 'Threshold'].includes(rounding),
    'Invalid allocation settings.',
  );
  check(
    allocated
      ? annual.gt(0) && annual.lte(366)
      : annual.eq(0) &&
          !prorate &&
          frequency === 'Annual' &&
          rounding === 'Exact',
    'Check the entitlement and allocation settings.',
  );
  check(
    (full || half) &&
      min.gte('.5') &&
      min.lte(max) &&
      max.lte(366) &&
      [min, max].every((x) => x.eq('.5') || x.isInteger()) &&
      (half ? min.eq('.5') : min.gte(1)) &&
      (full ? max.gte(1) : max.eq('.5')),
    'Check day eligibility and duration limits.',
  );
  check(
    !advance || !back,
    'Advance notice and backdating cannot both be required.',
  );
  return {
    typeId,
    annual: annual.toString(),
    frequency,
    rounding,
    threshold,
    min: min.toString(),
    max: max.toString(),
    full,
    half,
    advance,
    back,
    prorate,
    attachment: flag(r.attachment),
    sandwich: flag(r.sandwich),
  };
}
export type Rule = ReturnType<typeof parseRule>;
export function credits(rule: Rule, start: Date, joined: Date, today: Date) {
  const end = monthAt(start, 12),
    from = joined > start ? joined : start;
  const cap = new D(rule.annual),
    result: { period: Date; amount: Prisma.Decimal }[] = [];
  let granted = new D(0);
  for (let i = 0; i < 12; i++) {
    const period = monthAt(start, i),
      next = monthAt(start, i + 1);
    if (period > today || from > today || from >= next) continue;
    const annual = rule.frequency === 'Annual';
    const elapsed = rule.prorate
      ? (annual ? end : next).getTime() - from.getTime()
      : annual
        ? 12
        : i + 1;
    const total = rule.prorate ? end.getTime() - start.getTime() : 12;
    const target = cap.mul(elapsed).div(total);
    const rounded =
      rule.rounding === 'Exact'
        ? target.toDecimalPlaces(4)
        : rule.rounding === 'Up'
          ? target.ceil()
          : rule.rounding === 'Down'
            ? target.floor()
            : target
                .floor()
                .plus(
                  Number(
                    target.minus(target.floor()).mul(100).gte(rule.threshold),
                  ),
                );
    const cumulative = D.min(cap, rounded);
    if (cumulative.gt(granted))
      result.push({ period, amount: cumulative.minus(granted) });
    granted = cumulative;
    if (annual) break;
  }
  return result;
}
export function duration(
  rule: Rule,
  start: Date,
  end: Date,
  part: string,
  today: Date,
  off: number[],
  holidays: Set<string>,
) {
  check(
    end >= start && end.getTime() - start.getTime() < 366 * day,
    'Invalid date range.',
  );
  check(
    part === 'Full'
      ? rule.full
      : rule.half && ['AM', 'PM'].includes(part) && +start === +end,
    'Day selection is not eligible.',
  );
  const lead = (+start - +today) / day;
  check(
    lead >= rule.advance - rule.back,
    'Check advance notice or backdating limits.',
  );
  const dates: Date[] = [];
  for (let t = +start; t <= +end; t += day) {
    const d = new Date(t);
    if (!off.includes(d.getUTCDay() || 7) && !holidays.has(iso(d)))
      dates.push(d);
  }
  check(dates.length, 'Select at least one working day.');
  const count = rule.sandwich
    ? 1 + (+dates[dates.length - 1] - +dates[0]) / day
    : dates.length;
  const days = new D(part === 'Full' ? count : '0.5');
  check(
    days.gte(rule.min) && days.lte(rule.max),
    'Allowed duration is ' + rule.min + ' to ' + rule.max + ' days.',
  );
  return days;
}
export function totals(
  entries: { kind: string; amount: Prisma.Decimal }[],
  allocated: boolean,
) {
  const sum = (...kinds: string[]) =>
    entries.reduce(
      (n, e) => (kinds.includes(e.kind) ? n.plus(e.amount) : n),
      new D(0),
    );
  const entitlement = sum('Credit'),
    adjustments = sum('Adjustment'),
    used = sum('Use', 'Restore'),
    reserved = sum('Reserve', 'Release');
  const available = allocated
    ? entitlement.plus(adjustments).minus(used).minus(reserved)
    : null;
  check(!available?.lt(0), 'Insufficient available leave.');
  return { entitlement, adjustments, used, reserved, available };
}
export function transition(
  status: string,
  cancelling: boolean,
  action: string,
  days: Prisma.Decimal,
) {
  const pending = status === 'Pending';
  if (action === 'Request cancellation') {
    check(status === 'Approved' && !cancelling, 'Cancellation unavailable.');
    return { status, cancelling: true, entries: [], release: false };
  }
  check(pending || (status === 'Approved' && cancelling), 'Already decided.');
  const approve = action === 'Approve',
    withdraw = action === 'Withdraw';
  check(
    approve || action === 'Reject' || (withdraw && pending),
    'Invalid action.',
  );
  const entries = pending ? [{ kind: 'Release', amount: days.neg() }] : [];
  if (approve)
    entries.push({
      kind: pending ? 'Use' : 'Restore',
      amount: pending ? days : days.neg(),
    });
  return {
    status: pending
      ? approve
        ? 'Approved'
        : withdraw
          ? 'Withdrawn'
          : 'Rejected'
      : approve
        ? 'Cancelled'
        : 'Approved',
    cancelling: false,
    entries,
    release: pending !== approve,
  };
}
