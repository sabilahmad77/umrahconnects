import { ConsoleLogger, LogLevel } from '@nestjs/common';
import { redactText } from './redact';

/** The API's logger: Nest's console output without personal data or credentials (see redactText). */
export class AppLogger extends ConsoleLogger {
  constructor(logLevels: LogLevel[]) {
    super('', { logLevels });
  }

  protected formatMessage(...args: Parameters<ConsoleLogger['formatMessage']>): string {
    return redactText(super.formatMessage(...args));
  }

  protected printStackTrace(stack: string): void {
    super.printStackTrace(stack && redactText(stack));
  }
}
