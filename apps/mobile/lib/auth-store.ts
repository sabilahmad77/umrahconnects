import { create } from 'zustand';
import { apiClient, describeApiError, readProfileOf, revokeRefreshToken, setSessionExpiredHandler } from './api';
import { dashboardFor, parseProfile, type DashboardType, type Profile } from './pure/access';
import {
  clearSession, dropTokensOfDeletedInstall, loadCachedProfile, loadTokens, purgeLegacyStorage, replaceTokens, saveCachedProfile, saveTokens, type Tokens,
} from './session';

type Status = 'loading' | 'signedOut' | 'signedIn';

type AuthState = {
  status: Status;
  /** The server profile (`GET /auth/me`): the only authority for role, organization and capabilities. */
  profile: Profile | null;
  dashboard: DashboardType | null;
  /** Shown once on the sign-in screen (for example "Your session has expired"). */
  notice: string | null;
  hydrate: () => Promise<void>;
  /** Stores new tokens, loads the server profile and signs in; throws (and stores nothing) if the profile cannot be read. */
  establish: (tokens: Tokens) => Promise<Profile>;
  /**
   * Takes a fresh sign-in as proof that the signed-in person is present. False when it belongs
   * to another account: that session is ended and the current one is left as it was.
   */
  reauthenticate: (tokens: Tokens) => Promise<boolean>;
  refreshProfile: () => Promise<void>;
  signOut: (notice?: string | null) => Promise<void>;
  clearNotice: () => void;
};

/** Callbacks run on every sign-out (the query cache registers itself here). */
const signOutListeners = new Set<() => void>();
export function onSignOut(listener: () => void) {
  signOutListeners.add(listener);
  return () => signOutListeners.delete(listener);
}

async function fetchProfile(): Promise<Profile> {
  const res = await apiClient.get('/auth/me');
  const profile = parseProfile(res.data?.data);
  if (!profile) throw new Error('The server returned an incomplete profile.');
  return profile;
}

export const useAuthStore = create<AuthState>((set, get) => ({
  status: 'loading',
  profile: null,
  dashboard: null,
  notice: null,

  hydrate: async () => {
    await purgeLegacyStorage();
    await dropTokensOfDeletedInstall();
    const tokens = await loadTokens();
    if (!tokens) {
      set({ status: 'signedOut', profile: null, dashboard: null });
      return;
    }
    const cached = await loadCachedProfile();
    if (cached) set({ status: 'signedIn', profile: cached, dashboard: dashboardFor(cached) });
    try {
      const profile = await fetchProfile();
      await saveCachedProfile(profile);
      set({ status: 'signedIn', profile, dashboard: dashboardFor(profile) });
    } catch (err) {
      const info = describeApiError(err);
      if (info.kind === 'unauthorized' || info.kind === 'forbidden') {
        // The refresh interceptor already tried; the session is not valid any more.
        await get().signOut('Your session has expired. Please sign in again.');
      } else if (!cached) {
        // No server and nothing cached: we cannot know what this account may open.
        set({ status: 'signedOut', profile: null, dashboard: null, notice: info.message });
      }
      // Otherwise keep the cached profile; the server still checks every request.
    }
  },

  establish: async (tokens) => {
    await saveTokens(tokens);
    try {
      const profile = await fetchProfile();
      await saveCachedProfile(profile);
      set({ status: 'signedIn', profile, dashboard: dashboardFor(profile), notice: null });
      return profile;
    } catch (err) {
      await clearSession();
      throw err;
    }
  },

  reauthenticate: async (tokens) => {
    const currentId = get().profile?.id;
    let sameAccount = false;
    try {
      const fresh = parseProfile(await readProfileOf(tokens.accessToken));
      sameAccount = !!currentId && fresh?.id === currentId && get().profile?.id === currentId;
    } finally {
      if (!sameAccount) await revokeRefreshToken(tokens.refreshToken);
    }
    if (!sameAccount) return false;
    const previous = await loadTokens();
    await replaceTokens(tokens);
    if (previous) void revokeRefreshToken(previous.refreshToken);
    return true;
  },

  refreshProfile: async () => {
    const profile = await fetchProfile();
    await saveCachedProfile(profile);
    set({ profile, dashboard: dashboardFor(profile) });
  },

  signOut: async (notice = null) => {
    const tokens = await loadTokens();
    await clearSession();
    signOutListeners.forEach((listener) => listener());
    set({ status: 'signedOut', profile: null, dashboard: null, notice });
    if (tokens) await revokeRefreshToken(tokens.refreshToken);
  },

  clearNotice: () => set({ notice: null }),
}));

setSessionExpiredHandler(() => {
  if (useAuthStore.getState().status === 'signedIn') {
    void useAuthStore.getState().signOut('Your session has expired. Please sign in again.');
  }
});
