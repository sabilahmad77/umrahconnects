import { ArgumentsHost, HttpException, HttpStatus } from '@nestjs/common';
import { ThrottlerException } from '@nestjs/throttler';
import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import { HttpExceptionFilter } from './http-exception.filter';

/** Runs the filter against a fake HTTP context and returns the status and envelope it sent. */
function render(exception: unknown) {
  const sent: { status?: number; body?: any } = {};
  const response = {
    headersSent: false,
    setHeader() {},
    status(code: number) {
      sent.status = code;
      return this;
    },
    json(body: unknown) {
      sent.body = body;
      return this;
    },
  };
  const request = { method: 'POST', path: '/api/v1/auth/verify-email/request', headers: { 'x-request-id': 'req-12345678' } };
  const host = { switchToHttp: () => ({ getResponse: () => response, getRequest: () => request }) } as unknown as ArgumentsHost;
  new HttpExceptionFilter().catch(exception, host);
  return sent;
}

describe('HttpExceptionFilter — 429 (F5)', () => {
  it('replaces only the rate limiter message with the generic one', () => {
    const { status, body } = render(new ThrottlerException());
    expect(status).toBe(429);
    expect(body.error).toMatchObject({
      code: 'TOO_MANY_REQUESTS',
      message: 'Too many requests. Please slow down and try again shortly.',
      requestId: 'req-12345678',
    });
    expect(JSON.stringify(body)).not.toContain('ThrottlerException');
  });

  it('keeps the code, message and retry details of a deliberate 429 such as VERIFICATION_COOLDOWN', () => {
    const cooldown = new HttpException(
      {
        code: 'VERIFICATION_COOLDOWN',
        message: 'A verification email was sent recently. You can request another in 42 seconds.',
        details: { retryAfterSeconds: 42 },
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
    const { status, body } = render(cooldown);
    expect(status).toBe(429);
    expect(body.error).toMatchObject({
      code: 'VERIFICATION_COOLDOWN',
      message: 'A verification email was sent recently. You can request another in 42 seconds.',
      details: { retryAfterSeconds: 42 },
    });
  });

  it('a plain 429 without a body of its own keeps its message and the standard code', () => {
    const { body } = render(new HttpException('Slow down: 3 uploads per minute', HttpStatus.TOO_MANY_REQUESTS));
    expect(body.error).toMatchObject({ code: 'TOO_MANY_REQUESTS', message: 'Slow down: 3 uploads per minute' });
  });
});

describe('HttpExceptionFilter: two changes that waited for each other', () => {
  it('answers 409 and asks to try again, however the database reported it', () => {
    const known = (code: string, meta?: Record<string, unknown>) =>
      new Prisma.PrismaClientKnownRequestError('stopped', { code, meta, clientVersion: 'test' });
    for (const e of [
      known('P2034'),
      known('P2010', { code: '40P01' }),
      new Prisma.PrismaClientUnknownRequestError('ERROR: deadlock detected', { clientVersion: 'test' }),
    ]) {
      const { status, body } = render(e);
      expect(status).toBe(409);
      expect(body.error.message).toContain('Nothing was saved');
    }
  });
});

describe('HttpExceptionFilter — database unavailable', () => {
  const known = (code: string, message = 'x') => new Prisma.PrismaClientKnownRequestError(message, { code, clientVersion: 'test' });

  it.each([
    ['unreachable', new Prisma.PrismaClientInitializationError("Can't reach database server", 'test')],
    ['connection closed', known('P1017')],
    ['no free connection', known('P2024')],
    ['shutting down', known('P2010', 'Raw query failed. Code: `57P01`. Message: `terminating connection`')],
  ])('%s is 503, to be tried again', (_name, error) => {
    const { status, body } = render(error);
    expect(status).toBe(503);
    expect(body.error.code).toBe('SERVICE_UNAVAILABLE');
  });

  it('a fault of ours stays 500', () => {
    expect(render(known('P2010', 'Raw query failed. Code: `42P01`')).status).toBe(500);
  });
});

describe('HttpExceptionFilter: a picture that is not on disk', () => {
  it('answers 404 without the path, while other file errors stay 500', () => {
    const missing = Object.assign(new Error("ENOENT: no such file or directory, stat '/srv/uploads/a.png'"), { status: 404, code: 'ENOENT' });
    const { status, body } = render(missing);
    expect([status, body.error.code]).toEqual([404, 'NOT_FOUND']);
    expect(JSON.stringify(body)).not.toContain('/srv');
    expect(render(Object.assign(new Error('ENOENT'), { code: 'ENOENT' })).status).toBe(500);
  });
});
