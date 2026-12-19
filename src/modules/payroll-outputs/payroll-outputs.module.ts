import {
  Body,
  Controller,
  Get,
  Header,
  Module,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { AuthModule } from '../../auth/auth.module.js';
import { AuthGuard } from '../../auth/auth.guard.js';
import { PermissionGuard } from '../../auth/permission.guard.js';
import { RequireTenantPermission as Need } from '../../auth/permission.decorator.js';
import { TenantAdminModule } from '../tenant-admin/tenant-admin.module.js';
import {
  Access,
  Principal,
  type Actor,
  check,
  requireAccess,
  uuid,
} from '../people/access.js';
import { Storage, upload, type Upload } from '../people/storage.js';
import { PayslipService } from './payslip.service.js';
import { PayrollReportsService } from './reports.service.js';
const privateResponse = () => Header('Cache-Control', 'private, no-store');
@Controller('payroll/outputs')
@UseGuards(AuthGuard, PermissionGuard)
export class PayrollOutputsController {
  constructor(
    private payslips: PayslipService,
    private reports: PayrollReportsService,
    private access: Access,
  ) {}
  @Get('periods')
  @privateResponse()
  periods(@Principal() a: Actor) {
    return this.access.run(a, null, false, async (tx, s) => {
      requireAccess(
        s.has('payroll.read') ||
          s.has('payroll.reports') ||
          s.has('payroll.bank_export'),
      );
      return tx.payrollPeriod.findMany({
        where: { tenantId: s.tenantId },
        orderBy: { month: 'desc' },
        select: { id: true, month: true },
      });
    });
  }
  @Get('report-employees')
  @privateResponse()
  reportEmployees(@Principal() a: Actor, @Query('periodId') periodId?: string) {
    return this.access.run(a, null, false, async (tx, s) => {
      requireAccess(s.has('payroll.reports') || s.has('payroll.bank_export'));
      const employees = await tx.employee.findMany({
        where: s.people,
        select: { id: true, code: true, firstName: true, lastName: true },
        orderBy: { code: 'asc' },
      });
      const finals = await tx.finalizedPayroll.findMany({
        where: {
          tenantId: s.tenantId,
          employeeId: { in: employees.map((e) => e.id) },
          ...(periodId ? { periodId: uuid(periodId) } : {}),
        },
        select: { employeeId: true },
        distinct: ['employeeId'],
      });
      const ids = new Set(finals.map((f) => f.employeeId));
      return employees
        .filter((e) => ids.has(e.id))
        .map((e) => ({
          id: e.id,
          code: e.code,
          name: [e.firstName, e.lastName].filter(Boolean).join(' '),
        }));
    });
  }
  @Get('payslips')
  @Need('tenant.payroll.read')
  @privateResponse()
  list(@Principal() a: Actor, @Query('periodId') periodId?: string) {
    return this.payslips.list(a, periodId);
  }
  @Get('branding')
  @Need('tenant.payroll.read')
  @privateResponse()
  branding(@Principal() a: Actor) {
    return this.payslips.branding(a);
  }
  @Post('branding')
  @Need('tenant.payroll.payslip_manage')
  @UseInterceptors(upload(true))
  @privateResponse()
  configure(
    @Principal() a: Actor,
    @Body('payload') payload: unknown,
    @UploadedFile() file?: Upload,
  ) {
    return this.payslips.configure(a, payload, file);
  }
  @Post('capture')
  @Need('tenant.payroll.payslip_manage')
  @privateResponse()
  capture(@Principal() a: Actor, @Body() b: Record<string, unknown>) {
    return this.payslips.capture(a, b);
  }
  @Post('generate')
  @Need('tenant.payroll.payslip_manage')
  @privateResponse()
  generate(@Principal() a: Actor, @Body() b: Record<string, unknown>) {
    return this.payslips.generate(a, b);
  }
  @Post('payslips/:id/review')
  @Need('tenant.payroll.payslip_review')
  @privateResponse()
  review(
    @Principal() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() b: Record<string, unknown>,
  ) {
    return this.payslips.decide(a, id, b, 'review');
  }
  @Post('payslips/:id/reject')
  @Need('tenant.payroll.payslip_review')
  @privateResponse()
  reject(
    @Principal() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() b: Record<string, unknown>,
  ) {
    return this.payslips.decide(a, id, b, 'reject');
  }
  @Post('payslips/:id/publish')
  @Need('tenant.payroll.payslip_publish')
  @privateResponse()
  publish(
    @Principal() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() b: Record<string, unknown>,
  ) {
    return this.payslips.decide(a, id, b, 'publish');
  }
  @Get('payslips/:id/history')
  @Need('tenant.payroll.read')
  @privateResponse()
  history(@Principal() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return this.payslips.history(a, id);
  }
  @Get('payslips/:id/pdf')
  @Need('tenant.payroll.read')
  @privateResponse()
  download(@Principal() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return this.payslips.download(a, id);
  }
  @Get('reports/bank')
  @Need('tenant.payroll.bank_export')
  @privateResponse()
  bank(
    @Principal() a: Actor,
    @Query('periodId') periodId?: string,
    @Query('employeeId') employeeId?: string,
    @Query('format') format?: string,
    @Query('page') page?: string,
  ) {
    return this.reports.report(a, 'bank', periodId, employeeId, format, page);
  }
  @Get('reports/:kind')
  @Need('tenant.payroll.reports')
  @privateResponse()
  report(
    @Principal() a: Actor,
    @Param('kind') kind: string,
    @Query('periodId') periodId?: string,
    @Query('employeeId') employeeId?: string,
    @Query('format') format?: string,
    @Query('page') page?: string,
  ) {
    check(kind !== 'bank', 'Use dedicated bank statement endpoint');
    return this.reports.report(a, kind, periodId, employeeId, format, page);
  }
}
@Controller('self-service/payslips')
@UseGuards(AuthGuard)
export class EmployeePayslipController {
  constructor(private payslips: PayslipService) {}
  @Get()
  @privateResponse()
  list(@Principal() a: Actor) {
    return this.payslips.self(a);
  }
  @Get(':id/pdf')
  @privateResponse()
  download(@Principal() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return this.payslips.download(a, id, true);
  }
}
@Module({
  imports: [AuthModule, TenantAdminModule],
  controllers: [PayrollOutputsController, EmployeePayslipController],
  providers: [Access, Storage, PayslipService, PayrollReportsService],
})
export class PayrollOutputsModule {}
