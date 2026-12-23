import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { ConfigService } from '@nestjs/config';
import { Logger } from '@nestjs/common';
import { AppModule } from './app.module';
import { AppLogger } from './common/logging/app-logger';
import { redactText } from './common/logging/redact';
import { configureApp } from './bootstrap/configure-app';
import { HealthController } from './modules/health/health.controller';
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
  stopWithoutDroppingRequests(app);

  const config = app.get(ConfigService);
  const port = Number(config.get<string>('PORT', '4000'));
  const host = config.get<string>('HOST', '0.0.0.0');
  await app.listen(port, host);
  // The proxy in front must be the one that closes an idle connection: if both may, a request sent at that
  // moment is cut off. Caddy keeps idle connections for 2 minutes; Node's own default is a few seconds.
  const server = app.getHttpServer();
  server.keepAliveTimeout = 130_000;
  server.headersTimeout = 135_000;
  const logger = new Logger('Bootstrap');
  logger.log(`Umrah Connect API listening on ${host}:${port} (prefix /api/v1, env ${config.get('NODE_ENV')})`);
  const switchover = switchoverEndsAt(config.get<string>('TERMS_SWITCHOVER_UNTIL'));
  if (switchover)
    logger.warn(`Sign-up works without the terms until ${switchover.toISOString()} (TERMS_SWITCHOVER_UNTIL); those people are asked at first use of the new website or app`);
}

/** Longer than the proxy's health interval (infrastructure/kvm/Caddyfile, 2 s). */
const DRAIN_MS = 3_000;

/**
 * On SIGTERM (a deploy): report "not ready" first, so the proxy stops sending requests and holds new ones for
 * the next container; only then close the server, which waits for the requests that are still running.
 */
function stopWithoutDroppingRequests(app: NestExpressApplication) {
  let stopping = false;
  const stop = async (signal: NodeJS.Signals) => {
    if (stopping) return;
    stopping = true;
    app.get(HealthController).stopping = true;
    if (process.env.NODE_ENV === 'production') await new Promise((resolve) => setTimeout(resolve, DRAIN_MS));
    await app.close();
    process.kill(process.pid, signal);
  };
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.once(signal, () => void stop(signal).catch((err) => { console.error(redactText(String(err))); process.exit(1); }));
  }
}

bootstrap().catch((err) => {
  console.error(redactText(err instanceof Error ? (err.stack ?? err.message) : String(err)));
  process.exit(1);
});
