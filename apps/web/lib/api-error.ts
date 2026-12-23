export const SERVER_UNREACHABLE = 'The server could not be reached. Check your internet connection and try again.';
/** No answer to a write that carries a remembered key (lib/idempotency-key.ts), so a repeat cannot save it twice. */
export const MAYBE_SAVED = 'No answer from the server, so this may or may not be saved. Check your connection and send it again as it is: it will not be saved twice.';
export const REPEAT_IS_SAFE = 'Try again shortly: it will not be saved twice.';
export const SERVER_TOO_SLOW = 'The server took too long to answer. Check whether your change was saved before you try again.';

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
  const failure = error as any;
  const body = failure?.response?.data;
  if (failure?.isAxiosError && !failure.response) {
    if (failure.repeatIsSafe) return MAYBE_SAVED;
    // axios says "Network Error" or "timeout of 15000ms exceeded" here.
    if (failure.code === 'ECONNABORTED' || failure.code === 'ETIMEDOUT') return SERVER_TOO_SLOW;
    if (failure.code === 'ERR_NETWORK') return SERVER_UNREACHABLE;
    return fallback;
  }
  const answered = body?.error?.message ?? body?.message;
  // Without a readable answer axios's own text is "Request failed with status code 502",
  // and the API's text for an unexpected failure is "Internal server error": neither helps anyone.
  if (failure?.response && (!answered || body?.error?.code === 'INTERNAL_ERROR')) {
    // A proxy can answer 502 for a save that did go through: say what to do rather than that it failed.
    return failure.repeatIsSafe && failure.response.status >= 500 ? `The server did not confirm this. ${REPEAT_IS_SAFE}` : fallback;
  }
  const raw = answered ?? failure?.message;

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
