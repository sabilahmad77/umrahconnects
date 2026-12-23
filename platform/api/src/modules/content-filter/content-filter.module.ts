import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { AuditModule } from '../audit/audit.module';
import { ContentFilterController } from './content-filter.controller';
import { ContentFilterService } from './content-filter.service';

@Module({
  imports: [PrismaModule, AuditModule],
  controllers: [ContentFilterController],
  providers: [ContentFilterService],
  exports: [ContentFilterService],
})
export class ContentFilterModule {}
