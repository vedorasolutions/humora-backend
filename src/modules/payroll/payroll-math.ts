import { Decimal } from '../formulas/engine.js';
import { check } from '../people/access.js';
import type { DailyResult } from '../attendance/attendance-math.js';
export type PayDay = {
  workDate: string;
  result: DailyResult;
  verification: { status: string };
};
export function serviceDays(
  days: PayDay[],
  basis: string,
  denominator: number,
  calendarDays: number,
) {
  check(denominator > 0 && calendarDays > 0, 'Invalid salary-day basis');
  const counted = days.filter(
    (d) => basis !== 'WORKING' || d.result.scheduledWorking,
  );
  const service = new Decimal(counted.length)
    .times(basis === 'FIXED' ? denominator : calendarDays)
    .div(calendarDays);
  const loss = counted.reduce(
    (n, d) =>
      n.plus(
        d.result.scheduledWorking
          ? new Decimal(d.result.unpaidLeaveFraction).plus(
              d.result.absentFraction,
            )
          : d.result.paidOff
            ? 0
            : 1,
      ),
    new Decimal(0),
  );
  check(loss.gte(0) && loss.lte(counted.length), 'Invalid attendance loss');
  const payable = Decimal.max(
    0,
    service.minus(
      basis === 'FIXED' ? loss.times(denominator).div(calendarDays) : loss,
    ),
  );
  return { service, payable, loss: service.minus(payable) };
}

// Hourly contracts pay verified worked minutes plus approved paid leave,
// capped at normal scheduled hours; overtime remains a separate ledger line.
export function hourlyPayableUnits(days: PayDay[]) {
  return days
    .filter((day) => day.result.scheduledWorking)
    .reduce((total, day) => {
      const standard = new Decimal(day.result.standardMinutes);
      const worked = new Decimal(day.result.netWorkedMinutes ?? '0');
      const paidLeave = standard.times(day.result.paidLeaveFraction);
      return total.plus(
        Decimal.max(0, Decimal.min(standard, worked.plus(paidLeave))).div(60),
      );
    }, new Decimal(0));
}
