import {
  Controller,
  Get,
  Post,
  Put,
  UseGuards,
  UseInterceptors,
  Header,
  Param,
  Query,
  UploadedFile,
  Body,
} from '@nestjs/common';
import { AuthGuard } from '../../auth/auth.guard.js';
import { Principal, type Actor, check } from './access.js';
import { PortalService } from './portal.service.js';
import { DocumentsService, FileDto } from './documents.service.js';
import { EmployeeDto } from './employee.dto.js';
import { upload, type Upload } from './storage.js';
function audience(value: string) {
  check(value === 'mine' || value === 'company', 'Unknown document library.');
  return value;
}
const privateResponse = () => Header('Cache-Control', 'private, no-store');
@Controller('self-service')
@UseGuards(AuthGuard)
export class PortalController {
  constructor(
    private portal: PortalService,
    private docs: DocumentsService,
  ) {}
  @Get() @privateResponse() profile(@Principal() p: Actor) {
    return this.portal.profile(p);
  }
  @Put() @UseInterceptors(upload(true)) edit(
    @Principal() p: Actor,
    @Body() d: EmployeeDto,
    @UploadedFile() file?: Upload,
  ) {
    return this.portal.update(p, d.payload, file);
  }
  @Get('photo') @privateResponse() photo(@Principal() p: Actor) {
    return this.portal.photo(p);
  }
  @Get('team') @privateResponse() team(@Principal() p: Actor) {
    return this.portal.team(p);
  }
  @Get('team/:id') @privateResponse() report(
    @Principal() p: Actor,
    @Param('id') id: string,
  ) {
    return this.portal.report(p, id);
  }
  @Get('team/:id/photo') @privateResponse() teamPhoto(
    @Principal() p: Actor,
    @Param('id') id: string,
  ) {
    return this.portal.photo(p, id);
  }
  @Get('documents/:library') @privateResponse() library(
    @Principal() p: Actor,
    @Param('library') library: string,
  ) {
    return this.docs.portal(p, audience(library));
  }
  @Post('documents/mine') @UseInterceptors(upload()) add(
    @Principal() p: Actor,
    @Body() d: FileDto,
    @UploadedFile() f: Upload,
  ) {
    return this.docs.upload(p, d, f, true);
  }
  @Get('documents/:library/:id/versions/:version') @privateResponse() file(
    @Principal() p: Actor,
    @Param('library') library: string,
    @Param('id') id: string,
    @Param('version') version: string,
    @Query('preview') preview?: string,
  ) {
    return this.docs.portalFile(
      p,
      audience(library),
      id,
      version,
      preview === '1',
    );
  }
  @Get('team/:report/documents') @privateResponse() teamDocs(
    @Principal() p: Actor,
    @Param('report') report: string,
  ) {
    return this.docs.portal(p, { report });
  }
  @Get('team/:report/documents/:id/versions/:version')
  @privateResponse()
  teamFile(
    @Principal() p: Actor,
    @Param('report') report: string,
    @Param('id') id: string,
    @Param('version') version: string,
    @Query('preview') preview?: string,
  ) {
    return this.docs.portalFile(p, { report }, id, version, preview === '1');
  }
}
