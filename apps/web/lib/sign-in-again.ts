/**
 * What happens when the session ends while somebody is typing: the page stays, a sign-in
 * covers it (components/layout/sign-in-again.tsx), and whatever was being sent continues with
 * the new token. Without typed text the ordinary sign-in page is the better place.
 */
import { hasTypedText } from './unsaved';

let show: ((open: boolean) => void) | null = null;
let waiting: { promise: Promise<string>; done: (token: string) => void } | null = null;

/** The workspace registers what draws the sign-in. Returns the unregister function. */
export function onSignInAgain(draw: (open: boolean) => void): () => void {
  show = draw;
  return () => {
    if (show === draw) show = null;
  };
}

/** Asks for a new sign-in and answers with the new token, or `null` when the page has nothing to keep. */
export function signInAgain(): Promise<string> | null {
  if (waiting) return waiting.promise;
  if (!show || !hasTypedText()) return null;
  let done: (token: string) => void = () => undefined;
  const promise = new Promise<string>((resolve) => { done = resolve; });
  waiting = { promise, done };
  show(true);
  return promise;
}

/** The same person signed in, here or in another tab: everything that waited goes on. */
export function signedInAgain(token: string) {
  if (!waiting) return;
  const { done } = waiting;
  waiting = null;
  show?.(false);
  done(token);
}
