import { Injectable, computed, inject, signal } from '@angular/core';
import { Browser } from '@ng-native/expo/browser';
import { Crypto, CryptoDigestAlgorithm, CryptoEncoding } from '@ng-native/expo/crypto';
import { SecureStorage } from '@ng-native/expo/secure-store';
import type { Bootstrap, Profile } from '@devs-who-move/shared-models';
import { API_URL, FETCH, SIGN_IN_REDIRECT } from './config.ts';
import { base64ToBase64Url, base64Url } from './pkce.ts';

export type SignInProvider = 'github' | 'atproto';

/** What a sign-in attempt came to. `cancelled` is the person closing the browser. */
export type SignInResult =
  { status: 'signed-in' } | { status: 'cancelled' } | { status: 'error'; message: string };

/**
 * Who is signed in, and the bearer session that proves it.
 *
 * Sign-in is the Worker's own GitHub or AT Protocol OAuth, opened in the system's authentication
 * session with a PKCE challenge. The Worker redirects to `devswhomove://auth?code=...` instead of
 * setting its browser cookie, and the app trades that code and its verifier for a `dws_` token,
 * kept in the keychain / Android keystore.
 */
@Injectable({ providedIn: 'root' })
export class Session {
  private readonly store = inject(SecureStorage);
  private readonly browser = inject(Browser);
  private readonly crypto = inject(Crypto);
  private readonly fetcher = inject(FETCH);
  private readonly apiUrl = inject(API_URL);

  /** The bearer token, persisted. Null when signed out. */
  readonly token = this.store.signal<string | null>('dwm.session', null);
  /** True once the stored token has been read back, so the app knows whether anyone is signed in. */
  readonly ready = this.store.ready;
  readonly viewer = signal<Profile | null>(null);
  readonly signedIn = computed(() => this.token() !== null);

  async signIn(provider: SignInProvider, handle?: string): Promise<SignInResult> {
    let verifier: string;
    let challenge: string;
    try {
      verifier = base64Url(await this.crypto.randomBytesAsync(32));
      challenge = base64ToBase64Url(
        await this.crypto.digestString(CryptoDigestAlgorithm.SHA256, verifier, {
          encoding: CryptoEncoding.BASE64,
        }),
      );
    } catch {
      // A build without the crypto module: say so instead of leaving the button doing nothing.
      return { status: 'error', message: 'Could not start sign-in. Please try again.' };
    }
    const start = new URL(`${this.apiUrl}/auth/${provider}`);
    if (provider === 'atproto') start.searchParams.set('handle', handle?.trim() ?? '');
    start.searchParams.set('mobile_challenge', challenge);

    let returned: string | null;
    try {
      returned = await this.browser.signIn(start.toString(), SIGN_IN_REDIRECT);
    } catch {
      return { status: 'error', message: 'Could not open sign-in. Please try again.' };
    }
    if (!returned) return { status: 'cancelled' };
    const params = new URL(returned).searchParams;
    const error = params.get('error');
    if (error) return { status: 'error', message: error };
    const code = params.get('code');
    if (!code) return { status: 'error', message: 'Sign-in did not finish. Please try again.' };

    try {
      const response = await this.fetcher(`${this.apiUrl}/api/mobile/session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ code, verifier }),
      });
      const body = (await response.json()) as { token?: string; viewer?: Profile; error?: string };
      if (!response.ok || !body.token)
        return { status: 'error', message: body.error ?? 'Sign-in expired. Please try again.' };
      this.token.set(body.token);
      this.viewer.set(body.viewer ?? null);
      return { status: 'signed-in' };
    } catch {
      return { status: 'error', message: 'Could not reach DevsWhoMove. Check your connection.' };
    }
  }

  /** Load the signed-in profile for a token read back from storage. */
  async refresh(): Promise<void> {
    const token = this.token();
    if (!token) return this.viewer.set(null);
    try {
      const response = await this.fetcher(`${this.apiUrl}/api/bootstrap`, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      });
      // A sign-in can replace the token while this is in flight; answer only for the same one.
      if (this.token() !== token) return;
      if (response.status === 401) return this.clear();
      if (!response.ok) return;
      const { viewer } = (await response.json()) as Bootstrap;
      if (this.token() === token) this.viewer.set(viewer);
    } catch {
      // Offline: keep the token, try again next time.
    }
  }

  async signOut(): Promise<void> {
    const token = this.token();
    this.clear();
    if (!token) return;
    try {
      await this.fetcher(`${this.apiUrl}/api/logout`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: '{}',
      });
    } catch {
      // The local session is gone either way; the server one expires on its own.
    }
  }

  /** Forget the session locally, as after a 401. */
  clear(): void {
    this.token.set(null);
    this.viewer.set(null);
  }
}
