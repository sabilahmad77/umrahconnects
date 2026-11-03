// Expo inlines `process.env.EXPO_PUBLIC_*` at build time; this declares just that,
// without pulling Node's type definitions into a React Native app.
declare const process: {
  env: {
    readonly EXPO_PUBLIC_API_URL?: string;
    readonly EXPO_PUBLIC_WEB_URL?: string;
    readonly EXPO_PUBLIC_GOOGLE_MOBILE_HANDOFF?: string;
    readonly [key: string]: string | undefined;
  };
};
