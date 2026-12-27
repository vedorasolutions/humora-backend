import {
  Controller,
  Get,
  Header,
  Param,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '../../auth/auth.guard.js';
import { PayrollReviewService } from '../payroll/payroll-review.service.js';
import { AttendanceReviewService } from '../attendance/attendance-review.service.js';
import { cycleStart } from './leave.math.js';
import { DocumentsService } from './documents.service.js';
import { Access, Principal, type Actor } from './access.js';
import { workforceDashboard } from './workspace-dashboard.js';

@Controller('workspace')
@UseGuards(AuthGuard)
export class WorkspaceController {
  constructor(
    private readonly access: Access,
    private readonly documents: DocumentsService,
    private readonly payroll: PayrollReviewService,
    private readonly attendance: AttendanceReviewService,
  ) {}

  @Get('dashboard')
  @Header('Cache-Control', 'private, no-store')
  dashboard(
    @Principal() actor: Actor,
    @Query('start') start: string,
    @Query('end') end: string,
  ) {
    return this.access.run(actor, 'employees.read', false, (tx, scope) =>
      workforceDashboard(tx, scope, start, end),
    );
  }

  @Get('setup')
  @Header('Cache-Control', 'private, no-store')
  setup(@Principal() actor: Actor) {
    return this.access.run(actor, null, false, async (tx, scope) => {
      // Company-wide configuration counts are only available to company-wide actors.
      if (scope.branches !== undefined) return [];
      const tenantId = scope.tenantId;
      const steps: {
        key: string;
        title: string;
        configured: boolean;
        href: string;
      }[] = [];
      const add = async (
        permission: string,
        key: string,
        title: string,
        href: string,
        check: () => Promise<boolean>,
      ) => {
        if (scope.has(permission))
          steps.push({ key, title, href, configured: await check() });
      };
      await add(
        'organization.manage',
        'profile',
        'Company profile',
        '/app/organization?section=profile',
        async () => {
          const profile = await tx.tenantProfile.findUnique({
            where: { tenantId },
          });
          return !!(
            profile?.displayName &&
            profile.contactEmail &&
            profile.address
          );
        },
      );
      await add(
        'branches.manage',
        'branches',
        'Active branch',
        '/app/organization?section=branches',
        async () =>
          !!(await tx.branch.count({ where: { tenantId, status: 'ACTIVE' } })),
      );
      await add(
        'organization.manage',
        'departments',
        'Departments',
        '/app/organization?section=departments',
        async () =>
          !!(await tx.department.count({ where: { tenantId, active: true } })),
      );
      await add(
        'organization.manage',
        'designations',
        'Designations',
        '/app/organization?section=designations',
        async () =>
          !!(await tx.designation.count({ where: { tenantId, active: true } })),
      );
      await add(
        'organization.manage',
        'shifts',
        'Shifts',
        '/app/organization?section=shifts',
        async () =>
          !!(await tx.shift.count({ where: { tenantId, active: true } })),
      );
      await add(
        'leave.manage',
        'leave',
        'Default leave policy',
        '/app/leave?tab=Policy%20Assignments',
        async () =>
          !!(await tx.leaveConfig.count({
            where: { tenantId, policyId: { not: null } },
          })),
      );
      await add(
        'formulas.read',
        'formulas',
        'Activated calculation rules',
        '/app/formulas',
        async () =>
          !!(await tx.formulaVersion.count({
            where: {
              tenantId,
              status: 'ACTIVE',
              approvedBy: { not: null },
              effectiveFrom: { lte: scope.today },
            },
          })),
      );
      await add(
        'attendance.read',
        'attendance',
        'Effective attendance policy',
        '/app/attendance?section=policies',
        async () =>
          !!(await tx.attendancePolicy.count({
            where: { tenantId, effectiveFrom: { lte: scope.today } },
          })),
      );
      await add(
        'attendance.read',
        'attendance-review',
        'Attendance approval hierarchy',
        '/app/attendance?section=hierarchy',
        async () =>
          !!(await tx.attendanceReviewWorkflow.count({
            where: { tenantId, effectiveFrom: { lte: scope.today } },
          })),
      );
      await add(
        'salary.read',
        'salary',
        'Effective salary structure',
        '/app/salary-setup?section=structures',
        async () =>
          !!(await tx.salaryStructure.count({
            where: { tenantId, effectiveFrom: { lte: scope.today } },
          })),
      );
      await add(
        'employees.read',
        'employees',
        'Employee directory',
        '/app/employees',
        async () => !!(await tx.employee.count({ where: scope.people })),
      );
      await add(
        'organization.manage',
        'grades',
        'Grades',
        '/app/organization?section=grades',
        async () =>
          !!(await tx.grade.count({ where: { tenantId, active: true } })),
      );
      await add(
        'organization.manage',
        'employment-types',
        'Employment types',
        '/app/organization?section=employment-types',
        async () =>
          !!(await tx.employmentType.count({
            where: { tenantId, active: true },
          })),
      );
      if (scope.has('branches.manage'))
        await add(
          'organization.manage',
          'weekly-offs',
          'Weekly-off calendar',
          '/app/organization?section=weekly-offs',
          async () => !!(await tx.weeklyOff.count({ where: { tenantId } })),
        );
      await add(
        'documents.configure',
        'documents',
        'Document types',
        '/app/documents?tab=Types',
        async () =>
          !!(await tx.documentType.count({
            where: { tenantId, active: true },
          })),
      );
      if (scope.has('leave.approve'))
        await add(
          'leave.manage',
          'leave-workflow',
          'Default leave approval workflow',
          '/app/approvals?tab=Workflow%20Configuration',
          async () =>
            !!(await tx.leaveWorkflow.count({
              where: {
                tenantId,
                active: true,
                isDefault: true,
                kind: 'Application',
              },
            })),
        );
      if (scope.has('payroll.read'))
        await add(
          'payroll.configure',
          'payroll-workflow',
          'Effective payroll approval hierarchy',
          '/app/payroll?section=configuration',
          async () =>
            !!(await tx.payrollWorkflow.count({
              where: {
                tenantId,
                effectiveMonth: { lte: scope.today.toISOString().slice(0, 7) },
              },
            })),
        );
      return steps;
    });
  }
  @Get('employees/:id/assignments')
  @Header('Cache-Control', 'private, no-store')
  employeeAssignments(@Principal() actor: Actor, @Param('id') id: string) {
    return this.access.run(
      actor,
      'employees.read',
      false,
      async (tx, scope) => {
        const employee = await scope.person(tx, id);
        const tenantId = scope.tenantId;
        const where = { tenantId, employeeId: employee.id };
        const result: { title: string; detail: string; href: string }[] = [];
        if (scope.has('salary.read')) {
          const salary = await tx.salaryAssignment.findFirst({
            where: {
              ...where,
              status: 'APPROVED',
              effectiveFrom: { lte: scope.today },
            },
            orderBy: { effectiveFrom: 'desc' },
            include: { structure: { select: { name: true } } },
          });
          const pending = await tx.salaryAssignment.count({
            where: { ...where, status: 'SUBMITTED' },
          });
          const employed =
            employee.joiningDate <= scope.today &&
            (!employee.lastWorkingDate ||
              employee.lastWorkingDate >= scope.today);
          result.push({
            title: 'Salary',
            detail:
              (salary && employed
                ? salary.structure.name +
                  ' · effective ' +
                  salary.effectiveFrom.toISOString().slice(0, 10)
                : 'No current approved salary') +
              (pending ? ' · ' + pending + ' pending review' : ''),
            href: '/app/salary-setup?section=assignments&employeeId=' + id,
          });
        }
        if (scope.has('attendance.read')) {
          const assignment = await tx.attendanceAssignment.findFirst({
            where: { ...where, effectiveFrom: { lte: scope.today } },
            orderBy: { effectiveFrom: 'desc' },
            include: {
              policy: { select: { name: true } },
              shift: { select: { name: true } },
            },
          });
          result.push({
            title: 'Attendance',
            detail: assignment
              ? assignment.policy.name +
                ' · ' +
                assignment.shift.name +
                ' · effective ' +
                assignment.effectiveFrom.toISOString().slice(0, 10)
              : 'No effective assignment',
            href: '/app/attendance?section=assignments&employeeId=' + id,
          });
        }
        if (scope.has('leave.manage')) {
          const config = await tx.leaveConfig.findUnique({
            where: { tenantId },
          });
          const cycle = cycleStart(scope.today, config?.month ?? 1);
          const assignment = await tx.leaveAssignment.findFirst({
            where: { ...where, cycle },
            include: { policy: { select: { name: true } } },
          });
          const fallback = config?.policyId
            ? await tx.leavePolicy.findFirst({
                where: { tenantId, id: config.policyId },
                select: { name: true },
              })
            : null;
          result.push({
            title: 'Leave',
            detail: assignment
              ? assignment.policy.name + ' · assigned'
              : fallback
                ? fallback.name + ' · default'
                : 'No configured policy',
            href: '/app/leave?tab=Policy%20Assignments&employeeId=' + id,
          });
        }
        return result;
      },
    );
  }

  @Get('inbox')
  @Header('Cache-Control', 'private, no-store')
  async inbox(@Principal() actor: Actor) {
    const result = await this.access.run(
      actor,
      null,
      false,
      async (tx, scope) => {
        const tenantId = scope.tenantId;
        const tasks: {
          id: string;
          domain: string;
          title: string;
          href: string;
        }[] = [];
        if (scope.has('salary.read') && scope.has('salary.approve')) {
          const rows = await tx.salaryAssignment.findMany({
            where: {
              tenantId,
              employee: scope.people,
              status: 'SUBMITTED',
              createdBy: { not: actor.userId },
            },
            include: { employee: { select: { code: true } } },
          });
          for (const row of rows)
            tasks.push({
              id: row.id,
              domain: 'Salary',
              title: row.employee.code + ' · salary revision ' + row.version,
              href:
                '/app/salary-setup?section=approvals&assignmentId=' + row.id,
            });
        }
        if (scope.has('formulas.read') && scope.has('formulas.approve')) {
          const rows = await tx.formulaVersion.findMany({
            where: {
              tenantId,
              status: 'TESTED',
              createdBy: { not: actor.userId },
            },
            select: { id: true, code: true, version: true },
          });
          for (const row of rows)
            tasks.push({
              id: row.id,
              domain: 'Formulas',
              title: row.code + ' · version ' + row.version,
              href:
                '/app/formulas?code=' +
                encodeURIComponent(row.code) +
                '&versionId=' +
                row.id,
            });
        }
        if (scope.has('attendance.read') && scope.has('attendance.approve')) {
          const rows = await tx.attendanceCorrection.findMany({
            where: {
              tenantId,
              employee: scope.people,
              status: 'PENDING',
              createdBy: { not: actor.userId },
            },
            include: {
              employee: { select: { code: true, membershipId: true } },
            },
          });
          for (const row of rows) {
            if (await scope.ownsEmployee(tx, row.employee)) continue;
            if (
              await tx.attendanceMonthReview.findFirst({
                where: {
                  tenantId,
                  employeeId: row.employeeId,
                  status: { in: ['APPROVED', 'LOCKED'] },
                  monthStart: { lte: row.workDate },
                  monthEnd: { gte: row.workDate },
                },
              })
            )
              continue;
            tasks.push({
              id: row.id,
              domain: 'Attendance',
              title:
                row.employee.code +
                ' · ' +
                row.workDate.toISOString().slice(0, 10),
              href:
                '/app/attendance?section=regularization&correctionId=' + row.id,
            });
          }
        }
        if (scope.has('payroll.read')) {
          const people = await tx.employee.findMany({
            where: scope.people,
            select: { id: true, code: true, membershipId: true },
          });
          const employees = new Map(
            people.map((person) => [person.id, person]),
          );
          const employeeIds = [...employees.keys()];
          const adjustments = scope.has('payroll.review_adjustment')
            ? await tx.payrollAdjustment.findMany({
                where: {
                  tenantId,
                  employeeId: { in: employeeIds },
                  status: 'PENDING',
                  createdBy: { not: actor.userId },
                },
              })
            : [];
          const statutory = scope.has('payroll.verify_statutory')
            ? await tx.payrollStatRule.findMany({
                where: {
                  tenantId,
                  employeeId: { in: employeeIds },
                  verifiedBy: null,
                  createdBy: { not: actor.userId },
                },
              })
            : [];
          for (const row of [...adjustments, ...statutory]) {
            const employee = employees.get(row.employeeId)!;
            if (await scope.ownsEmployee(tx, employee)) continue;
            if (
              (await tx.finalizedPayroll.findFirst({
                where: {
                  tenantId,
                  periodId: row.periodId,
                  employeeId: row.employeeId,
                },
              })) ||
              (await tx.payrollPeriodLock.findFirst({
                where: { tenantId, periodId: row.periodId },
              }))
            )
              continue;
            tasks.push({
              id: row.id,
              domain: 'Payroll inputs',
              title:
                employee.code +
                ('verifiedBy' in row
                  ? ' · statutory verification'
                  : ' · adjustment review'),
              href: '/app/payroll?period=' + row.periodId,
            });
          }
          if (
            scope.has('payroll.payslip_review') ||
            scope.has('payroll.payslip_publish') ||
            scope.has('payroll.review_reversal')
          ) {
            const finals = await tx.finalizedPayroll.findMany({
              where: { tenantId, employeeId: { in: employeeIds } },
              select: { id: true, periodId: true, employeeId: true },
            });
            const finalById = new Map(finals.map((row) => [row.id, row]));
            const finalIds = [...finalById.keys()];
            const reversals = await tx.payrollReversal.findMany({
              where: {
                tenantId,
                finalizedId: { in: finalIds },
                status: { in: ['PENDING', 'APPROVED'] },
              },
            });
            const slips = await tx.payslip.findMany({
              where: {
                tenantId,
                finalizedId: { in: finalIds },
                createdBy: { not: actor.userId },
                status: { in: ['DRAFT', 'REVIEWED'] },
              },
            });
            for (const slip of slips) {
              const final = finalById.get(slip.finalizedId)!;
              const employee = employees.get(final.employeeId)!;
              if (await scope.ownsEmployee(tx, employee)) continue;
              const review =
                slip.status === 'DRAFT' && scope.has('payroll.payslip_review');
              const publish =
                slip.status === 'REVIEWED' &&
                scope.has('payroll.payslip_publish') &&
                !reversals.some((row) => row.finalizedId === final.id);
              if (review || publish)
                tasks.push({
                  id: slip.id,
                  domain: 'Payslips',
                  title:
                    employee.code +
                    (review ? ' · review payslip' : ' · publish payslip'),
                  href:
                    '/app/payroll-outputs?section=payslips&period=' +
                    final.periodId,
                });
            }
            if (scope.has('payroll.review_reversal'))
              for (const row of reversals) {
                const final = finalById.get(row.finalizedId)!;
                const employee = employees.get(final.employeeId)!;
                if (
                  row.status === 'PENDING' &&
                  row.createdBy !== actor.userId &&
                  !(await scope.ownsEmployee(tx, employee))
                )
                  tasks.push({
                    id: row.id,
                    domain: 'Payroll reversal',
                    title: employee.code + ' · reversal review',
                    href:
                      '/app/payroll?period=' +
                      final.periodId +
                      '#payroll-review',
                  });
              }
          }
        }
        const attendance =
          scope.has('attendance.read') && scope.has('attendance.approve')
            ? await tx.attendanceMonthReview.findMany({
                where: {
                  tenantId,
                  employee: scope.people,
                  status: 'SUBMITTED',
                },
                select: { id: true, monthStart: true },
              })
            : [];
        const payroll =
          scope.has('payroll.read') &&
          (scope.has('payroll.approve') || scope.has('payroll.finalize'))
            ? await tx.payrollReview.findMany({
                where: {
                  tenantId,
                  status: { in: ['SUBMITTED', 'APPROVED'] },
                  employeeId: {
                    in: (
                      await tx.employee.findMany({
                        where: scope.people,
                        select: { id: true },
                      })
                    ).map((e) => e.id),
                  },
                },
                select: { id: true, periodId: true },
              })
            : [];
        return {
          tasks,
          attendance,
          payroll,
          approvePayroll: scope.has('payroll.approve'),
          finalizePayroll: scope.has('payroll.finalize'),
          documents:
            scope.has('documents.read') && scope.has('documents.verify'),
        };
      },
    );
    const tasks = [
      ...result.tasks,
      ...(result.documents ? await this.documents.pendingReviews(actor) : []),
    ];
    for (const row of result.attendance) {
      const detail = await this.attendance.detail(actor, row.id);
      if (detail.canApprove)
        tasks.push({
          id: row.id,
          domain: 'Attendance monthly review',
          title:
            detail.employee.code +
            ' · ' +
            row.monthStart.toISOString().slice(0, 7),
          href:
            '/app/attendance?section=review&month=' +
            row.monthStart.toISOString().slice(0, 7) +
            '&reviewId=' +
            row.id,
        });
    }
    for (const row of result.payroll) {
      const detail = await this.payroll.detail(actor, row.id);
      if (
        (result.approvePayroll && detail.canApprove) ||
        (result.finalizePayroll && detail.canFinalize)
      )
        tasks.push({
          id: row.id,
          domain: 'Payroll',
          title: detail.canApprove
            ? 'Payroll stage approval'
            : 'Payroll finalization',
          href:
            '/app/payroll?period=' +
            row.periodId +
            '&reviewId=' +
            row.id +
            '#payroll-review',
        });
    }
    return tasks;
  }
}
