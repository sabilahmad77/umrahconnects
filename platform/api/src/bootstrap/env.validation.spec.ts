import { describe, expect, it } from 'vitest';
import { assertProductionConfig, productionConfigProblems } from './env.validation';

/** A production configuration that passes every rule (values are test fixtures, not secrets). */
const safe = (): Record<string, string | undefined> => ({
  NODE_ENV: 'production',
  DATABASE_URL: 'postgresql://umrah:fixture-password@uc-postgres:5432/umrah_connects?schema=public',
  JWT_SECRET: 'f'.repeat(64),
  WEB_URL: 'https://umrahconnect.io',
  CORS_ORIGINS: 'https://umrahconnect.io,https://www.umrahconnect.io',
  AUTH_REFRESH_TOKEN_IN_BODY: 'false',
  PROXY_SHARED_SECRET: 'p'.repeat(64),
  PUBLIC_API_BASE_URL: 'https://umrahconnect.io/proxy-api',
  PAYMENT_PROVIDER: 'none',
  STORAGE_DRIVER: 'r2',
  S3_ENDPOINT: 'https://account.r2.cloudflarestorage.com',
  S3_BUCKET: 'documents',
  S3_PUBLIC_BUCKET: 'media',
  S3_PUBLIC_BASE_URL: 'https://media.umrahconnect.io',
  S3_ACCESS_KEY_ID: 'fixture-key-id',
  S3_SECRET_ACCESS_KEY: 'fixture-secret',
  MAIL_DRIVER: 'smtp',
  SMTP_HOST: 'smtp.example.test',
  SMTP_USER: 'fixture-user',
  SMTP_PASS: 'fixture-password',
  MAIL_FROM: 'Umrah Connect <no-reply@example.test>',
});

