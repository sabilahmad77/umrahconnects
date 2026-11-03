/**
 * Everything this tab remembers on behalf of the signed-in account — the React
 * Query cache above all — is dropped whenever a session begins or ends.
 *
 * Query keys carry no user or organization, so without this a session that
 * expired in place (an in-app redirect to /login, not a full page load) left the
 * previous account's lists in the cache, and the next person to sign in on that
 * tab was shown them until they refetched.
 *
 * Holders of such data register a clearer; `clearAuth()` (every session end)
 * and `acceptSession()` (every session start) run them all.
 */
type Clearer = () => void;

const clearers = new Set<Clearer>();

/** Registers something to forget at every session boundary. Returns the unregister function. */
export function onSessionBoundary(clear: Clearer): () => void {
  clearers.add(clear);
  return () => {
    clearers.delete(clear);
  };
}

/** Forgets every registered piece of per-account data. Never throws. */
export function clearSessionData() {
  for (const clear of [...clearers]) {
    try {
      clear();
    } catch {
      /* one failing holder must not keep the others' data alive */
    }
  }
}
