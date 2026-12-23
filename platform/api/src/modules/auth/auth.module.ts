import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { GoogleAuthService } from './google.service';
import { JwtStrategy } from './strategies/jwt.strategy';
import { AccountController } from './account.controller';
import { AccountDeletionService } from './account-deletion.service';
import { AuditModule } from '../audit/audit.module';
import { ContentFilterModule } from '../content-filter/content-filter.module';
import { PaymentsModule } from '../payments/payments.module';

@Module({
  imports: [
    PassportModule,
    AuditModule,
    ContentFilterModule,
    // B29: account deletion redacts the person's payment-provider customers.
    PaymentsModule,
    JwtModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        secret: config.getOrThrow<string>('JWT_SECRET'),
        signOptions: {
          algorithm: 'HS256',
          issuer: 'umrah-connects',
          audience: 'umrah-connects-api',
        },
        verifyOptions: { algorithms: ['HS256'], issuer: 'umrah-connects' },
      }),
    }),
  ],
  controllers: [AuthController, AccountController],
  // AccountDeletionService uses StorageService from the @Global StorageModule (which imports
  // this module), so it is resolved from the global scope rather than imported here.
  providers: [AuthService, GoogleAuthService, JwtStrategy, AccountDeletionService],
  exports: [AuthService, JwtModule],
})
export class AuthModule {}
