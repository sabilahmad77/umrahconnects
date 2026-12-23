import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { AuditModule } from '../audit/audit.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { TravelersController } from './travelers.controller';
import { TravelerInvoicesService } from './traveler-invoices.service';
import { TravelerLinksService } from './traveler-links.service';
import { TravelerTripsService } from './traveler-trips.service';

@Module({
  imports: [PrismaModule, AuditModule, NotificationsModule],
  controllers: [TravelersController],
  providers: [TravelerLinksService, TravelerTripsService, TravelerInvoicesService],
})
export class TravelersModule {}
