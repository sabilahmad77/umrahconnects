import { Global, Module } from '@nestjs/common';
import { MailService } from './mail.service';
import { WaitingMailService } from './waiting-mail.service';

@Global()
@Module({ providers: [MailService, WaitingMailService], exports: [MailService, WaitingMailService] })
export class MailModule {}
