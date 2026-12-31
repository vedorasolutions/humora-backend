import { Prisma } from '@prisma/client';
import { check, uuid, date } from './access.js';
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
function scopeIds(value: unknown, required: boolean) {
  check(
    Array.isArray(value) &&
      value.length <= 500 &&
      (!required || value.length > 0),
    'Select applicable master records.',
  );
  const ids = value.map((id) => uuid(label(id)));
  check(new Set(ids).size === ids.length, 'Duplicate policy scope selection.');
  return ids;
}
function approvalStages(value: unknown) {
  if (value === undefined) return undefined;
  check(
    Array.isArray(value) && value.length > 0 && value.length <= 20,
    'Choose one to twenty approval levels.',
  );
  return value.map((stage) => {
    check(stage && typeof stage === 'object', 'Invalid approval level.');
    const primary = label(stage.primary, 256);
    const fallback = label(stage.fallback ?? '', 256, true);
    check(
      primary !== fallback,
      'Choose distinct primary and fallback approvers.',
    );
    return { primary, fallback };
  });
}
function approvalBands(value: unknown) {
  if (value === undefined) return undefined;
  check(
    Array.isArray(value) && value.length >= 1 && value.length <= 20,
    'Configure one to twenty approval duration bands.',
  );
  let previous = new D(0);
  return value.map((band, index) => {
    check(band && typeof band === 'object', 'Invalid approval duration band.');
    const maximum = band.maximum === null ? null : decimal(band.maximum);
    check(
      index === value.length - 1
        ? maximum === null
        : !!maximum && maximum.gt(previous),
      'Duration bands must be ascending with the final band unrestricted.',
    );
    if (maximum) previous = maximum;
    const stages = approvalStages(band.stages);
    check(stages, 'Approval duration band requires approval levels.');
    return { maximum: maximum?.toString() ?? null, stages };
  });
}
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
  const earned = [
    'Working hours',
    'Working days',
    'Service duration',
    'Overtime',
    'Formula based',
  ].includes(frequency);
  const accrual = earned
    ? {
        threshold: decimal(r.earningThreshold).toString(),
        quantity: decimal(r.earningQuantity).toString(),
        proportional: flag(r.proportional),
        includeHoliday: flag(r.includeHoliday),
        includeWeeklyOff: flag(r.includeWeeklyOff),
        includeOvertime:
          r.includeOvertime === undefined ? false : flag(r.includeOvertime),
        ...(frequency === 'Formula based'
          ? { formulaVersionId: uuid(label(r.formulaVersionId)) }
          : {}),
        includePaidLeave:
          r.includePaidLeave === undefined ? false : flag(r.includePaidLeave),
      }
    : undefined;
  if (accrual)
    check(
      new D(accrual.threshold).gt(0) &&
        new D(accrual.quantity).gt(0) &&
        !prorate,
      'Earned leave requires a positive ratio and no joining proration.',
    );
  check(
    (earned || ['Annual', 'Monthly', 'Manual'].includes(frequency)) &&
      ['Exact', 'Up', 'Down', 'Threshold'].includes(rounding),
    'Invalid allocation settings.',
  );
  check(
    allocated
      ? frequency === 'Manual'
        ? annual.eq(0) && !prorate
        : annual.gt(0) && annual.lte(366)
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
  const application =
    r.advanceAllowed !== undefined
      ? {
          advanceAllowed: flag(r.advanceAllowed),
          retrospectiveAllowed: flag(r.retrospectiveAllowed),
          maxAdvanceDays:
            r.maxAdvanceDays === undefined || r.maxAdvanceDays === ''
              ? null
              : integer(r.maxAdvanceDays),
          cancellationAllowed: flag(r.cancellationAllowed),
          negativeLimit:
            r.negativeLimit === undefined || r.negativeLimit === ''
              ? '0'
              : decimal(r.negativeLimit).toString(),
          maxApplications:
            r.maxApplications === undefined || r.maxApplications === ''
              ? null
              : integer(r.maxApplications, 1, 366),
          attachmentAfterDays:
            r.attachmentAfterDays === undefined || r.attachmentAfterDays === ''
              ? null
              : decimal(r.attachmentAfterDays).toString(),
        }
      : undefined;
  if (application) {
    check(
      new D(application.negativeLimit).gte(0) &&
        (!application.attachmentAfterDays ||
          new D(application.attachmentAfterDays).gt(0)),
      'Invalid balance or attachment limit.',
    );
    check(
      application.maxAdvanceDays === null ||
        application.maxAdvanceDays >= advance,
      'Advance window must cover minimum notice.',
    );
  }
  check(
    !!application || !advance || !back,
    'Advance notice and backdating cannot both be required.',
  );
  const conversion = r.conversionTargetId
    ? {
        targetTypeId: uuid(label(r.conversionTargetId)),
        sourceQuantity: decimal(r.conversionSourceQuantity).toString(),
        targetQuantity: decimal(r.conversionTargetQuantity).toString(),
        maximum: r.conversionMaximum
          ? decimal(r.conversionMaximum).toString()
          : null,
        employeeAllowed: flag(r.conversionEmployeeAllowed),
        hrAllowed: flag(r.conversionHrAllowed),
        approval: approvalStages(r.conversionApproval),
      }
    : undefined;
  if (conversion) {
    check(
      allocated &&
        typeId !== conversion.targetTypeId &&
        new D(conversion.sourceQuantity).gt(0) &&
        new D(conversion.targetQuantity).gt(0) &&
        (!conversion.maximum || new D(conversion.maximum).gt(0)) &&
        (conversion.employeeAllowed || conversion.hrAllowed) &&
        conversion.approval,
      'Invalid balance conversion configuration',
    );
  }
  const carryForward =
    r.carryForward === true
      ? {
          limit: decimal(r.carryForwardLimit).toString(),
          expiryDays:
            r.carryForwardExpiryDays === undefined ||
            r.carryForwardExpiryDays === ''
              ? null
              : integer(r.carryForwardExpiryDays, 1, 366),
        }
      : undefined;
  if (carryForward)
    check(
      allocated && new D(carryForward.limit).gt(0),
      'Carry forward requires allocated leave and a positive limit.',
    );
  const encashment = r.encashmentEnabled
    ? {
        maximum: decimal(r.encashmentMaximum).toString(),
        formulaVersionId: uuid(label(r.encashmentFormulaVersionId)),
        employeeAllowed: flag(r.encashmentEmployeeAllowed),
        hrAllowed: flag(r.encashmentHrAllowed),
        approval: approvalStages(r.encashmentApproval),
      }
    : undefined;
  if (encashment)
    check(
      allocated &&
        new D(encashment.maximum).gt(0) &&
        (encashment.employeeAllowed || encashment.hrAllowed) &&
        encashment.approval,
      'Invalid leave encashment configuration.',
    );
  const unusedTreatment = label(r.unusedTreatment || 'LAPSE') as
    'LAPSE' | 'CARRY_FORWARD' | 'ENCASHMENT';
  check(
    ['LAPSE', 'CARRY_FORWARD', 'ENCASHMENT'].includes(unusedTreatment) &&
      (unusedTreatment !== 'CARRY_FORWARD' || !!carryForward) &&
      (unusedTreatment !== 'ENCASHMENT' || !!encashment),
    'Unused leave treatment requires its matching policy.',
  );
  const accrualApproval = accrual
    ? approvalStages(r.accrualApproval)
    : undefined;
  const scope =
    r.branchIds !== undefined
      ? {
          branchIds: scopeIds(r.branchIds, true),
          categoryIds: scopeIds(r.categoryIds, true),
          departmentIds: scopeIds(r.departmentIds, false),
          designationIds: scopeIds(r.designationIds, false),
          gradeIds: scopeIds(r.gradeIds, false),
          effectiveFrom: iso(date(label(r.effectiveFrom))),
          effectiveTo: r.effectiveTo ? iso(date(label(r.effectiveTo))) : null,
        }
      : undefined;
  if (scope?.effectiveTo)
    check(
      scope.effectiveFrom <= scope.effectiveTo,
      'Policy end date must follow start.',
    );
  const applicationBands = approvalBands(r.applicationBands);
  const cancellationBands = approvalBands(r.cancellationBands);
  const applicationApproval = approvalStages(r.applicationApproval);
  const cancellationApproval = approvalStages(r.cancellationApproval);
  return {
    typeId,
    ...(application ? { application } : {}),
    ...(scope ? { scope } : {}),
    ...(conversion ? { conversion } : {}),
    ...(encashment ? { encashment } : {}),
    ...(carryForward ? { carryForward } : {}),
    unusedTreatment,
    ...(applicationBands ? { applicationBands } : {}),
    ...(cancellationBands ? { cancellationBands } : {}),
    ...(applicationApproval ? { applicationApproval } : {}),
    ...(cancellationApproval ? { cancellationApproval } : {}),
    ...(accrual ? { accrual } : {}),
    ...(accrualApproval ? { accrualApproval } : {}),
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
export type Rule = ReturnType<typeof parseRule> & {
  typeSnapshot?: {
    name: string;
    code: string;
    paid: boolean;
    allocated: boolean;
  };
};
export function credits(rule: Rule, start: Date, joined: Date, today: Date) {
  if (rule.accrual || rule.frequency === 'Manual') return [];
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
  off: number[] | ((date: Date) => boolean),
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
  if (rule.application) {
    const config = rule.application;
    check(
      lead < 0
        ? config.retrospectiveAllowed && -lead <= rule.back
        : (lead === 0 || config.advanceAllowed) &&
            lead >= rule.advance &&
            (config.maxAdvanceDays === null || lead <= config.maxAdvanceDays),
      'Check advance notice or backdating limits.',
    );
  } else {
    check(
      lead >= rule.advance - rule.back,
      'Check advance notice or backdating limits.',
    );
  }
  const dates: Date[] = [];
  for (let t = +start; t <= +end; t += day) {
    const d = new Date(t);
    if (
      !(typeof off === 'function'
        ? off(d)
        : off.includes(d.getUTCDay() || 7)) &&
      !holidays.has(iso(d))
    )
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
  allowAccrualDeficit = false,
) {
  const sum = (...kinds: string[]) =>
    entries.reduce(
      (n, e) => (kinds.includes(e.kind) ? n.plus(e.amount) : n),
      new D(0),
    );
  const entitlement = sum('Credit', 'Accrual'),
    adjustments = sum(
      'Adjustment',
      'ConversionCredit',
      'CarryForward',
      'Expiry',
    ).minus(sum('ConversionDebit')),
    used = sum('Use', 'Restore', 'Encashment'),
    reserved = sum(
      'Reserve',
      'Release',
      'ConversionReserve',
      'ConversionRelease',
      'EncashReserve',
      'EncashRelease',
    );
  const available = allocated
    ? entitlement.plus(adjustments).minus(used).minus(reserved)
    : null;
  check(
    allowAccrualDeficit || !available?.lt(0),
    'Insufficient available leave.',
  );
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

export function earnedEntitlement(rule: Rule, units: Prisma.Decimal) {
  const accrual = rule.accrual;
  check(accrual, 'Earned entitlement configuration required.');
  const thresholds = units.div(accrual.threshold);
  const amount = (accrual.proportional ? thresholds : thresholds.floor()).mul(
    accrual.quantity,
  );
  return D.min(new D(rule.annual), amount).toDecimalPlaces(4, D.ROUND_DOWN);
}

export function serviceMonths(from: Date, through: Date) {
  if (through < from) return 0;
  let months =
    (through.getUTCFullYear() - from.getUTCFullYear()) * 12 +
    through.getUTCMonth() -
    from.getUTCMonth();
  const lastDay = new Date(
    Date.UTC(through.getUTCFullYear(), through.getUTCMonth() + 1, 0),
  ).getUTCDate();
  if (through.getUTCDate() < Math.min(from.getUTCDate(), lastDay)) months--;
  return Math.max(0, months);
}
