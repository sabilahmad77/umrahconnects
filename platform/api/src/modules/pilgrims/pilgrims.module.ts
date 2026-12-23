import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { AuditModule } from '../audit/audit.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { PilgrimsController } from './pilgrims.controller';
import { PilgrimsService } from './pilgrims.service';
import { TravelerErasureService } from './traveler-erasure.service';
import { PilgrimAccountLinksController } from './account-links/pilgrim-account-links.controller';
import { PilgrimAccountLinksService } from './account-links/pilgrim-account-links.service';

@Module({
  imports: [PrismaModule, AuditModule, NotificationsModule],
  controllers: [PilgrimsController, PilgrimAccountLinksController],
  providers: [PilgrimsService, TravelerErasureService, PilgrimAccountLinksService],
  exports: [PilgrimsService],
})
export class PilgrimsModule {}
