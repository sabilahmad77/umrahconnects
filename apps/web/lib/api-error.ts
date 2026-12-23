/**
 * The message to show a user for a failed API call.
 *
 * The API's error envelope carries `error.message` as either a string or, for
 * request-validation failures, an array of individual problems. Rendering the
 * array directly put raw JSON in front of the user — `["property search should
 * not exist","status must be a valid enum value"]` — so it is joined into a
 * sentence here instead.
 */
/**
 * True when a failed write may still have happened: no answer arrived (dropped
 * connection, timeout), or a 5xx, which includes a provider call that timed out after
 * possibly acting. Its only safe retry repeats the same Idempotency-Key.
 */
export function writeOutcomeUnknown(error: unknown): boolean {
  const response = (error as any)?.response;
  if (!response) return true;
  const code = response.data?.error?.code;
  // REFUND_OUTCOME_UNKNOWN (503): the provider gave no definite answer, so the refund is not final.
  if (code === 'IDEMPOTENT_REQUEST_IN_PROGRESS' || code === 'REFUND_OUTCOME_UNKNOWN') return true;
  return response.status >= 500;
}

/**
 * True when the handler itself refused a write carrying the attempt's key, which only
 * happens if that attempt never took effect (one that did would be replayed). A 401, 403
 * or 429 comes from guards that run before the key is looked at, so proves nothing.
 */
export function writeRefusedByHandler(error: unknown): boolean {
  const response = (error as any)?.response;
  return !writeOutcomeUnknown(error) && [400, 404, 409, 422].includes(response?.status);
}

export function apiErrorMessage(error: unknown, fallback = 'That action could not be completed. Try again.'): string {
  const body = (error as any)?.response?.data;
  const raw = body?.error?.message ?? body?.message ?? (error as any)?.message;

  if (Array.isArray(raw)) {
    const parts = raw.map((m) => String(m).trim()).filter(Boolean);
    if (!parts.length) return fallback;
    // Sentence-case the first entry and separate the rest clearly.
    const [first, ...rest] = parts;
    const head = first.charAt(0).toUpperCase() + first.slice(1);
    return rest.length ? `${head}. ${rest.join('. ')}.` : `${head}.`;
  }

  const text = typeof raw === 'string' ? raw.trim() : '';
  return text || fallback;
}
