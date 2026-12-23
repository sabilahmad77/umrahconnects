import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { ExpiryRemindersService } from './expiry-reminders.service';

@Module({ imports: [PrismaModule, NotificationsModule], providers: [ExpiryRemindersService] })
export class RemindersModule {}
