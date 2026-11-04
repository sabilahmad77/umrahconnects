import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import * as WebBrowser from 'expo-web-browser';

export type HandoffPhase = 'idle' | 'away' | 'checking' | 'checked' | 'failed';

/**
 * Opens a page of the website in the system browser and re-reads from the server on return.
 * iOS: the promise resolves when the browser is dismissed. Android: it resolves as soon as
 * the browser opens, so the return is seen when the app becomes active again.
 *
 * Nothing here knows whether anything was paid. `checked` only means the server was asked;
 * the screen shows whatever it answered.
 */
export function useWebHandoff(refetch: () => Promise<unknown>) {
  const [phase, setPhase] = useState<HandoffPhase>('idle');
  const [error, setError] = useState<string | null>(null);
  const away = useRef(false);
  const latest = useRef(refetch);
  latest.current = refetch;

  const settle = useCallback(async () => {
    if (!away.current) return;
    away.current = false;
    setPhase('checking');
    try {
      await latest.current();
      setPhase('checked');
    } catch {
      setPhase('failed');
    }
  }, []);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') void settle();
    });
    return () => sub.remove();
  }, [settle]);

  const open = useCallback(async (url: string) => {
    setError(null);
    away.current = true;
    setPhase('away');
    try {
      const result = await WebBrowser.openBrowserAsync(url);
      if (result.type !== 'opened') await settle();
    } catch {
      away.current = false;
      setPhase('idle');
      setError('The browser could not be opened. Open the Umrah Connect website yourself to continue.');
    }
  }, [settle]);

  return { open, phase, error };
}