describe('production configuration check', () => {
  it('accepts a complete KVM configuration', () => {
    expect(productionConfigProblems(safe())).toEqual([]);
    expect(() => assertProductionConfig(safe())).not.toThrow();
  });

  it('treats a redirect URI on its own as Google Sign-In not set up yet', () => {
    const redirect = 'https://umrahconnect.io/proxy-api/auth/google/callback';
    const partial =
      'Google Sign-In needs GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and GOOGLE_REDIRECT_URI together';
    // .env.production.example ships the redirect URI filled in and the credentials empty.
    expect(productionConfigProblems({ ...safe(), GOOGLE_REDIRECT_URI: redirect })).toEqual([]);
    for (const half of [
      { GOOGLE_CLIENT_ID: 'id', GOOGLE_REDIRECT_URI: redirect },
      { GOOGLE_CLIENT_SECRET: 'secret', GOOGLE_REDIRECT_URI: redirect },
      { GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret' },
    ])
      expect(productionConfigProblems({ ...safe(), ...half })).toEqual([partial]);
  });

  it('takes a terms switch-over only as a time with a zone, at most 72 hours ahead', () => {
    const problems = (value: string) => productionConfigProblems({ ...safe(), TERMS_SWITCHOVER_UNTIL: value });
    const inHours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
    for (const fine of ['', ' ', inHours(4), inHours(71), inHours(-500), '2026-01-01T18:00:00+03:00']) expect(problems(fine), fine).toEqual([]);
    expect(problems(inHours(73))).toEqual(['TERMS_SWITCHOVER_UNTIL must be at most 72 hours ahead']);
    for (const unclear of ['true', 'tomorrow', '2027-01-15', '2027-01-15T18:00:00', '2027-13-45T18:00:00Z'])
      expect(problems(unclear), unclear).toEqual([
        'TERMS_SWITCHOVER_UNTIL must be a date and time with a zone, such as 2027-01-15T18:00:00+03:00',
      ]);
  });

  it('requires the region the s3 storage driver needs', () => {
    expect(productionConfigProblems({ ...safe(), STORAGE_DRIVER: 's3' })).toEqual([
      'S3_REGION is required',
    ]);
    expect(
      productionConfigProblems({ ...safe(), STORAGE_DRIVER: 's3', S3_REGION: 'eu-west-1' }),
    ).toEqual([]);
  });

  it('does not apply outside production', () => {
    expect(
      productionConfigProblems({
        NODE_ENV: 'development',
        WEB_URL: 'https://umrah-connect-api.onrender.com',
      }),
    ).toEqual([]);
  });

  it('keeps the existing rules (required secrets, https, no wildcard CORS, no sandbox payments)', () => {
    const problems = productionConfigProblems({
      ...safe(),
      JWT_SECRET: undefined,
      WEB_URL: 'http://localhost:3000',
      CORS_ORIGINS: '*',
      PAYMENT_PROVIDER: 'sandbox',
    });
    expect(problems).toEqual(
      expect.arrayContaining([
        'JWT_SECRET is required',
        'WEB_URL must be an https:// URL',
        'CORS_ORIGINS must not contain "*"',
        'PAYMENT_PROVIDER=sandbox is not allowed in production',
      ]),
    );
  });

  it('refuses unknown provider modes instead of silently falling back or disabling a service', () => {
    const problems = productionConfigProblems({
      ...safe(),
      PAYMENT_PROVIDER: 'striep',
      STORAGE_DRIVER: 'cloud',
      MAIL_DRIVER: 'sendmail',
    });
    expect(problems).toEqual(
      expect.arrayContaining([
        'PAYMENT_PROVIDER must be "none" or "stripe" in production',
        'STORAGE_DRIVER must be "local", "r2" or "s3"',
        'MAIL_DRIVER=smtp is required in production',
      ]),
    );
  });

  it('requires SMTP because password reset, email verification and traveler invitations depend on delivery', () => {
    expect(productionConfigProblems({ ...safe(), MAIL_DRIVER: 'none' })).toContain(
      'MAIL_DRIVER=smtp is required in production',
    );
    expect(productionConfigProblems({ ...safe(), MAIL_DRIVER: 'log' })).toContain(
      'MAIL_DRIVER=smtp is required in production',
    );
  });

  it('requires the complete browser payment and public/private object-storage contracts', () => {
    const problems = productionConfigProblems({
      ...safe(),
      PAYMENT_PROVIDER: 'stripe',
      STRIPE_SECRET_KEY: 'sk_test_fixture',
      STRIPE_WEBHOOK_SECRET: 'whsec_fixture',
      STRIPE_PUBLISHABLE_KEY: undefined,
      S3_PUBLIC_BUCKET: undefined,
      S3_PUBLIC_BASE_URL: 'http://media.example.test',
    });
    expect(problems).toEqual(
      expect.arrayContaining([
        'STRIPE_PUBLISHABLE_KEY is required',
        'S3_PUBLIC_BUCKET is required',
        'S3_PUBLIC_BASE_URL must be an https:// URL',
      ]),
    );
  });

  it('requires cookie-only refresh tokens in production', () => {
    expect(productionConfigProblems({ ...safe(), AUTH_REFRESH_TOKEN_IN_BODY: 'true' })).toContain(
      'AUTH_REFRESH_TOKEN_IN_BODY=false is required in production',
    );
    expect(
      productionConfigProblems({ ...safe(), AUTH_REFRESH_TOKEN_IN_BODY: undefined }),
    ).toContain('AUTH_REFRESH_TOKEN_IN_BODY=false is required in production');
    expect(productionConfigProblems(safe())).not.toContain(
      'AUTH_REFRESH_TOKEN_IN_BODY=false is required in production',
    );
  });

  it('requires a proxy shared secret of at least 32 characters in production (R1)', () => {
    expect(productionConfigProblems({ ...safe(), PROXY_SHARED_SECRET: undefined })).toContain(
      'PROXY_SHARED_SECRET is required',
    );
    expect(productionConfigProblems({ ...safe(), PROXY_SHARED_SECRET: '   ' })).toContain(
      'PROXY_SHARED_SECRET is required',
    );
    expect(productionConfigProblems({ ...safe(), PROXY_SHARED_SECRET: 'short-secret' })).toContain(
      'PROXY_SHARED_SECRET must be at least 32 characters',
    );
    expect(productionConfigProblems({ ...safe(), PROXY_SHARED_SECRET: 'a'.repeat(32) })).toEqual([]);
    expect(productionConfigProblems({ NODE_ENV: 'development' })).toEqual([]);
  });

  it('refuses disabling all rate limits in production', () => {
    expect(productionConfigProblems({ ...safe(), THROTTLE_DISABLED: 'true' })).toContain(
      'THROTTLE_DISABLED=true is not allowed in production',
    );
    expect(productionConfigProblems({ ...safe(), THROTTLE_DISABLED: 'false' })).not.toContain(
      'THROTTLE_DISABLED=true is not allowed in production',
    );
  });

  describe('Render is retired', () => {
    it.each([
      ['WEB_URL', 'https://umrah-connect-api.onrender.com'],
      ['APP_URL', 'https://umrah-connect.onrender.com'],
      ['PUBLIC_API_BASE_URL', 'https://umrah-connect-api.onrender.com/api/v1'],
      ['CORS_ORIGINS', 'https://umrahconnect.io,https://umrah-connect.onrender.com'],
      ['CORS_ORIGIN_REGEX', '^https://[a-z0-9-]+\\.onrender\\.com$'],
      ['GOOGLE_REDIRECT_URI', 'https://umrah-connect-api.ONRENDER.com/api/v1/auth/google/callback'],
      ['S3_PUBLIC_BASE_URL', 'https://media.onrender.com'],
    ])('refuses %s on a Render host', (key, value) => {
      const env = { ...safe(), [key]: value };
      if (key === 'GOOGLE_REDIRECT_URI')
        Object.assign(env, { GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret' });
      expect(productionConfigProblems(env)).toContain(
        `${key} points at a Render host (onrender.com); Render is retired`,
      );
    });

    it.each([
      'postgresql://u:p@dpg-d94o1dtckfvc73abpon0-a.oregon-postgres.render.com/umrah',
      'postgresql://u:p@dpg-d94o1dtckfvc73abpon0-a.oregon-postgres.render.com:5432/umrah?sslmode=require',
      'postgres://user:pa/ss@RENDER.COM/db',
    ])('refuses a Render-hosted DATABASE_URL (%#)', (url) => {
      expect(productionConfigProblems({ ...safe(), DATABASE_URL: url })).toContain(
        'DATABASE_URL points at a Render-hosted database (render.com); restore the data into the KVM database instead',
      );
    });

    it.each([
      'postgresql://umrah:secret@uc-postgres:5432/umrah_connects?schema=public',
      'postgresql://umrah:secret@db.example.org/umrah?options=render.com',
      'postgresql://umrah:x@notrender.com/db',
    ])('accepts a non-Render DATABASE_URL (%#)', (url) => {
      expect(productionConfigProblems({ ...safe(), DATABASE_URL: url })).toEqual([]);
    });
  });

  describe('GOOGLE_OIDC_STUB_URL (test-only stub)', () => {
    it('is refused in production', () => {
      expect(
        productionConfigProblems({ ...safe(), GOOGLE_OIDC_STUB_URL: 'http://127.0.0.1:4999' }),
      ).toContain('GOOGLE_OIDC_STUB_URL is a test-only setting and must not be set in production');
    });

    it('is ignored when empty, and allowed outside production', () => {
      expect(productionConfigProblems({ ...safe(), GOOGLE_OIDC_STUB_URL: '  ' })).toEqual([]);
      expect(
        productionConfigProblems({
          NODE_ENV: 'test',
          GOOGLE_OIDC_STUB_URL: 'http://127.0.0.1:4999',
        }),
      ).toEqual([]);
    });
  });

  it('reports variable names only, never values', () => {
    const secret = 'postgresql://u:VerySecretPassword123@dpg-x-a.oregon-postgres.render.com/db';
    const message = (() => {
      try {
        assertProductionConfig({ ...safe(), DATABASE_URL: secret, JWT_SECRET: 'short-but-secret' });
      } catch (err) {
        return (err as Error).message;
      }
      return '';
    })();
    expect(message).toContain('DATABASE_URL points at a Render-hosted database');
    expect(message).toContain('JWT_SECRET must be at least 32 characters');
    expect(message).not.toContain('VerySecretPassword123');
    expect(message).not.toContain('short-but-secret');
  });
});
