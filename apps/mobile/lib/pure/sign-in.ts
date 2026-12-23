/**
 * What the sign-in screen says when the server refuses.
 *
 * The server only gives an account's state (locked, suspended, organization not active) after the
 * password matched, so its message is shown as it is. A wrong email or password stays one message
 * that does not say which of the two was wrong.
 */
export function signInErrorMessage(info: { kind: string; message: string }): string {
  if (info.kind !== 'unauthorized') return info.message;
  const wrongCredentials = info.message === 'Invalid credentials' || info.message === 'Please sign in again.';
  return wrongCredentials ? 'Email or password is incorrect.' : info.message;
}
