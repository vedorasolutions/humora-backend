import { check, date, type Scope, type Tx } from './access.js';

const DAY = 86_400_000;
const key = (value: Date) => value.toISOString().slice(0, 10);

type Activity = {
  id: string;
  employeeId: string;
  employee: string;
  activity: string;
  date: Date;
  status: string;
};

export async function workforceDashboard(
  tx: Tx,
  scope: Scope,
  start: string,
  end: string,
) {
  const from = date(start);
  const until = date(end);
  check(from < until, 'Select a valid dashboard date range.');
  const tenantId = scope.tenantId;
  const people = await tx.employee.findMany({
    where: scope.people,
    select: {
      id: true,
      firstName: true,
      lastName: true,
      department: { select: { name: true } },
    },
  });
  const names = new Map(
    people.map((person) => [
      person.id,
      [person.firstName, person.lastName].filter(Boolean).join(' '),
    ]),
  );
  const employeeIds = [...names.keys()];
  const departments = new Map<string, number>();
  for (const person of people) {
    const department = person.department?.name ?? 'Unassigned';
    departments.set(department, (departments.get(department) ?? 0) + 1);
  }

  const selectedLast = new Date(until.getTime() - DAY);
  const chartEnd =
    scope.today < from
      ? selectedLast
      : new Date(Math.min(selectedLast.getTime(), scope.today.getTime()));
  const chartStart = new Date(
    Math.max(from.getTime(), chartEnd.getTime() - 6 * DAY),
  );
  const days = [];
  for (let time = chartStart.getTime(); time <= chartEnd.getTime(); time += DAY)
    days.push({ date: key(new Date(time)), present: 0, absent: 0 });

  let presentToday: number | null = null;
  if (scope.has('attendance.read')) {
    const daily = await tx.attendanceDaily.findMany({
      where: {
        tenantId,
        employeeId: { in: employeeIds },
        OR: [
          { workDate: scope.today },
          { workDate: { gte: chartStart, lte: chartEnd } },
        ],
      },
      orderBy: [
        { employeeId: 'asc' },
        { workDate: 'asc' },
        { revision: 'desc' },
      ],
      distinct: ['employeeId', 'workDate'],
      select: { employeeId: true, workDate: true, status: true },
    });
    const isPresent = (status: string) =>
      status === 'PRESENT' || status === 'HALF_DAY';
    presentToday = daily.filter(
      (item) =>
        key(item.workDate) === key(scope.today) && isPresent(item.status),
    ).length;
    const grouped = new Map(days.map((day) => [day.date, day]));
    for (const item of daily) {
      const day = grouped.get(key(item.workDate));
      if (!day) continue;
      if (isPresent(item.status)) day.present++;
      if (item.status === 'ABSENT') day.absent++;
    }
  }

  const onLeave = scope.has('leave.manage')
    ? (
        await tx.leaveApplication.findMany({
          where: {
            tenantId,
            employeeId: { in: employeeIds },
            status: 'Approved',
            start: { lte: scope.today },
            end: { gte: scope.today },
          },
          select: { employeeId: true },
          distinct: ['employeeId'],
        })
      ).length
    : null;

  const events = await tx.employmentEvent.findMany({
    where: {
      tenantId,
      employeeId: { in: employeeIds },
      createdAt: { gte: from, lt: until },
    },
    orderBy: { createdAt: 'desc' },
    take: 10,
    select: { id: true, employeeId: true, summary: true, createdAt: true },
  });
  const activities: Activity[] = events.map((event) => ({
    id: event.id,
    employeeId: event.employeeId,
    employee: names.get(event.employeeId)!,
    activity: event.summary,
    date: event.createdAt,
    status: 'Completed',
  }));

  if (scope.has('leave.manage')) {
    const rows = await tx.leaveApplication.findMany({
      where: {
        tenantId,
        employeeId: { in: employeeIds },
        created: { gte: from, lt: until },
      },
      orderBy: { created: 'desc' },
      take: 10,
      select: {
        id: true,
        employeeId: true,
        part: true,
        status: true,
        created: true,
        type: { select: { name: true } },
      },
    });
    for (const row of rows)
      activities.push({
        id: row.id,
        employeeId: row.employeeId,
        employee: names.get(row.employeeId)!,
        activity: row.type.name + ' request',
        date: row.created,
        status: row.status,
      });
  }
  if (scope.has('attendance.read')) {
    const rows = await tx.attendanceCorrection.findMany({
      where: {
        tenantId,
        employeeId: { in: employeeIds },
        OR: [
          { createdAt: { gte: from, lt: until } },
          { reviewedAt: { gte: from, lt: until } },
        ],
      },
      orderBy: [
        { reviewedAt: { sort: 'desc', nulls: 'last' } },
        { createdAt: 'desc' },
      ],
      take: 10,
      select: {
        id: true,
        employeeId: true,
        status: true,
        createdAt: true,
        reviewedAt: true,
      },
    });
    for (const row of rows) {
      const timestamp = row.reviewedAt ?? row.createdAt;
      if (timestamp >= from && timestamp < until)
        activities.push({
          id: row.id,
          employeeId: row.employeeId,
          employee: names.get(row.employeeId)!,
          activity: 'Attendance regularization',
          date: timestamp,
          status: row.status,
        });
    }
  }
  if (scope.has('salary.read')) {
    const rows = await tx.salaryAssignment.findMany({
      where: {
        tenantId,
        employeeId: { in: employeeIds },
        OR: [
          { createdAt: { gte: from, lt: until } },
          { reviewedAt: { gte: from, lt: until } },
        ],
      },
      orderBy: [
        { reviewedAt: { sort: 'desc', nulls: 'last' } },
        { createdAt: 'desc' },
      ],
      take: 10,
      select: {
        id: true,
        employeeId: true,
        status: true,
        createdAt: true,
        reviewedAt: true,
      },
    });
    for (const row of rows) {
      const timestamp = row.reviewedAt ?? row.createdAt;
      if (timestamp >= from && timestamp < until)
        activities.push({
          id: row.id,
          employeeId: row.employeeId,
          employee: names.get(row.employeeId)!,
          activity: 'Salary structure revision',
          date: timestamp,
          status: row.status,
        });
    }
  }

  return {
    today: key(scope.today),
    totalEmployees: people.length,
    presentToday,
    onLeave,
    attendance: presentToday === null ? null : days,
    departments: [...departments]
      .map(([label, value]) => ({ label, value }))
      .sort((a, b) => a.label.localeCompare(b.label)),
    activities: activities
      .sort(
        (a, b) =>
          b.date.getTime() - a.date.getTime() || a.id.localeCompare(b.id),
      )
      .slice(0, 8),
  };
}
