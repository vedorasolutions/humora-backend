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
  UseGuards,
} from '@nestjs/common';
import { AuthModule } from '../../auth/auth.module.js';
import { AuthGuard } from '../../auth/auth.guard.js';
import { PermissionGuard } from '../../auth/permission.guard.js';
import { RequireTenantPermission as Need } from '../../auth/permission.decorator.js';
import { TenantAdminModule } from '../tenant-admin/tenant-admin.module.js';
import { FormulaModule } from '../formulas/formulas.module.js';
import { Access, Principal, type Actor } from '../people/access.js';
import { AttendanceModule } from '../attendance/attendance.module.js';
import { PayrollReviewService } from './payroll-review.service.js';
import { PayrollService } from './payroll.service.js';
@Controller('payroll')
@UseGuards(AuthGuard, PermissionGuard)
@Need('tenant.payroll.read')
export class PayrollController {
  constructor(private service: PayrollService) {}
  @Get('')
  @Need('tenant.payroll.read')
  @Header('Cache-Control', 'private, no-store')
  list(@Principal() a: Actor, @Query('periodId') period?: string) {
    return this.service.list(a, period);
  }
  @Get('drafts/:id')
  @Need('tenant.payroll.read')
  @Header('Cache-Control', 'private, no-store')
  drafts(@Principal() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.detail(a, id);
  }
  @Post('periods')
  @Need('tenant.payroll.configure')
  @Header('Cache-Control', 'private, no-store')
  periods(@Principal() a: Actor, @Body() b: Record<string, unknown>) {
    return this.service.create(a, b);
  }
  @Post('preview')
  @Need('tenant.payroll.read')
  @Header('Cache-Control', 'private, no-store')
  preview(@Principal() a: Actor, @Body() b: Record<string, unknown>) {
    return this.service.run(a, b, 'preview');
  }
  @Post('process')
  @Need('tenant.payroll.process')
  @Header('Cache-Control', 'private, no-store')
  process(@Principal() a: Actor, @Body() b: Record<string, unknown>) {
    return this.service.run(a, b, 'process');
  }
  @Post('recalculate')
  @Need('tenant.payroll.process')
  @Header('Cache-Control', 'private, no-store')
  recalculate(@Principal() a: Actor, @Body() b: Record<string, unknown>) {
    return this.service.run(a, b, 'recalculate');
  }
  @Post('adjustments')
  @Need('tenant.payroll.adjust')
  @Header('Cache-Control', 'private, no-store')
  adjustments(@Principal() a: Actor, @Body() b: Record<string, unknown>) {
    return this.service.proposal(a, b, false);
  }
  @Post('statutory')
  @Need('tenant.payroll.configure')
  @Header('Cache-Control', 'private, no-store')
  statutory(@Principal() a: Actor, @Body() b: Record<string, unknown>) {
    return this.service.proposal(a, b, true);
  }
  @Post('adjustments/:id/approve')
  @Need('tenant.payroll.review_adjustment')
  @Header('Cache-Control', 'private, no-store')
  adjustments_approve(
    @Principal() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.decide(a, id, false, true);
  }
  @Post('adjustments/:id/reject')
  @Need('tenant.payroll.review_adjustment')
  @Header('Cache-Control', 'private, no-store')
  adjustments_reject(
    @Principal() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.decide(a, id, false, false);
  }
  @Post('statutory/:id/verify')
  @Need('tenant.payroll.verify_statutory')
  @Header('Cache-Control', 'private, no-store')
  statutory_verify(
    @Principal() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.decide(a, id, true, true);
  }
}
@Controller('payroll/review')
@UseGuards(AuthGuard, PermissionGuard)
@Need('tenant.payroll.read')
export class PayrollReviewController {
  constructor(private service: PayrollReviewService) {}
  @Header('Cache-Control', 'private, no-store')
  @Get('workflows')
  workflows(@Principal() a: Actor) {
    return this.service.workflows(a);
  }
  @Header('Cache-Control', 'private, no-store')
  @Post('workflows')
  @Need('tenant.payroll.configure')
  createWorkflow(@Principal() a: Actor, @Body() b: Record<string, unknown>) {
    return this.service.workflows(a, b);
  }
  @Header('Cache-Control', 'private, no-store')
  @Get()
  list(@Principal() a: Actor, @Query('periodId') periodId: string) {
    return this.service.list(a, periodId);
  }
  @Header('Cache-Control', 'private, no-store')
  @Get(':id')
  detail(@Principal() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.detail(a, id);
  }
  @Header('Cache-Control', 'private, no-store')
  @Post('submit')
  @Need('tenant.payroll.process')
  submit(@Principal() a: Actor, @Body() b: Record<string, unknown>) {
    return this.service.submit(a, b);
  }
  @Header('Cache-Control', 'private, no-store')
  @Post('approve')
  @Need('tenant.payroll.approve')
  approve(@Principal() a: Actor, @Body() b: Record<string, unknown>) {
    return this.service.batch(a, b);
  }
  @Header('Cache-Control', 'private, no-store')
  @Post(':id/reject')
  @Need('tenant.payroll.approve')
  reject(
    @Principal() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() b: Record<string, unknown>,
  ) {
    return this.service.reject(a, id, b);
  }
  @Header('Cache-Control', 'private, no-store')
  @Post('finalize')
  @Need('tenant.payroll.finalize')
  finalize(@Principal() a: Actor, @Body() b: Record<string, unknown>) {
    return this.service.batch(a, b, true);
  }
  @Header('Cache-Control', 'private, no-store')
  @Post(':id/withdraw')
  @Need('tenant.payroll.process')
  @Header('Cache-Control', 'private, no-store')
  withdraw(
    @Principal() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() b: Record<string, unknown>,
  ) {
    return this.service.withdraw(a, id, b);
  }
  @Header('Cache-Control', 'private, no-store')
  @Post('lock-period')
  @Need('tenant.payroll.finalize')
  lock(@Principal() a: Actor, @Body() b: Record<string, unknown>) {
    return this.service.lockPeriod(a, b);
  }
  @Header('Cache-Control', 'private, no-store')
  @Post('reversals')
  @Need('tenant.payroll.reverse')
  reverse(@Principal() a: Actor, @Body() b: Record<string, unknown>) {
    return this.service.reverse(a, b);
  }
  @Header('Cache-Control', 'private, no-store')
  @Post('reversals/:id/approve')
  @Need('tenant.payroll.review_reversal')
  approveReversal(
    @Principal() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() b: Record<string, unknown>,
  ) {
    return this.service.decideReversal(a, id, b, true);
  }
  @Header('Cache-Control', 'private, no-store')
  @Post('reversals/:id/reject')
  @Need('tenant.payroll.review_reversal')
  rejectReversal(
    @Principal() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() b: Record<string, unknown>,
  ) {
    return this.service.decideReversal(a, id, b, false);
  }
}
@Module({
  imports: [AuthModule, TenantAdminModule, FormulaModule, AttendanceModule],
  controllers: [PayrollController, PayrollReviewController],
  providers: [Access, PayrollService, PayrollReviewService],
  exports: [PayrollReviewService],
})
export class PayrollModule {}
