import { check, date } from './access.js';
export type Row = Record<string, string | number>;
const groups = new Map([
  ['headcount', 'Designation'],
  ['departments', 'Department'],
  ['branches', 'Branch'],
  ['statuses', 'Status'],
  ['movements', 'Event'],
  ['utilization', 'Leave'],
  ['verification', 'Status'],
]);
const dimensions = ['Employee', 'Branch', 'Department', 'Status'];

export function csvCell(value: string | number) {
  const text = String(value);
  const guard =
    typeof value === 'string' &&
    /^[\s\p{Cc}]*[=+@\-\uFF1D\uFF0B\uFF0D\uFF20]/u.test(text);
  return '"' + (guard ? "'" : '') + text.replaceAll('"', '""') + '"';
}

export function summarize(
  name: string,
  source: Row[],
  q: Record<string, string>,
) {
  const options = Object.fromEntries(
    dimensions.map((k) => [
      k,
      [
        ...new Set(source.map((r) => String(r[k] ?? '')).filter(Boolean)),
      ].sort(),
    ]),
  );
  const dates = ['Start', 'Date', 'Expiry', 'Joined'].find((k) =>
    source.some((r) => k in r),
  );
  if (q.from) date(q.from);
  if (q.to) date(q.to);
  check(!q.from || !q.to || q.from <= q.to, 'Choose a valid date range.');
  const matches = source.filter(
    (r) =>
      dimensions.every((k) => !q[k] || q[k] === r[k]) &&
      (!dates ||
        ((!q.from || String(r.End || r[dates]) >= q.from) &&
          (!q.to || (!!r[dates] && String(r[dates]) <= q.to)))) &&
      (!q.search ||
        Object.values(r)
          .join(' ')
          .toLowerCase()
          .includes(q.search.trim().toLowerCase())),
  );
  const key = groups.get(name);
  let rows = matches;
  if (key) {
    const sums = new Map<string, Row>();
    for (const r of matches) {
      const value = String(r[key]);
      const row = sums.get(value) ?? { [key]: value, Count: 0 };
      row.Count = Number(row.Count) + 1;
      if (name === 'utilization')
        for (const field of ['Allocated', 'Adjustments', 'Reserved', 'Used'])
          row[field] = Number(
            (Number(row[field] ?? 0) + Number(r[field])).toFixed(4),
          );
      sums.set(value, row);
    }
    rows = [...sums.values()];
  }
  const columns = Object.keys(rows[0] ?? {});
  const sort = columns.includes(q.sort) ? q.sort : columns[0];
  rows.sort(
    (a, b) =>
      (q.desc === '1' ? -1 : 1) *
      (typeof a[sort] === 'number' && typeof b[sort] === 'number'
        ? Number(a[sort]) - Number(b[sort])
        : String(a[sort]).localeCompare(String(b[sort]), undefined, {
            numeric: true,
          })),
  );
  return { rows, columns, options, dates, count: matches.length };
}
