import { applyDecorators, ConflictException } from '@nestjs/common';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, IsOptional, Min } from 'class-validator';

/**
 * Two people editing one record. Every record carries `rowVersion`, which goes up with each
 * edit. A form sends back the version it was opened with; when somebody else saved in between,
 * the save is refused (409) instead of silently replacing their work. Leaving it out keeps the
 * old behavior, for older clients and for one-field changes such as a status button.
 */
export const EditVersion = () =>
  applyDecorators(
    ApiPropertyOptional({ description: 'rowVersion of the record as it was opened; the save is refused (409) if it changed since' }),
    IsOptional(),
    IsInt(),
    Min(1),
  );

/** Part of the data of every edit. */
export const NEXT_VERSION = { rowVersion: { increment: 1 } } as const;

/** Tells an app this refusal apart from the other 409s, so it can offer to load the newer record. */
export const CHANGED_MEANWHILE = 'CHANGED_MEANWHILE';

export const changedMeanwhile = (what: string) =>
  new ConflictException({
    code: CHANGED_MEANWHILE,
    message: `Someone else changed this ${what} while you were editing it. Reload it to see their changes, then save yours again.`,
  });

/** `where` part of an edit: matches only the version the form was opened with, when it says. */
export const atVersion = (version?: number) => (version == null ? {} : { rowVersion: version });

/** For records read after locking them. */
export function assertVersion(current: { rowVersion: number }, version: number | undefined, what: string) {
  if (version != null && current.rowVersion !== version) throw changedMeanwhile(what);
}
