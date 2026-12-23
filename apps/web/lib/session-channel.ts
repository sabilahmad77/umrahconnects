/**
 * What one tab tells the other tabs of this browser about the session.
 *
 * The access token lives per tab, so a sign-out, a new sign-in or a rotated token
 * in one tab has to be announced: nothing shared changes underneath the others.
 * BroadcastChannel is same-origin and never reaches the tab that posted.
 */
export type SessionMessage =
  /** `expired`: it ended by itself, nobody chose to sign out. */
  | { type: 'signed-out'; expired?: boolean }
  | { type: 'signed-in'; sub: string }
  | { type: 'token'; token: string };

const NAME = 'uc:session';

let channel: BroadcastChannel | null | undefined;
function open(): BroadcastChannel | null {
  if (channel !== undefined) return channel;
  try {
    channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(NAME);
  } catch {
    channel = null;
  }
  return channel;
}

export function publishSession(message: SessionMessage) {
  try {
    open()?.postMessage(message);
  } catch {
    /* other tabs catch up on their next 401 */
  }
}

/** Listens for what other tabs announce. Returns the unsubscribe function. */
export function onSessionMessage(listener: (message: SessionMessage) => void): () => void {
  const bc = open();
  if (!bc) return () => {};
  const handle = (event: MessageEvent<SessionMessage>) => listener(event.data);
  bc.addEventListener('message', handle);
  return () => bc.removeEventListener('message', handle);
}
