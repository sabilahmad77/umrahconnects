// Runs before every e2e file: each one starts from the database as the migrations leave it, so its result
// cannot depend on which files ran before it (vitest orders files by their last duration and result,
// which change between runs).
import { inject } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { dataTables, resolveTestDatabaseUrl } from './db-url';

const owner = new PrismaClient({ datasources: { db: { url: resolveTestDatabaseUrl() } } });
try {
  // eslint-disable-next-line no-restricted-syntax -- a table name cannot be a parameter; these come from the test database's own catalog
  await owner.$executeRawUnsafe(`TRUNCATE ${(await dataTables(owner)).join(', ')} RESTART IDENTITY CASCADE`);
  for (const { table, rows } of inject('e2eMigrationRows')) {
    // eslint-disable-next-line no-restricted-syntax -- a table name cannot be a parameter; these come from the test database's own catalog
    await owner.$executeRawUnsafe(`INSERT INTO ${table} SELECT * FROM json_populate_recordset(NULL::${table}, $1::json)`, rows);
  }
} finally {
  await owner.$disconnect();
}
