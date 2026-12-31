import { AttendanceReviewController } from './attendance-review.controller.js';
import { AttendanceReviewService } from './attendance-review.service.js';
import {
  Body,
  Controller,
  Get,
  Header,
  Module,
  Param,
  ParseUUIDPipe,
  ParseIntPipe,
  DefaultValuePipe,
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
import {
  AttendanceService,
  type PolicyBody,
  type AssignmentBody,
  type IngestBody,
  type CalculateBody,
  type CorrectionBody,
} from './attendance.service.js';
@Controller('attendance')
@UseGuards(AuthGuard, PermissionGuard)
@Need('tenant.attendance.read')
export class AttendanceController {
  constructor(private readonly service: AttendanceService) {}
  @Get()
  @Header('Cache-Control', 'private, no-store')
  list(@Principal() actor: Actor) {
    return this.service.list(actor);
  }
  @Post('shift-groups')
  @Need('tenant.attendance.manage')
  createShiftGroup(
    @Principal() actor: Actor,
    @Body() body: Record<string, unknown>,
  ) {
    return this.service.createShiftGroup(actor, body);
  }
  @Post('shift-groups/:id/approve')
  @Need('tenant.attendance.approve')
  approveShiftGroup(
    @Principal() actor: Actor,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.decideShiftGroup(actor, id, true);
  }
  @Post('shift-groups/:id/reject')
  @Need('tenant.attendance.approve')
  rejectShiftGroup(
    @Principal() actor: Actor,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.decideShiftGroup(actor, id, false);
  }
  @Post('rules')
  @Need('tenant.attendance.manage')
  createRule(@Principal() actor: Actor, @Body() body: PolicyBody) {
    return this.service.createRule(actor, body);
  }
  @Post('rules/:id/approve')
  @Need('tenant.attendance.approve')
  approveRule(
    @Principal() actor: Actor,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.decideRule(actor, id, true);
  }
  @Post('rules/:id/reject')
  @Need('tenant.attendance.approve')
  rejectRule(
    @Principal() actor: Actor,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.decideRule(actor, id, false);
  }
  @Post('policies')
  @Need('tenant.attendance.manage')
  @Header('Cache-Control', 'private, no-store')
  policy(@Principal() actor: Actor, @Body() body: PolicyBody) {
    return this.service.createPolicy(actor, body);
  }
  @Post('policies/:id/approve')
  @Need('tenant.attendance.approve')
  approvePolicy(
    @Principal() actor: Actor,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.decidePolicy(actor, id, true);
  }
  @Post('policies/:id/reject')
  @Need('tenant.attendance.approve')
  rejectPolicy(
    @Principal() actor: Actor,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.decidePolicy(actor, id, false);
  }
  @Post('assignments')
  @Need('tenant.attendance.manage')
  @Header('Cache-Control', 'private, no-store')
  assign(@Principal() actor: Actor, @Body() body: AssignmentBody) {
    return this.service.assign(actor, body);
  }
  @Post('punches')
  @Need('tenant.attendance.manage')
  @Header('Cache-Control', 'private, no-store')
  capture(@Principal() actor: Actor, @Body() body: IngestBody) {
    return this.service.ingest(actor, body, 'MANUAL');
  }
  @Post('import')
  @Need('tenant.attendance.manage')
  @Header('Cache-Control', 'private, no-store')
  import(@Principal() actor: Actor, @Body() body: IngestBody) {
    return this.service.ingest(actor, body, 'IMPORT');
  }
  @Get('punches')
  @Header('Cache-Control', 'private, no-store')
  punches(
    @Principal() actor: Actor,
    @Query('employeeId', ParseUUIDPipe) employeeId: string,
    @Query('date') date: string,
  ) {
    return this.service.punches(actor, employeeId, date);
  }
  @Post('calculate')
  @Need('tenant.attendance.manage')
  @Header('Cache-Control', 'private, no-store')
  calculate(@Principal() actor: Actor, @Body() body: CalculateBody) {
    return this.service.calculate(actor, body);
  }
  @Get('register')
  @Header('Cache-Control', 'private, no-store')
  register(
    @Principal() actor: Actor,
    @Query('from') from: string,
    @Query('to') to: string,
    @Query('employeeId') employeeId?: string,
  ) {
    return this.service.register(actor, from, to, employeeId);
  }
  @Get('daily/:id')
  @Header('Cache-Control', 'private, no-store')
  detail(@Principal() actor: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.detail(actor, id);
  }
  @Post('regularizations')
  @Need('tenant.attendance.regularize')
  @Header('Cache-Control', 'private, no-store')
  correct(@Principal() actor: Actor, @Body() body: CorrectionBody) {
    return this.service.regularize(actor, body);
  }
  @Post('regularizations/:id/approve')
  @Need('tenant.attendance.approve')
  @Header('Cache-Control', 'private, no-store')
  approve(@Principal() actor: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.decide(actor, id, true, null);
  }
  @Post('regularizations/:id/reject')
  @Need('tenant.attendance.approve')
  @Header('Cache-Control', 'private, no-store')
  reject(
    @Principal() actor: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body('reason') reason: unknown,
  ) {
    return this.service.decide(actor, id, false, reason);
  }
  @Get('summaries')
  @Header('Cache-Control', 'private, no-store')
  summaries(
    @Principal() actor: Actor,
    @Query('month') month: string,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(10), ParseIntPipe) limit: number,
  ) {
    return this.service.summaries(actor, month, page, limit);
  }
  @Get('summary')
  @Header('Cache-Control', 'private, no-store')
  summary(
    @Principal() actor: Actor,
    @Query('employeeId', ParseUUIDPipe) employeeId: string,
    @Query('month') month: string,
  ) {
    return this.service.summary(actor, employeeId, month);
  }
}
@Module({
  imports: [AuthModule, TenantAdminModule, FormulaModule],
  controllers: [AttendanceController, AttendanceReviewController],
  providers: [Access, AttendanceService, AttendanceReviewService],
  exports: [AttendanceReviewService],
})
export class AttendanceModule {}
