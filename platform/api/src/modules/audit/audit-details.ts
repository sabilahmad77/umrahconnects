/**
 * The audit log is kept after a record is gone, and platform administrators read it across
 * organizations. For records about travelers it therefore says what changed and when, never the
 * content: no names, contact details, notes, file names or links.
 */
const KEPT: Record<string, readonly string[]> = {
  visa_service_request: [
    'id', 'ticketNumber', 'status', 'priority', 'category', 'assigneeId', 'dueAt', 'firstResponseAt', 'escalatedAt',
    'resolvedAt', 'closedAt', 'reopenedAt', 'reopenCount', 'noteId', 'visibility', 'changed',
  ],
  visa_document: [
    'id', 'applicationId', 'type', 'status', 'version', 'mimeType', 'sizeBytes', 'expiresAt', 'verifiedAt', 'verifiedBy',
    'rejectedAt', 'changed', 'driver', 'replaced', 'decision', 'documents', 'legacyDocumentsCleared',
  ],
  traveler_document: ['id', 'pilgrimId', 'type', 'version', 'mimeType', 'fileSizeBytes', 'expiresAt', 'driver', 'replaced', 'linked'],
};

type Row = Record<string, unknown>;
const isRow = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v);

/** One state or metadata object of an audit row, reduced to what the log may show. */
export function auditDetails(resource: string, value: unknown): unknown {
  const kept = KEPT[resource];
  if (!kept || value === null || value === undefined) return value;
  // The document list an application had before documents were rows of their own.
  if (Array.isArray(value)) return { documents: value.length };
  if (!isRow(value)) return undefined;
  return Object.fromEntries(kept.filter((key) => value[key] !== undefined).map((key) => [key, value[key]]));
}

/** Before and after for the log; a changed field that is not kept is named without its content. */
export function auditStates(resource: string, before: unknown, after: unknown) {
  const states = { beforeState: auditDetails(resource, before), afterState: auditDetails(resource, after) };
  if (!isRow(before) || !isRow(after) || !isRow(states.afterState)) return states;
  const changed = Object.keys(after).filter(
    (key) => key !== 'updatedAt' && !(key in (states.afterState as Row)) && JSON.stringify(before[key]) !== JSON.stringify(after[key]),
  );
  return changed.length ? { ...states, afterState: { ...states.afterState, changed } } : states;
}
