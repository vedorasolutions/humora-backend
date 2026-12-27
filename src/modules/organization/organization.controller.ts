import {
  Body,
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Param,
  Query,
  ParseUUIDPipe,
  ParseIntPipe,
  DefaultValuePipe,
  UseGuards,
  createParamDecorator,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  CanActivate,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { AuthGuard } from '../../auth/auth.guard.js';
import type { AuthenticatedRequest } from '../../auth/auth-context.js';
import { RequireTenantPermission } from '../../auth/permission.decorator.js';
import { PermissionGuard } from '../../auth/permission.guard.js';
import { AuthDatabaseService } from '../../database/auth-database.service.js';
import { ReferenceFormDto, referenceKind } from './reference-form.js';
import { employeeLookupKind } from './employee-lookups.js';
import { OrganizationService } from './organization.service.js';
import {
  ProfileDto,
  MasterDto,
  EmployeeLookupDto,
  BankDto,
  EmploymentTypeDto,
  HolidayDto,
  WeeklyOffDto,
  ShiftDto,
} from './organization.dto.js';

function principal(context: ExecutionContext) {
  const auth = context
    .switchToHttp()
    .getRequest<AuthenticatedRequest>().authContext;
  if (auth?.scope !== 'TENANT') throw new ForbiddenException();
  return auth;
}
const TenantId = createParamDecorator(
  (_: unknown, context: ExecutionContext) => principal(context).tenantId,
);

// Calendars can affect every branch, including those outside a scoped manager's assignments.
@Injectable()
class CalendarGuard implements CanActivate {
  constructor(private readonly authDb: AuthDatabaseService) {}
  async canActivate(context: ExecutionContext) {
    const { tenantId, membershipId, companyPermissions } = principal(context);
    if (companyPermissions)
      return companyPermissions.includes('tenant.branches.manage');
    const [result] = await this.authDb.$queryRaw<{ allowed: boolean }[]>`
 SELECT humora_app.has_tenant_permission(${tenantId}::uuid,${membershipId},'tenant.branches.manage') AS allowed`;
    return result?.allowed === true;
  }
}

@ApiTags('organization')
@Controller('organization')
@UseGuards(AuthGuard, PermissionGuard)
@RequireTenantPermission('tenant.organization.manage')
export class OrganizationController {
  constructor(private readonly service: OrganizationService) {}

  @Get('employee-lookups/:kind')
  listEmployeeLookup(
    @TenantId() tenantId: string,
    @Param('kind') kind: string,
  ) {
    return this.service.listEmployeeLookup(tenantId, employeeLookupKind(kind));
  }
  @Post('employee-lookups/:kind')
  createEmployeeLookup(
    @TenantId() tenantId: string,
    @Param('kind') kind: string,
    @Body() input: EmployeeLookupDto,
  ) {
    return this.service.saveEmployeeLookup(
      tenantId,
      employeeLookupKind(kind),
      input,
    );
  }
  @Put('employee-lookups/:kind/:id')
  updateEmployeeLookup(
    @TenantId() tenantId: string,
    @Param('kind') kind: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: EmployeeLookupDto,
  ) {
    return this.service.saveEmployeeLookup(
      tenantId,
      employeeLookupKind(kind),
      input,
      id,
    );
  }
  @Delete('employee-lookups/:kind/:id')
  deleteEmployeeLookup(
    @TenantId() tenantId: string,
    @Param('kind') kind: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.deleteEmployeeLookup(
      tenantId,
      employeeLookupKind(kind),
      id,
    );
  }

  @Get('form-settings/:kind')
  referenceForm(@TenantId() tenantId: string, @Param('kind') kind: string) {
    return this.service.referenceForm(tenantId, referenceKind(kind));
  }
  @Put('form-settings/:kind')
  configureReferenceForm(
    @TenantId() tenantId: string,
    @Param('kind') kind: string,
    @Body() input: ReferenceFormDto,
  ) {
    return this.service.configureReferenceForm(
      tenantId,
      referenceKind(kind),
      input,
    );
  }

  @Get('profile')
  profile(@TenantId() tenantId: string) {
    return this.service.profile(tenantId);
  }
  @Put('profile')
  updateProfile(@TenantId() tenantId: string, @Body() input: ProfileDto) {
    return this.service.updateProfile(tenantId, input);
  }

  @Get('departments')
  listDepartments(@TenantId() tenantId: string) {
    return this.service.listDepartments(tenantId);
  }
  @Post('departments')
  createDepartment(@TenantId() tenantId: string, @Body() input: MasterDto) {
    return this.service.saveDepartment(tenantId, input);
  }
  @Put('departments/:id')
  updateDepartment(
    @TenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: MasterDto,
  ) {
    return this.service.saveDepartment(tenantId, input, id);
  }
  @Delete('departments/:id')
  deleteDepartment(
    @TenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.deleteDepartment(tenantId, id);
  }

  @Get('designations')
  listDesignations(@TenantId() tenantId: string) {
    return this.service.listDesignations(tenantId);
  }
  @Post('designations')
  createDesignation(@TenantId() tenantId: string, @Body() input: MasterDto) {
    return this.service.saveDesignation(tenantId, input);
  }
  @Put('designations/:id')
  updateDesignation(
    @TenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: MasterDto,
  ) {
    return this.service.saveDesignation(tenantId, input, id);
  }
  @Delete('designations/:id')
  deleteDesignation(
    @TenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.deleteDesignation(tenantId, id);
  }

  @Get('grades')
  listGrades(@TenantId() tenantId: string) {
    return this.service.listGrades(tenantId);
  }
  @Post('grades')
  createGrade(@TenantId() tenantId: string, @Body() input: MasterDto) {
    return this.service.saveGrade(tenantId, input);
  }
  @Put('grades/:id')
  updateGrade(
    @TenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: MasterDto,
  ) {
    return this.service.saveGrade(tenantId, input, id);
  }
  @Delete('grades/:id')
  deleteGrade(
    @TenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.deleteGrade(tenantId, id);
  }

  @Get('employment-types')
  listEmploymentTypes(@TenantId() tenantId: string) {
    return this.service.listEmploymentTypes(tenantId);
  }
  @Post('employment-types')
  createEmploymentType(
    @TenantId() tenantId: string,
    @Body() input: EmploymentTypeDto,
  ) {
    return this.service.saveEmploymentType(tenantId, input);
  }
  @Put('employment-types/:id')
  updateEmploymentType(
    @TenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: EmploymentTypeDto,
  ) {
    return this.service.saveEmploymentType(tenantId, input, id);
  }
  @Delete('employment-types/:id')
  deleteEmploymentType(
    @TenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.deleteEmploymentType(tenantId, id);
  }

  @Get('banks')
  listBanks(@TenantId() tenantId: string) {
    return this.service.listBanks(tenantId);
  }
  @Post('banks')
  createBank(@TenantId() tenantId: string, @Body() input: BankDto) {
    return this.service.saveBank(tenantId, input);
  }
  @Put('banks/:id')
  updateBank(
    @TenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: BankDto,
  ) {
    return this.service.saveBank(tenantId, input, id);
  }
  @Delete('banks/:id')
  deleteBank(
    @TenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.deleteBank(tenantId, id);
  }

  @Get('shifts')
  listShifts(@TenantId() tenantId: string) {
    return this.service.listShifts(tenantId);
  }
  @Post('shifts')
  createShift(@TenantId() tenantId: string, @Body() input: ShiftDto) {
    return this.service.saveShift(tenantId, input);
  }
  @Put('shifts/:id')
  updateShift(
    @TenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: ShiftDto,
  ) {
    return this.service.saveShift(tenantId, input, id);
  }
  @Delete('shifts/:id')
  deleteShift(
    @TenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.deleteShift(tenantId, id);
  }

  @Get('holidays')
  @UseGuards(CalendarGuard)
  listHolidays(
    @TenantId() tenantId: string,
    @Query(
      'year',
      new DefaultValuePipe(new Date().getUTCFullYear()),
      ParseIntPipe,
    )
    year: number,
  ) {
    return this.service.listHolidays(tenantId, year);
  }
  @Post('holidays')
  @UseGuards(CalendarGuard)
  createHoliday(@TenantId() tenantId: string, @Body() input: HolidayDto) {
    return this.service.saveHoliday(tenantId, input);
  }
  @Put('holidays/:id')
  @UseGuards(CalendarGuard)
  updateHoliday(
    @TenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: HolidayDto,
  ) {
    return this.service.saveHoliday(tenantId, input, id);
  }
  @Delete('holidays/:id')
  @UseGuards(CalendarGuard)
  deleteHoliday(
    @TenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.deleteHoliday(tenantId, id);
  }

  @Get('weekly-offs')
  @UseGuards(CalendarGuard)
  listWeeklyOffs(@TenantId() tenantId: string) {
    return this.service.listWeeklyOffs(tenantId);
  }
  @Post('weekly-offs')
  @UseGuards(CalendarGuard)
  createWeeklyOff(@TenantId() tenantId: string, @Body() input: WeeklyOffDto) {
    return this.service.saveWeeklyOff(tenantId, input);
  }
  @Put('weekly-offs/:id')
  @UseGuards(CalendarGuard)
  updateWeeklyOff(
    @TenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: WeeklyOffDto,
  ) {
    return this.service.saveWeeklyOff(tenantId, input, id);
  }
  @Delete('weekly-offs/:id')
  @UseGuards(CalendarGuard)
  deleteWeeklyOff(
    @TenantId() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.deleteWeeklyOff(tenantId, id);
  }
}
