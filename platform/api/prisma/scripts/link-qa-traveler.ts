/**
 * LOCAL QA ONLY. Links the test traveler (traveler.a) to their record at the test operator, as if
 * they had accepted the emailed invitation, for tests that cannot read email.
 *
 *   cd platform/api && npx ts-node prisma/scripts/link-qa-traveler.ts
 *
 * Run it after seed-qa-identities.ts, which leaves the record without a link so that the
 * invitation itself can be tested. It refuses the same databases (qa/local-guard.ts) and changes
 * nothing when the link is already there. To undo it, end the link on the traveler's record.
 */
import { existsSync } from 'fs';
import { join } from 'path';
import { PrismaClient } from '@prisma/client';
import { assertLocalQaDatabase } from './qa/local-guard';
import { QA_EMAIL_DOMAIN } from './qa/fixtures';

const EMAIL = `traveler.a@${QA_EMAIL_DOMAIN}`;
const PASSPORT = 'QA-P-A0001';

async function main() {
  // The same files, in the same order, as the API; what is already set wins.
  for (const file of ['.env.local', '.env']) {
    const path = join(__dirname, '..', '..', file);
    if (existsSync(path)) process.loadEnvFile(path);
  }
  assertLocalQaDatabase(process.env);
  const prisma = new PrismaClient();
  try {
    const user = await prisma.user.findFirst({ where: { email: EMAIL }, select: { id: true } });
    const record = await prisma.pilgrim.findFirst({ where: { passportNumber: PASSPORT, email: EMAIL }, select: { id: true, tenantId: true, createdBy: true } });
    if (!user || !record?.createdBy) throw new Error('The test accounts are missing. Run seed-qa-identities.ts first.');
    const ref = { tenantId: record.tenantId, pilgrimId: record.id };
    if (await prisma.pilgrimAccountLink.count({ where: { ...ref, userId: user.id, status: 'ACTIVE' } })) {
      console.log('The test traveler is already linked.');
      return;
    }
    const now = new Date();
    await prisma.$transaction([
      // Only one invitation or link may be open for a record.
      prisma.pilgrimAccountLink.updateMany({ where: { ...ref, status: 'INVITED' }, data: { status: 'EXPIRED', tokenHash: null } }),
      prisma.pilgrimAccountLink.create({
        data: { ...ref, userId: user.id, status: 'ACTIVE', invitedEmail: EMAIL, invitedBy: record.createdBy, invitedAt: now, acceptedAt: now, expiresAt: now },
      }),
    ]);
    console.log('The test traveler is linked to their record at the test operator.');
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
