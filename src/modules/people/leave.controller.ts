import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  Post,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { AuthGuard } from '../../auth/auth.guard.js';
import { Principal, type Actor } from './access.js';
import { LeaveService } from './leave.service.js';
import { upload, type Upload } from './storage.js';
import type { Input } from './leave.math.js';

@Controller('leave')
@UseGuards(AuthGuard)
export class LeaveController {
  constructor(private service: LeaveService) {}
  @Post('workflows') workflows(@Principal() p: Actor) {
    return this.service.workflows(p);
  }
  @Post('workflows/save') saveWorkflow(
    @Principal() p: Actor,
    @Body() b: Input,
  ) {
    return this.service.workflows(p, b);
  }
  @Post('workspace/:mode') workspace(
    @Principal() p: Actor,
    @Param('mode') mode: string,
    @Body() b: Input,
  ) {
    return this.service.workspace(p, mode, b.sync === true);
  }
  @Post('types') save(@Principal() p: Actor, @Body() b: Input) {
    return this.service.saveType(p, b);
  }
  @Post('types/:id/delete') remove(
    @Principal() p: Actor,
    @Param('id') id: string,
  ) {
    return this.service.remove(p, id);
  }
  @Post('policies') publish(@Principal() p: Actor, @Body() b: Input) {
    return this.service.publish(p, b);
  }
  @Post('assignments') configure(@Principal() p: Actor, @Body() b: Input) {
    return this.service.configure(p, b);
  }
  @Post('adjustments') adjust(@Principal() p: Actor, @Body() b: Input) {
    return this.service.adjust(p, b);
  }
  @Post('preview') preview(@Principal() p: Actor, @Body() b: Input) {
    return this.service.apply(p, b, true);
  }
  @Post('applications') @UseInterceptors(upload()) apply(
    @Principal() p: Actor,
    @Body() b: Input,
    @UploadedFile() f?: Upload,
  ) {
    return this.service.apply(p, b, false, f);
  }
  @Post('applications/:id/decision') decide(
    @Principal() p: Actor,
    @Param('id') id: string,
    @Body() b: Input,
  ) {
    return this.service.decide(p, id, b);
  }
  @Get('applications/:id/file')
  @Header('Cache-Control', 'private, no-store')
  file(@Principal() p: Actor, @Param('id') id: string) {
    return this.service.file(p, id);
  }
}
