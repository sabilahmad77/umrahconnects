import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { PaymentsService } from './payments.service';

const EVERY_MS = 15 * 60_000;

/** Runs PaymentsService.retryCustomerRedactions while the API is up. Tests call the method themselves. */
@Injectable()
export class CustomerRedactionJob implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(CustomerRedactionJob.name);
  private timer?: NodeJS.Timeout;

  constructor(private payments: PaymentsService) {}

  onApplicationBootstrap() {
    if (process.env.NODE_ENV === 'test') return;
    this.timer = setInterval(() => void this.run(), EVERY_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  private async run() {
    try {
      const out = await this.payments.retryCustomerRedactions();
      if (out.redacted || out.failed) this.logger.log(`Customer redaction retry: ${JSON.stringify(out)}`);
    } catch (err) {
      this.logger.error(`Customer redaction retry failed: ${(err as Error).name}`);
    }
  }
}
