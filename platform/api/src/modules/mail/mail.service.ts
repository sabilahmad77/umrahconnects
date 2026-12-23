import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as nodemailer from 'nodemailer';
import { emailHtml } from './email-content';

export type MailDriver = 'smtp' | 'log' | 'none';

type SmtpError = Error & { code?: string; responseCode?: number };

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

/** Connecting, greeting and each later step: a hung server must not hold a person's request. */
const SMTP_TIMEOUT_MS = 8_000;
/** After the server could not be reached, callers are told at once instead of each waiting for it. */
const OUTAGE_PAUSE_MS = 60_000;

/** SMTP refused the message or could not be reached. Carries no address: the server's text quotes it. */
export class MailNotDeliveredError extends Error {
  constructor(
    reason: string,
    /** The server refused this message for good; sending it again would not help. */
    readonly permanent: boolean,
  ) {
    super(`email not delivered (${reason})`);
  }
}

/**
 * Outbound email behind one seam.
 *  - `smtp`: real delivery (Hostinger mail, SES SMTP, SendGrid SMTP …).
 *  - `log`:  development only — prints the message with its links. Refused in production.
 *  - `none`: no delivery; callers get `delivered: false` and must not claim success.
 */
@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private transporter?: nodemailer.Transporter;
  private outageUntil = 0;

  constructor(private readonly config: ConfigService) {
    if (this.driver === 'smtp' && this.missing().length === 0) {
      this.transporter = nodemailer.createTransport({
        host: this.config.get<string>('SMTP_HOST'),
        port: Number(this.config.get<string>('SMTP_PORT', '587')),
        secure: this.config.get<string>('SMTP_SECURE', 'false') === 'true',
        auth: { user: this.config.get<string>('SMTP_USER'), pass: this.config.get<string>('SMTP_PASS') },
        connectionTimeout: SMTP_TIMEOUT_MS,
        greetingTimeout: SMTP_TIMEOUT_MS,
        socketTimeout: SMTP_TIMEOUT_MS,
      });
    }
  }

  private get isProduction() {
    return this.config.get<string>('NODE_ENV') === 'production';
  }

  get driver(): MailDriver {
    const configured = this.config.get<string>('MAIL_DRIVER');
    if (configured === 'smtp' || configured === 'none') return configured;
    if (configured === 'log') return this.isProduction ? 'none' : 'log';
    return this.isProduction ? 'none' : 'log';
  }

  missing(): string[] {
    if (this.driver !== 'smtp') return [];
    return ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASS', 'MAIL_FROM'].filter((k) => !this.config.get(k));
  }

  get status() {
    return { driver: this.driver, configured: this.driver !== 'none' && this.missing().length === 0, missing: this.missing() };
  }

  /** False when no transport is configured, and for a minute after the mail server could not be reached. */
  get canDeliver(): boolean {
    return this.status.configured && Date.now() >= this.outageUntil;
  }

  /** Returns whether the message was handed to a real or development transport. Never throws for `none`. */
  async send(message: MailMessage): Promise<{ delivered: boolean; driver: MailDriver }> {
    const driver = this.driver;
    if (driver === 'none') {
      this.logger.warn('Mail not sent (MAIL_DRIVER=none)');
      return { delivered: false, driver };
    }
    if (driver === 'log') {
      // Development only (`driver` is never `log` in production). Printed past the logger, which hides the address and
      // the one-time link that a developer needs here.
      process.stdout.write(`[dev-mail] to=${message.to} subject="${message.subject}"\n${message.text}\n`);
      return { delivered: true, driver };
    }
    if (!this.transporter) {
      throw new ServiceUnavailableException(`Mail is not configured. Missing: ${this.missing().join(', ')}`);
    }
    try {
      await this.transporter.sendMail({
        from: this.config.get<string>('MAIL_FROM'),
        to: message.to,
        subject: message.subject,
        text: message.text,
        html: message.html ?? emailHtml(message.text),
      });
    } catch (err) {
      throw this.notDelivered(err as SmtpError);
    }
    this.outageUntil = 0;
    this.logger.log('Mail delivered via SMTP');
    return { delivered: true, driver };
  }

  private notDelivered(err: SmtpError): MailNotDeliveredError {
    const reason = [err.code, err.responseCode].filter(Boolean).join(' ') || err.name;
    // The server answered about this one message: others may still go through.
    const aboutThisMessage = err.code === 'EENVELOPE' || err.code === 'EMESSAGE';
    if (!aboutThisMessage) {
      this.outageUntil = Date.now() + OUTAGE_PAUSE_MS;
      this.logger.error(`Email is failing: the mail server could not be used (${reason})`);
    }
    return new MailNotDeliveredError(reason, aboutThisMessage && (err.responseCode ?? 0) >= 500);
  }
}
