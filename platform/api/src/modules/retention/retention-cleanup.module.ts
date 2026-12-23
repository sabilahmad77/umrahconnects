import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { PrismaModule } from '../../prisma/prisma.module';
import { AuditModule } from '../audit/audit.module';
import { TravelerErasureService } from '../pilgrims/traveler-erasure.service';
import { StorageService } from '../storage/storage.service';
import { AuditDetailsService } from './audit-details.service';
import { RetentionCleanupService } from './retention-cleanup.service';

const base = [
  ConfigModule.forRoot({
    isGlobal: true,
    envFilePath: ['.env.local', '.env'],
    ignoreEnvFile: process.env.NODE_ENV === 'production',
  }),
  PrismaModule,
  AuditModule,
];

/** The smallest application context the clean-up command needs: no HTTP server, no guards. */
@Module({ imports: base, providers: [StorageService, TravelerErasureService, RetentionCleanupService] })
export class RetentionCleanupModule {}

/** The audit log step runs where there is a database and nothing else: no storage settings, no disk. */
@Module({ imports: base, providers: [AuditDetailsService] })
export class AuditDetailsModule {}
