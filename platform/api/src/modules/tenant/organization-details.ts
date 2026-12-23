import { BadRequestException } from '@nestjs/common';
import type { Prisma, Tenant } from '@prisma/client';

/** What the platform verifies about an organization: a change to any of these is reviewed. */
export const REVIEWED_DETAILS = [
  'name', 'nameAr', 'country', 'licenseNumber', 'licenseCountry', 'licenseExpiry', 'regulatorySystem',
] as const;

export type ReviewedDetail = (typeof REVIEWED_DETAILS)[number];
export type DetailChanges = Partial<Record<ReviewedDetail, { from: string | null; to: string | null }>>;

const REQUIRED: ReviewedDetail[] = ['name', 'country'];
const UPPERCASE: ReviewedDetail[] = ['country', 'licenseCountry'];

/** The reviewed details of a request, without its other fields. */
export function pickDetails(dto: Partial<Record<ReviewedDetail, unknown>>): Partial<Record<ReviewedDetail, unknown>> {
  return Object.fromEntries(REVIEWED_DETAILS.filter((field) => dto[field] !== undefined).map((field) => [field, dto[field]]));
}

/** One form for stored and typed values, so "same" is not reported as a change. */
function canonical(field: ReviewedDetail, value: unknown): string | null {
  if (value == null) return null;
  if (field === 'licenseExpiry') {
    const date = new Date(value as string | Date);
    const day = Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
    // 31 February would otherwise be stored as a day in March.
    const typed = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : day;
    if (!day || day !== typed) throw new BadRequestException('licenseExpiry must be a real date');
    return day;
  }
  const text = String(value).trim();
  if (!text) return null;
  return UPPERCASE.includes(field) ? text.toUpperCase() : text;
}

/** The asked-for details that differ from the stored ones. */
export function changedDetails(tenant: Pick<Tenant, ReviewedDetail>, asked: Partial<Record<ReviewedDetail, unknown>>): DetailChanges {
  const changes: DetailChanges = {};
  for (const field of REVIEWED_DETAILS) {
    if (asked[field] === undefined) continue;
    const from = canonical(field, tenant[field]);
    const to = canonical(field, asked[field]);
    if (from === to) continue;
    if (to === null && REQUIRED.includes(field)) throw new BadRequestException(`${field} is required`);
    if (field === 'name' && to!.length < 2) throw new BadRequestException('name must have at least 2 characters');
    changes[field] = { from, to };
  }
  return changes;
}

/** The changes as columns of the organization. */
export function detailsToStore(changes: DetailChanges): Prisma.TenantUncheckedUpdateManyInput {
  return Object.fromEntries(
    REVIEWED_DETAILS.filter((field) => changes[field]).map((field) => {
      const to = changes[field]!.to;
      return [field, field === 'licenseExpiry' && to ? new Date(to) : to];
    }),
  );
}
