import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { ConfigService } from '@nestjs/config';
import { Logger } from '@nestjs/common';
import { AppModule } from './app.module';
import { AppLogger } from './common/logging/app-logger';
import { redactText } from './common/logging/redact';
import { configureApp } from './bootstrap/configure-app';
import { assertProductionConfig } from './bootstrap/env.validation';
import { switchoverEndsAt } from './modules/auth/terms-switchover';

async function bootstrap() {
  assertProductionConfig(process.env);
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    // Payment webhooks are signature-verified against the exact bytes sent.
    rawBody: true,
    bodyParser: false,
    logger: new AppLogger(process.env.NODE_ENV === 'production' ? ['error', 'warn', 'log'] : ['error', 'warn', 'log', 'debug']),
  });
  configureApp(app);
  app.enableShutdownHooks();

  const config = app.get(ConfigService);
  const port = Number(config.get<string>('PORT', '4000'));
  const host = config.get<string>('HOST', '0.0.0.0');
  await app.listen(port, host);
  const logger = new Logger('Bootstrap');
  logger.log(`Umrah Connect API listening on ${host}:${port} (prefix /api/v1, env ${config.get('NODE_ENV')})`);
  const switchover = switchoverEndsAt(config.get<string>('TERMS_SWITCHOVER_UNTIL'));
  if (switchover)
    logger.warn(`Sign-up works without the terms until ${switchover.toISOString()} (TERMS_SWITCHOVER_UNTIL); those people are asked at first use of the new website or app`);
}

bootstrap().catch((err) => {
  console.error(redactText(err instanceof Error ? (err.stack ?? err.message) : String(err)));
  process.exit(1);
});
