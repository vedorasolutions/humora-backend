import {
  Body,
  Controller,
  DefaultValuePipe,
  Get,
  Header,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '../../auth/auth.guard.js';
import { PermissionGuard } from '../../auth/permission.guard.js';
import { RequireTenantPermission as Need } from '../../auth/permission.decorator.js';
import { Principal, type Actor } from '../people/access.js';
import {
  AttendanceReviewService,
  type WorkflowBody,
  type SubmitBody,
  type StageBody,
  type BulkBody,
} from './attendance-review.service.js';
@Controller('attendance')
@UseGuards(AuthGuard, PermissionGuard)
@Need('tenant.attendance.read')
export class AttendanceReviewController {
  constructor(private readonly service: AttendanceReviewService) {}
  @Post('verification/:id/verify')
  @Need('tenant.attendance.verify')
  @Header('Cache-Control', 'private, no-store')
  verify(
    @Principal() actor: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body('reason') reason: unknown,
  ) {
    return this.service.verify(actor, id, true, reason);
  }
  @Post('verification/:id/exception')
  @Need('tenant.attendance.verify')
  @Header('Cache-Control', 'private, no-store')
  exception(
    @Principal() actor: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body('reason') reason: unknown,
  ) {
    return this.service.verify(actor, id, false, reason);
  }
  @Get('review/workflows')
  @Header('Cache-Control', 'private, no-store')
  workflows(@Principal() actor: Actor) {
    return this.service.workflows(actor);
  }
  @Post('review/workflows')
  @Need('tenant.attendance.manage')
  @Header('Cache-Control', 'private, no-store')
  workflow(@Principal() actor: Actor, @Body() body: WorkflowBody) {
    return this.service.createWorkflow(actor, body);
  }
  @Get('review/months')
  @Header('Cache-Control', 'private, no-store')
  months(
    @Principal() actor: Actor,
    @Query('month') month: string,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number,
  ) {
    return this.service.months(actor, month, page, limit);
  }
  @Get('review/preview')
  @Header('Cache-Control', 'private, no-store')
  preview(
    @Principal() actor: Actor,
    @Query('employeeId', ParseUUIDPipe) employeeId: string,
    @Query('month') month: string,
  ) {
    return this.service.preview(actor, employeeId, month);
  }
  @Post('review/submit')
  @Need('tenant.attendance.manage')
  @Header('Cache-Control', 'private, no-store')
  submit(@Principal() actor: Actor, @Body() body: SubmitBody) {
    return this.service.submit(actor, body);
  }
  @Post('review/bulk-approve')
  @Need('tenant.attendance.approve')
  @Header('Cache-Control', 'private, no-store')
  bulk(@Principal() actor: Actor, @Body() body: BulkBody) {
    return this.service.bulkApprove(actor, body);
  }
  @Get('review/:id')
  @Header('Cache-Control', 'private, no-store')
  detail(@Principal() actor: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.detail(actor, id);
  }
  @Post('review/:id/approve')
  @Need('tenant.attendance.approve')
  @Header('Cache-Control', 'private, no-store')
  approve(
    @Principal() actor: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: StageBody,
  ) {
    return this.service.approve(actor, id, body);
  }
  @Post('review/:id/reject')
  @Need('tenant.attendance.approve')
  @Header('Cache-Control', 'private, no-store')
  reject(
    @Principal() actor: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: StageBody,
  ) {
    return this.service.closeRequest(actor, id, 'REJECT', body);
  }
  @Post('review/:id/withdraw')
  @Need('tenant.attendance.manage')
  @Header('Cache-Control', 'private, no-store')
  withdraw(
    @Principal() actor: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: StageBody,
  ) {
    return this.service.closeRequest(actor, id, 'WITHDRAW', body);
  }
  @Post('review/:id/lock')
  @Need('tenant.attendance.lock')
  @Header('Cache-Control', 'private, no-store')
  lock(
    @Principal() actor: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body('reason') reason: unknown,
  ) {
    return this.service.lock(actor, id, reason);
  }
  @Post('review/:id/reopen')
  @Need('tenant.attendance.reopen')
  @Header('Cache-Control', 'private, no-store')
  reopen(
    @Principal() actor: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body('reason') reason: unknown,
  ) {
    return this.service.reopen(actor, id, reason);
  }
}
