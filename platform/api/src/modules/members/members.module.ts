import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { AuthModule } from '../auth/auth.module';
import { InvitationAnswersController, MembersController } from './members.controller';
import { MembersService } from './members.service';
import { MemberRemovalService } from './member-removal.service';
import { InvitationAnswersService } from './invitation-answers.service';

@Module({
  imports: [AuditModule, AuthModule, NotificationsModule],
  controllers: [MembersController, InvitationAnswersController],
  providers: [MembersService, MemberRemovalService, InvitationAnswersService],
})
export class MembersModule {}
