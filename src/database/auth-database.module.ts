import { Global, Module } from '@nestjs/common';
import { AuthDatabaseService } from './auth-database.service.js';

@Global()
@Module({
  providers: [AuthDatabaseService],
  exports: [AuthDatabaseService],
})
export class AuthDatabaseModule {}
