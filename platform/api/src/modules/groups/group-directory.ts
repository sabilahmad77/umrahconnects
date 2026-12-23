import { Prisma, PrismaClient } from '@prisma/client';

/** Groups of suspended or departed organizations stay out of the public directories. */
export async function openOrganizationGroupsWhere(prisma: Pick<PrismaClient, 'tenant'>): Promise<Prisma.TripGroupWhereInput> {
  const closed = await prisma.tenant.findMany({
    where: { OR: [{ status: { in: ['SUSPENDED', 'CHURNED'] } }, { deletedAt: { not: null } }] },
    select: { id: true },
  });
  return closed.length ? { tenantId: { notIn: closed.map((t) => t.id) } } : {};
}
