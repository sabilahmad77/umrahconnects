import Constants from 'expo-constants';
import { resolveApiConfig, type ApiConfig } from './pure/config';

/**
 * The single, authoritative runtime API configuration. Every request, the token
 * refresh and logout use `apiConfig.apiUrl`; there is no user-editable override.
 * In a release build an unusable URL yields `ok: false`, and the root layout shows
 * a configuration-error screen instead of silently pointing somewhere else.
 */
const extra = (Constants.expoConfig?.extra ?? {}) as { apiUrl?: unknown; webUrl?: unknown };

export const apiConfig: ApiConfig = resolveApiConfig({
  // Must be written out literally: Expo only inlines static `process.env.EXPO_PUBLIC_*` references.
  envUrl: process.env.EXPO_PUBLIC_API_URL,
  envWebUrl: process.env.EXPO_PUBLIC_WEB_URL,
  extraUrl: extra.apiUrl,
  extraWebUrl: extra.webUrl,
  isDev: __DEV__,
});

/** The API base URL. Empty only when `apiConfig.ok` is false, in which case no screen that calls the API is rendered. */
export const API_URL = apiConfig.ok ? apiConfig.apiUrl : '';
/** The web app, used only to open pages that are web-only (for example paying online). */
export const WEB_URL = apiConfig.ok ? apiConfig.webUrl : null;
