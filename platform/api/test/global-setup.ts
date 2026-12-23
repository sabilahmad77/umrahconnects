import { execSync } from 'child_process';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { PrismaClient } from '@prisma/client';
import type { GlobalSetupContext } from 'vitest/node';
import { dataTables, resolveTestDatabaseUrl } from './db-url';

declare module 'vitest' {
  export interface ProvidedContext {
    /** Local storage root of this e2e run (test/env.ts sets STORAGE_LOCAL_DIR to it). */
    e2eStorageDir: string;
    /** Rows the migrations themselves insert, by table; test/reset-db.ts puts them back before each file. */
    e2eMigrationRows: { table: string; rows: string }[];
  }
}

/**
 * Recreates the disposable test database from the committed migrations (as the owner role) and gives
 * the run its own local-storage directory, removed afterwards: files the suite uploads never land in
 * the worktree's real uploads/ (F8).
 */
export default async function setup({ provide }: GlobalSetupContext) {
  const url = resolveTestDatabaseUrl();
  const cwd = join(__dirname, '..');
  const env = { ...process.env, DATABASE_URL: url, PRISMA_HIDE_UPDATE_MESSAGE: '1' };
  execSync('npx prisma migrate reset --force --skip-seed --skip-generate', { cwd, env, stdio: 'pipe' });
  execSync('npx prisma migrate status', { cwd, env, stdio: 'pipe' });

  const owner = new PrismaClient({ datasources: { db: { url } } });
  try {
    const seeded: { table: string; rows: string }[] = [];
    for (const table of await dataTables(owner)) {
      // eslint-disable-next-line no-restricted-syntax -- a table name cannot be a parameter; these come from the test database's own catalog
      const [{ rows }] = await owner.$queryRawUnsafe<{ rows: string | null }[]>(`SELECT json_agg(t)::text AS rows FROM ${table} t`);
      if (rows) seeded.push({ table, rows });
    }
    provide('e2eMigrationRows', seeded);
  } finally {
    await owner.$disconnect();
  }

  const storage = mkdtempSync(join(tmpdir(), 'uc-e2e-storage-'));
  provide('e2eStorageDir', storage);
  return () => rmSync(storage, { recursive: true, force: true });
}
