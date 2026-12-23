import { ArgumentMetadata, BadRequestException, Injectable, PipeTransform } from '@nestjs/common';

/** A NUL character, or half of a surrogate pair: neither can be stored as PostgreSQL text. */
// eslint-disable-next-line no-control-regex -- the control character is what this looks for
const UNSTORABLE = /\u0000|\p{Surrogate}/u;

/** The path of the first string (value or key) that cannot be stored, or null. */
export function findUnstorableText(value: unknown, path = ''): string | null {
  if (typeof value === 'string') return UNSTORABLE.test(value) ? path || 'value' : null;
  if (value === null || typeof value !== 'object' || Buffer.isBuffer(value)) return null;
  for (const [key, child] of Object.entries(value)) {
    if (UNSTORABLE.test(key)) return path || 'field name';
    const found = findUnstorableText(child, path ? `${path}.${key}` : key);
    if (found) return found;
  }
  return null;
}

/**
 * Runs before validation on every body, query and path value, so text the database would
 * refuse is answered with a 400 that names the field instead of failing at the query.
 */
@Injectable()
export class StorableTextPipe implements PipeTransform {
  transform(value: unknown, metadata: ArgumentMetadata) {
    if (metadata.type === 'custom') return value;
    const field = findUnstorableText(value, metadata.data);
    if (field) throw new BadRequestException(`${field} contains characters that cannot be stored`);
    return value;
  }
}
