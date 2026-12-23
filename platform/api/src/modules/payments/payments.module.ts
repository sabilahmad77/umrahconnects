import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { AuditModule } from '../audit/audit.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { CustomerRedactionJob } from './customer-redaction.job';
import { PaymentsController } from './payments.controller';
import { PaymentsService } from './payments.service';

@Module({
  imports: [PrismaModule, AuditModule, NotificationsModule],
  controllers: [PaymentsController],
  providers: [PaymentsService, CustomerRedactionJob],
  exports: [PaymentsService],
})
export class PaymentsModule {}
