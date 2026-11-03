/**
 * Runs `task` at most once at a time: callers that arrive while it is in flight
 * share the same promise. Used so concurrent 401s trigger a single token refresh
 * (refresh tokens rotate, so a second parallel refresh would revoke the session).
 */
export function singleFlight<T>(task: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | null = null;
  return () => {
    if (!pending) {
      pending = task().finally(() => {
        pending = null;
      });
    }
    return pending;
  };
}
