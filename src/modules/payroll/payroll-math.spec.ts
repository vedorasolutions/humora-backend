import { describe, it, expect } from 'vitest';
import { serviceDays, type PayDay } from './payroll-math.js';
function day(absent = '0', unpaid = '0', working = true) {
  return {
    result: {
      absentFraction: absent,
      unpaidLeaveFraction: unpaid,
      scheduledWorking: working,
    },
  } as PayDay;
}
describe('draft payroll day allocation', () => {
  it('counts half-day unpaid leave and half-day absence once', () => {
    const x = serviceDays([day('0.5', '0.5'), day()], 'CALENDAR', 31, 31);
    expect(x.payable.toString()).toBe('1');
    expect(x.loss.toString()).toBe('1');
  });
  it('excludes weekly offs under a working-day policy', () => {
    expect(
      serviceDays(
        [day(), day('0', '0', false)],
        'WORKING',
        22,
        31,
      ).service.toString(),
    ).toBe('1');
  });
  it('allocates a fixed basis across salary revisions without duplicating entitlement', () => {
    const a = serviceDays(Array(10).fill(day()), 'FIXED', 26, 30),
      b = serviceDays(Array(20).fill(day()), 'FIXED', 26, 30);
    expect(a.service.plus(b.service).toFixed(6)).toBe('26.000000');
  });
  it('blocks a zero denominator', () =>
    expect(() => serviceDays([], 'WORKING', 0, 31)).toThrow());
});
