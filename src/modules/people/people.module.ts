import {
  Module,
  BadRequestException,
  Controller,
  UseGuards,
  Get,
  Post,
  Put,
  Delete,
  Body,
  Param,
  Query,
  UseInterceptors,
  UploadedFile,
  Header,
  StreamableFile,
} from '@nestjs/common';
import { csvCell } from './reports.js';
import { AttendanceModule } from '../attendance/attendance.module.js';
import { PayrollModule } from '../payroll/payroll.module.js';
import { WorkspaceController } from './workspace.controller.js';
import { ReportsController } from './reports.controller.js';
import { LeaveController } from './leave.controller.js';
import { LeaveService } from './leave.service.js';
import { AuthModule } from '../../auth/auth.module.js';
import { PortalController } from './portal.controller.js';
import { PortalService } from './portal.service.js';
import { AuthGuard } from '../../auth/auth.guard.js';
import { PermissionGuard } from '../../auth/permission.guard.js';
import { RequireTenantPermission as Need } from '../../auth/permission.decorator.js';
import { TenantAdminModule } from '../tenant-admin/tenant-admin.module.js';
import { Access, Principal, type Actor } from './access.js';
import { Storage, upload, type Upload } from './storage.js';
import { EmployeeDto, StatusDto } from './employee.dto.js';
import { EmployeeCodeDto } from './employee-code.js';
import { EmployeeFormDto } from './employee-form.js';
import { EmployeesService } from './employees.service.js';
import {
  DocumentsService,
  CategoryDto,
  TypeDto,
  FileDto,
  DecisionDto,
} from './documents.service.js';
@Controller('employees')
@UseGuards(AuthGuard, PermissionGuard)
@Need('tenant.employees.read')
class EmployeesController {
  constructor(private service: EmployeesService) {}
  @Get() list(@Principal() p: Actor) {
    return this.service.list(p);
  }
  @Get('form-settings')
  formSettings(@Principal() p: Actor) {
    return this.service.formSettings(p);
  }
  @Put('form-settings')
  @Need('tenant.organization.manage')
  configureForm(@Principal() p: Actor, @Body() input: EmployeeFormDto) {
    return this.service.configureForm(p, input);
  }
  @Get('code-settings')
  @Need('tenant.organization.manage')
  codeSettings(@Principal() p: Actor) {
    return this.service.codeSettings(p);
  }
  @Put('code-settings')
  @Need('tenant.organization.manage')
  configureCode(@Principal() p: Actor, @Body() input: EmployeeCodeDto) {
    return this.service.configureCode(p, input);
  }
  @Get('code-preview')
  @Need('tenant.employees.manage')
  codePreview(@Principal() p: Actor) {
    return this.service.codePreview(p);
  }
  @Get('separation-types')
  @Need('tenant.employees.separate')
  separationTypes(@Principal() p: Actor) {
    return this.service.separationTypes(p);
  }
  @Get('masters') masters(@Principal() p: Actor) {
    return this.service.masters(p);
  }
  @Put('departments/:id/head')
  assignHead(
    @Principal() p: Actor,
    @Param('id') id: string,
    @Body('employeeId') employeeId: unknown,
  ) {
    if (typeof employeeId !== 'string')
      throw new BadRequestException('Employee selection required.');
    return this.service.assignHead(p, id, employeeId);
  }
  @Get('export')
  @Header('Cache-Control', 'private, no-store')
  async csv(@Principal() p: Actor) {
    const rows = await this.service.list(p, true);
    const body = [
      'Code,First name,Last name,Branch,Department,Designation,Telephone,Country,Employment type,Manager,Joining,Status',
      ...rows.map((r) =>
        [
          r.code,
          r.firstName,
          r.lastName,
          r.branch.name,
          r.department?.name,
          r.designation?.name,
          r.telephoneNumbers.join('; '),
          r.country?.name,
          r.employmentType?.name,
          r.manager?.code,
          r.joiningDate.toISOString().slice(0, 10),
          r.status,
        ]
          .map((v) => csvCell(v ?? ''))
          .join(','),
      ),
    ].join('\r\n');
    return new StreamableFile(Buffer.from(body), {
      type: 'text/csv',
      disposition: 'attachment; filename="employees.csv"',
    });
  }
  @Get(':id') @Header('Cache-Control', 'private, no-store') detail(
    @Principal() p: Actor,
    @Param('id') id: string,
  ) {
    return this.service.detail(p, id);
  }
  @Get(':id/photo') @Header('Cache-Control', 'private, no-store') photo(
    @Principal() p: Actor,
    @Param('id') id: string,
  ) {
    return this.service.photo(p, id);
  }
  @Post()
  @Need('tenant.employees.manage')
  @UseInterceptors(upload(true))
  create(
    @Principal() p: Actor,
    @Body() d: EmployeeDto,
    @UploadedFile() f?: Upload,
  ) {
    return this.service.save(p, d.payload, f);
  }
  @Put(':id')
  @Need('tenant.employees.manage')
  @UseInterceptors(upload(true))
  edit(
    @Principal() p: Actor,
    @Param('id') id: string,
    @Body() d: EmployeeDto,
    @UploadedFile() f?: Upload,
  ) {
    return this.service.save(p, d.payload, f, id);
  }
  @Delete(':id')
  @Need('tenant.employees.manage')
  remove(@Principal() p: Actor, @Param('id') id: string) {
    return this.service.remove(p, id);
  }
  @Post(':id/invite') invite(@Principal() p: Actor, @Param('id') id: string) {
    return this.service.invite(p, id);
  }
  @Post(':id/status') status(
    @Principal() p: Actor,
    @Param('id') id: string,
    @Body() d: StatusDto,
  ) {
    return this.service.status(p, id, d);
  }
}
@Controller('documents')
@UseGuards(AuthGuard, PermissionGuard)
@Need('tenant.documents.read')
class DocumentsController {
  constructor(private service: DocumentsService) {}
  @Get() @Header('Cache-Control', 'private, no-store') list(
    @Principal() p: Actor,
    @Query('employeeId') id?: string,
  ) {
    return this.service.list(p, id);
  }
  @Post('categories') category(@Principal() p: Actor, @Body() d: CategoryDto) {
    return this.service.category(p, d);
  }
  @Post('types') type(@Principal() p: Actor, @Body() d: TypeDto) {
    return this.service.type(p, d);
  }
  @Post()
  @Need('tenant.documents.manage')
  @UseInterceptors(upload())
  upload(@Principal() p: Actor, @Body() d: FileDto, @UploadedFile() f: Upload) {
    return this.service.upload(p, d, f);
  }
  @Post(':id/decision') decision(
    @Principal() p: Actor,
    @Param('id') id: string,
    @Body() d: DecisionDto,
  ) {
    return this.service.decision(p, id, d);
  }
  @Get(':id/versions/:version')
  @Header('Cache-Control', 'private, no-store')
  file(
    @Principal() p: Actor,
    @Param('id') id: string,
    @Param('version') version: string,
    @Query('preview') preview?: string,
  ) {
    return this.service.file(p, id, version, preview === '1');
  }
}
@Module({
  imports: [AuthModule, TenantAdminModule, AttendanceModule, PayrollModule],
  controllers: [
    WorkspaceController,
    ReportsController,
    LeaveController,
    EmployeesController,
    DocumentsController,
    PortalController,
  ],
  providers: [
    LeaveService,
    Access,
    Storage,
    EmployeesService,
    DocumentsService,
    PortalService,
  ],
})
export class PeopleModule {}
