import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { InvitationAnswersController, MembersController } from './members.controller';
import { MembersService } from './members.service';
import { InvitationAnswersService } from './invitation-answers.service';

@Module({
  imports: [AuditModule, AuthModule],
  controllers: [MembersController, InvitationAnswersController],
  providers: [MembersService, InvitationAnswersService],
})
export class MembersModule {}
