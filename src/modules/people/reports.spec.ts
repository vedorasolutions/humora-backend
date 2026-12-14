import { csvCell, summarize } from './reports.js';

describe('report output', () => {
  it('quotes formula prefixes, embedded delimiters and multiline values', () => {
    for (const input of [
      '=2+2',
      '\t@SUM(A1)',
      ' -2',
      '\n+1',
      '\uFF1D1',
      ' \u0001=HYPERLINK()',
    ])
      expect(csvCell(input)).toBe('"\'' + input + '"');
    expect(csvCell('a,"b"\nc')).toBe('"a,""b""\nc"');
    expect(csvCell(-2)).toBe('"-2"');
  });
  it('filters before grouping and sorts numeric totals', () => {
    const rows = [
      {
        Department: 'Sales',
        Branch: 'A',
        Used: 2,
        Leave: 'Paid',
        Allocated: 12,
        Adjustments: 0,
        Reserved: 1,
      },
      {
        Department: 'Sales',
        Branch: 'A',
        Used: 11,
        Leave: 'Flex',
        Allocated: 12,
        Adjustments: 0,
        Reserved: 0,
      },
      {
        Department: 'IT',
        Branch: 'B',
        Used: 4,
        Leave: 'Paid',
        Allocated: 10,
        Adjustments: 0,
        Reserved: 1,
      },
    ];
    expect(
      summarize('utilization', rows, {
        Branch: 'A',
        sort: 'Used',
        desc: '1',
      }).rows.map((r) => r.Used),
    ).toEqual([11, 2]);
    expect(summarize('departments', rows, { search: 'sales' }).rows).toEqual([
      { Department: 'Sales', Count: 2 },
    ]);
  });
  it('includes leave overlapping either date bound and rejects invalid dates', () => {
    const rows = [{ Start: '2026-12-01', End: '2026-12-06' }];
    expect(
      summarize('applications', rows, { from: '2026-12-06', to: '2026-12-09' })
        .count,
    ).toBe(1);
    expect(summarize('applications', rows, { from: '2026-12-07' }).count).toBe(
      0,
    );
    expect(() =>
      summarize('applications', rows, { to: '2026-02-30' }),
    ).toThrow();
  });
});
