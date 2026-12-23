'use client';

import { useEffect, useState } from 'react';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { forgetTyped, hasTypedText, noteChange, rememberField } from '@/lib/unsaved';

/** The parts used here of the browser's Navigation API, which TypeScript does not know yet everywhere. */
interface NavigateEvent extends Event {
  navigationType: string;
  destination: { key: string; sameDocument: boolean };
}
type Navigation = EventTarget & { traverseTo: (key: string) => unknown };

/**
 * Asks before a page reload, a closed tab or the browser's back button throws away what was
 * typed. The browser words the first two itself. A browser without the Navigation API goes
 * back without asking; reloading and closing are covered in all of them.
 */
export function KeepTypedText() {
  const [leaveTo, setLeaveTo] = useState<string | null>(null);

  useEffect(() => {
    const focus = (event: Event) => rememberField(event.target);
    const change = (event: Event) => noteChange(event.target);
    const unload = (event: BeforeUnloadEvent) => {
      if (hasTypedText()) event.preventDefault();
    };
    const navigation = (window as unknown as { navigation?: Navigation }).navigation;
    const navigate = (event: Event) => {
      const { navigationType, destination, cancelable } = event as NavigateEvent;
      // Leaving the site altogether is asked about by `unload`.
      if (navigationType !== 'traverse' || !destination.sameDocument || !cancelable || !hasTypedText()) return;
      event.preventDefault();
      setLeaveTo(destination.key);
    };
    document.addEventListener('focusin', focus);
    document.addEventListener('input', change, true);
    document.addEventListener('change', change, true);
    window.addEventListener('beforeunload', unload);
    navigation?.addEventListener('navigate', navigate);
    return () => {
      document.removeEventListener('focusin', focus);
      document.removeEventListener('input', change, true);
      document.removeEventListener('change', change, true);
      window.removeEventListener('beforeunload', unload);
      navigation?.removeEventListener('navigate', navigate);
    };
  }, []);

  if (!leaveTo) return null;
  return (
    <ConfirmDialog
      spec={{
        title: 'Leave without saving?',
        body: 'What you typed on this page is not saved yet. If you leave now, it is lost.',
        cta: 'Leave',
        tone: 'danger',
        onConfirm: () => {
          forgetTyped();
          (window as unknown as { navigation: Navigation }).navigation.traverseTo(leaveTo);
        },
      }}
      onClose={() => setLeaveTo(null)}
    />
  );
}
