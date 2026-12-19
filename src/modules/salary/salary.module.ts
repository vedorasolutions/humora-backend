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
import {
  SalaryService,
  type ComponentBody,
  type PolicyBody,
  type StructureBody,
  type AssignmentBody,
} from './salary.service.js';

@Controller('salary-setup')
@UseGuards(AuthGuard, PermissionGuard)
@Need('tenant.salary.read')
export class SalaryController {
  constructor(private readonly service: SalaryService) {}
  @Get()
  @Header('Cache-Control', 'private, no-store')
  list(@Principal() actor: Actor) {
    return this.service.list(actor);
  }
  @Header('Cache-Control', 'private, no-store')
  @Post('components')
  @Need('tenant.salary.manage')
  component(@Principal() actor: Actor, @Body() body: ComponentBody) {
    return this.service.createComponent(actor, body);
  }
  @Header('Cache-Control', 'private, no-store')
  @Post('policies')
  @Need('tenant.salary.manage')
  policy(@Principal() actor: Actor, @Body() body: PolicyBody) {
    return this.service.createPolicy(actor, body);
  }
  @Header('Cache-Control', 'private, no-store')
  @Post('structures')
  @Need('tenant.salary.manage')
  structure(@Principal() actor: Actor, @Body() body: StructureBody) {
    return this.service.createStructure(actor, body);
  }
  @Header('Cache-Control', 'private, no-store')
  @Post('simulate')
  simulate(
    @Principal() actor: Actor,
    @Body()
    body: {
      structureId: string;
      effectiveFrom: string;
      inputs: Record<string, unknown>;
    },
  ) {
    return this.service.simulate(actor, body);
  }
  @Header('Cache-Control', 'private, no-store')
  @Post('assignments')
  @Need('tenant.salary.manage')
  assignment(@Principal() actor: Actor, @Body() body: AssignmentBody) {
    return this.service.createAssignment(actor, body);
  }
  @Header('Cache-Control', 'private, no-store')
  @Post('assignments/:id/revise')
  @Need('tenant.salary.manage')
  revise(
    @Principal() actor: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: AssignmentBody,
  ) {
    return this.service.createAssignment(actor, body, id);
  }
  @Header('Cache-Control', 'private, no-store')
  @Post('assignments/:id/submit')
  @Need('tenant.salary.manage')
  submit(@Principal() actor: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.transition(actor, id, 'submit');
  }
  @Header('Cache-Control', 'private, no-store')
  @Post('assignments/:id/approve')
  @Need('tenant.salary.approve')
  approve(@Principal() actor: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.transition(actor, id, 'approve');
  }
  @Header('Cache-Control', 'private, no-store')
  @Post('assignments/:id/reject')
  @Need('tenant.salary.approve')
  reject(
    @Principal() actor: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body('reason') reason: unknown,
  ) {
    return this.service.transition(actor, id, 'reject', reason);
  }
  @Header('Cache-Control', 'private, no-store')
  @Post('assignments/:id/withdraw')
  @Need('tenant.salary.manage')
  withdraw(
    @Principal() actor: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body('reason') reason: unknown,
  ) {
    return this.service.transition(actor, id, 'withdraw', reason);
  }
  @Header('Cache-Control', 'private, no-store')
  @Get('assignments/:id')
  detail(@Principal() actor: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.detail(actor, id);
  }
  @Header('Cache-Control', 'private, no-store')
  @Get('employees/:id/effective')
  effective(
    @Principal() actor: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('date') when: string,
  ) {
    return this.service.effective(actor, id, when);
  }
}
@Module({
  imports: [AuthModule, TenantAdminModule, FormulaModule],
  controllers: [SalaryController],
  providers: [Access, SalaryService],
})
export class SalaryModule {}
