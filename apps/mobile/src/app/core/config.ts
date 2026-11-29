import { InjectionToken } from '@angular/core';

/**
 * The Worker the app talks to. Defaults to production; point it at a local worker with
 * `EXPO_PUBLIC_API_URL=http://10.0.2.2:8787` (the Android emulator's name for the host).
 */
export const API_URL = new InjectionToken<string>('API_URL', {
  providedIn: 'root',
  factory: () => (process.env.EXPO_PUBLIC_API_URL ?? 'https://devswhorun.dev').replace(/\/$/, ''),
});

/** The URL the Worker redirects to when a sign-in finishes. Matches `scheme` in app.json. */
export const SIGN_IN_REDIRECT = 'devswhomove://auth';

/** `fetch`, injectable so tests can answer requests without a network. */
export const FETCH = new InjectionToken<typeof fetch>('FETCH', {
  providedIn: 'root',
  factory: () => globalThis.fetch.bind(globalThis),
});
