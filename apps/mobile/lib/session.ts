import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { parseProfile, type Profile } from './pure/access';
import type { SavedAttempts } from './pure/attempts';

/**
 * The only place session data is stored.
 *  - Access and refresh tokens: expo-secure-store (iOS Keychain / Android Keystore),
 *    readable only after the first unlock and never migrated to another device.
 *  - The `/auth/me` profile: AsyncStorage, as a non-secret cache so a relaunch can
 *    render immediately. It is refreshed from the server on every start and cleared on logout.
 * Token values are never logged.
 */
const ACCESS_KEY = 'uc.session.accessToken';
const REFRESH_KEY = 'uc.session.refreshToken';
const PROFILE_KEY = 'uc.session.profile';
/** Written on the first start of an install. AsyncStorage goes away with the app; the iOS Keychain does not. */
const INSTALL_KEY = 'uc.install';
/** Keys of saves whose answer never came (lib/pure/attempts.ts): fingerprints only, no details. */
const ATTEMPTS_KEY = 'uc.attempts';

/** Keys written by earlier builds (tokens in plain AsyncStorage, a client-side persona, an API override). */
const LEGACY_ASYNC_KEYS = ['umrah.accessToken', 'umrah.refreshToken', 'umrah.currentUser', 'uc.apiBaseUrl'];

const SECURE_OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
};

export interface Tokens {
  accessToken: string;
  refreshToken: string | null;
}

let memory: Tokens | null = null;
let loaded = false;

/**
 * Removes whatever earlier builds left in AsyncStorage. Old tokens are not carried over:
 * they were stored unprotected, and the old app could hold a persona the server never
 * granted, so the person signs in once more after the upgrade.
 */
export async function purgeLegacyStorage(): Promise<void> {
  try {
    await AsyncStorage.multiRemove(LEGACY_ASYNC_KEYS);
  } catch {
    // Nothing to remove, or storage unavailable; neither blocks start-up.
  }
}

/**
 * iOS keeps Keychain items when an app is deleted, so without this a reinstalled app would open
 * signed in as whoever used it before. Tokens with no trace of this install beside them are deleted.
 * A cached profile counts as a trace: it keeps people signed in when they update from a build
 * that did not write the marker.
 */
export async function dropTokensOfDeletedInstall(): Promise<void> {
  try {
    const entries = await AsyncStorage.multiGet([INSTALL_KEY, PROFILE_KEY]);
    if (entries[0]?.[1]) return;
    if (!entries[1]?.[1]) {
      await Promise.all([
        SecureStore.deleteItemAsync(ACCESS_KEY, SECURE_OPTIONS),
        SecureStore.deleteItemAsync(REFRESH_KEY, SECURE_OPTIONS),
      ]);
    }
    await AsyncStorage.setItem(INSTALL_KEY, '1');
  } catch {
    // Storage unavailable: nothing was marked, so the next start checks again.
  }
}

export async function loadTokens(): Promise<Tokens | null> {
  if (loaded) return memory;
  try {
    const [accessToken, refreshToken] = await Promise.all([
      SecureStore.getItemAsync(ACCESS_KEY, SECURE_OPTIONS),
      SecureStore.getItemAsync(REFRESH_KEY, SECURE_OPTIONS),
    ]);
    memory = accessToken ? { accessToken, refreshToken } : null;
  } catch {
    memory = null;
  }
  loaded = true;
  return memory;
}

export function currentAccessToken(): string | null {
  return memory?.accessToken ?? null;
}

export async function saveTokens(tokens: Tokens): Promise<void> {
  memory = tokens;
  loaded = true;
  await SecureStore.setItemAsync(ACCESS_KEY, tokens.accessToken, SECURE_OPTIONS);
  if (tokens.refreshToken) await SecureStore.setItemAsync(REFRESH_KEY, tokens.refreshToken, SECURE_OPTIONS);
  else await SecureStore.deleteItemAsync(REFRESH_KEY, SECURE_OPTIONS);
}

export async function loadCachedProfile(): Promise<Profile | null> {
  try {
    const raw = await AsyncStorage.getItem(PROFILE_KEY);
    return raw ? parseProfile(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

export async function saveCachedProfile(profile: Profile): Promise<void> {
  try {
    await AsyncStorage.setItem(PROFILE_KEY, JSON.stringify(profile));
  } catch {
    // A cache miss only means the next start waits for the server.
  }
}

export async function loadAttempts(): Promise<SavedAttempts | null> {
  try {
    const raw = await AsyncStorage.getItem(ATTEMPTS_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

/** One write after the other, so an older state never lands on top of a newer one. */
let writing: Promise<unknown> = Promise.resolve();
export function saveAttempts(state: SavedAttempts): void {
  const text = JSON.stringify(state);
  // If it cannot be stored, it still counts until the app is closed.
  writing = writing.then(() => AsyncStorage.setItem(ATTEMPTS_KEY, text)).catch(() => undefined);
}

let generation = 0;

/** Changes whenever the session is cleared or replaced: a refresh started before that must not save its tokens. */
export function sessionGeneration(): number {
  return generation;
}

/** Swaps in a newer session for the same account; a refresh of the old one still in the air must not overwrite it. */
export async function replaceTokens(tokens: Tokens): Promise<void> {
  generation += 1;
  await saveTokens(tokens);
}

/** The server ended this session: its tokens go, and nothing is sent in its name until the person signs in again. */
export async function dropTokens(): Promise<void> {
  generation += 1;
  memory = null;
  loaded = true;
  await Promise.allSettled([
    SecureStore.deleteItemAsync(ACCESS_KEY, SECURE_OPTIONS),
    SecureStore.deleteItemAsync(REFRESH_KEY, SECURE_OPTIONS),
  ]);
}

/** Deletes every secret and cached profile. Safe to call repeatedly. */
export async function clearSession(): Promise<void> {
  generation += 1;
  memory = null;
  loaded = true;
  await Promise.allSettled([
    SecureStore.deleteItemAsync(ACCESS_KEY, SECURE_OPTIONS),
    SecureStore.deleteItemAsync(REFRESH_KEY, SECURE_OPTIONS),
    AsyncStorage.multiRemove([PROFILE_KEY, ...LEGACY_ASYNC_KEYS]),
  ]);
}

/** Reads `{ accessToken, refreshToken }` from an auth response envelope; null when incomplete. */
export function tokensFromResponse(body: unknown): Tokens | null {
  const data = (body as { data?: { accessToken?: unknown; refreshToken?: unknown } } | null)?.data;
  if (!data || typeof data.accessToken !== 'string' || !data.accessToken) return null;
  return { accessToken: data.accessToken, refreshToken: typeof data.refreshToken === 'string' ? data.refreshToken : null };
}
