export const REPEAT_NOTICE = 'Your earlier try had already been saved, so it was not added a second time.';

/**
 * Said after something was sent again that the server already had. Without it, somebody who
 * really wants a second, identical record would not see why only one is there.
 */
export function announceRepeat() {
  // Loaded when needed: the API client is also used where there is no page to draw on.
  void import('sonner').then(({ toast }) => toast.info(REPEAT_NOTICE, { id: 'repeat-notice', duration: 15_000 }));
}
