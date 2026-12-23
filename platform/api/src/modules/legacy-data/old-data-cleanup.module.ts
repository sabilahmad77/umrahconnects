import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { PrismaModule } from '../../prisma/prisma.module';
import { AuditModule } from '../audit/audit.module';
import { StorageService } from '../storage/storage.service';
import { OldAuditRowsService } from './old-audit-rows.service';
import { OldFilesService } from './old-files.service';

const base = [
  ConfigModule.forRoot({
    isGlobal: true,
    envFilePath: ['.env.local', '.env'],
    ignoreEnvFile: process.env.NODE_ENV === 'production',
  }),
  PrismaModule,
  AuditModule,
];

/** The smallest application context the command needs: no HTTP server, no guards. */
@Module({ imports: base, providers: [StorageService, OldFilesService] })
export class OldFilesModule {}

/** The audit log step runs where there is a database and nothing else: no storage settings, no disk. */
@Module({ imports: base, providers: [OldAuditRowsService] })
export class OldAuditRowsModule {}
