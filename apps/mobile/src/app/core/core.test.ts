import { injectService } from '@ng-native/testing';
import { createHash } from 'node:crypto';
import { describe, expect, test } from 'vitest';
import type { NativeBrowser } from '@ng-native/expo/browser';
import { Api, ApiError } from './api.ts';
import { base64ToBase64Url, base64Url } from './pkce.ts';
import { Session } from './session.ts';
import { formatDistance, formatDuration } from './format.ts';
import { TEST_API, nodeCrypto, testProviders, type TestProviderOptions } from '../testing/fakes.ts';
import type { NativeCrypto } from '@ng-native/expo/crypto';

const viewer = {
  id: 'u1',
  username: 'ada',
  name: 'Ada',
  avatar: '',
  bio: '',
  location: '',
  sports: [],
  visibility: 'public' as const,
};

function setup(options: TestProviderOptions = {}) {
  const fakes = testProviders(options);
  const session = injectService(Session, { providers: fakes.providers });
  return { ...fakes, session, api: injectService(Api), fake: fakes.api };
}

/** Wait for the keychain read to come back. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('format', () => {
  test('durations and distances', () => {
    expect(formatDuration(45)).toBe('45 min');
    expect(formatDuration(65)).toBe('1h 05m');
    expect(formatDistance(10.5)).toBe('10.5 km');
  });
});

describe('pkce', () => {
  test('base64url matches Node', () => {
    for (const length of [0, 1, 2, 3, 31, 32, 33]) {
      const bytes = new Uint8Array(Array.from({ length }, (_, i) => (i * 37 + 11) % 256));
      expect(base64Url(bytes)).toBe(Buffer.from(bytes).toString('base64url'));
    }
    expect(base64ToBase64Url('a+b/c==')).toBe('a-b_c');
  });
});

describe('Session', () => {
  test('signs in through the browser and trades the code for a token', async () => {
    let opened = '';
    const browser: NativeBrowser = {
      openBrowserAsync: async () => ({ type: 'opened' }),
      openAuthSessionAsync: async (url) => {
        opened = url;
        return { type: 'success', url: 'devswhomove://auth?code=abc' };
      },
    };
    const { session, fake, store } = setup({
      browser,
      handler: (url) =>
        url.pathname === '/api/mobile/session'
          ? Response.json({ token: 'dws_token', viewer })
          : undefined,
    });

    expect(await session.signIn('github')).toEqual({ status: 'signed-in' });

    const start = new URL(opened);
    expect(start.origin + start.pathname).toBe(`${TEST_API}/auth/github`);
    const challenge = start.searchParams.get('mobile_challenge')!;
    expect(challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const body = JSON.parse(String(fake.calls[0]!.init.body)) as { code: string; verifier: string };
    expect(body.code).toBe('abc');
    expect(createHash('sha256').update(body.verifier).digest('base64url')).toBe(challenge);
    expect(session.token()).toBe('dws_token');
    expect(session.viewer()?.username).toBe('ada');
    await settle();
    expect(store.data.get('dwm.session')).toBe(JSON.stringify('dws_token'));
  });

  test('passes the AT Protocol handle and reports the Worker error', async () => {
    let opened = '';
    const browser: NativeBrowser = {
      openBrowserAsync: async () => ({ type: 'opened' }),
      openAuthSessionAsync: async (url) => {
        opened = url;
        return { type: 'success', url: 'devswhomove://auth?error=Denied' };
      },
    };
    const { session } = setup({ browser });
    expect(await session.signIn('atproto', ' ada.bsky.social ')).toEqual({
      status: 'error',
      message: 'Denied',
    });
    expect(new URL(opened).searchParams.get('handle')).toBe('ada.bsky.social');
    expect(session.token()).toBeNull();
  });

  test('a browser that fails to open is an error, not an unhandled rejection', async () => {
    const browser: NativeBrowser = {
      openBrowserAsync: async () => ({ type: 'opened' }),
      openAuthSessionAsync: async () => {
        throw new Error('no session');
      },
    };
    const { session } = setup({ browser });
    expect(await session.signIn('github')).toEqual({
      status: 'error',
      message: 'Could not open sign-in. Please try again.',
    });
  });

  test('a slow refresh for an old token neither signs out nor sets the old viewer', async () => {
    let answer!: (response: Response) => void;
    const { session } = setup({
      token: 'dws_old',
      handler: (url) =>
        url.pathname === '/api/bootstrap'
          ? new Promise<Response>((resolve) => (answer = resolve))
          : undefined,
    });
    await settle();
    const refreshing = session.refresh();
    await settle();
    session.token.set('dws_new');
    session.viewer.set({ ...viewer, id: 'u2' });
    answer(Response.json({ error: 'Sign in to continue.' }, { status: 401 }));
    await refreshing;
    expect(session.token()).toBe('dws_new');
    expect(session.viewer()?.id).toBe('u2');
  });

  test('a crypto module that fails is an error, not a button that does nothing', async () => {
    let opened = false;
    const browser: NativeBrowser = {
      openBrowserAsync: async () => ({ type: 'opened' }),
      openAuthSessionAsync: async () => {
        opened = true;
        return { type: 'cancel' };
      },
    };
    const crypto = {
      ...nodeCrypto,
      getRandomBytesAsync: async () => {
        throw new Error("Cannot find native module 'ExpoCrypto'");
      },
    } as NativeCrypto;
    const { session } = setup({ browser, crypto });
    expect(await session.signIn('github')).toEqual({
      status: 'error',
      message: 'Could not start sign-in. Please try again.',
    });
    expect(opened).toBe(false);
  });

  test('a closed browser is a cancel', async () => {
    const browser: NativeBrowser = {
      openBrowserAsync: async () => ({ type: 'opened' }),
      openAuthSessionAsync: async () => ({ type: 'cancel' }),
    };
    const { session } = setup({ browser });
    expect(await session.signIn('github')).toEqual({ status: 'cancelled' });
  });

  test('refresh loads the viewer, and a 401 signs out', async () => {
    let status = 200;
    const { session } = setup({
      token: 'dws_saved',
      handler: (url, init) =>
        url.pathname === '/api/bootstrap' &&
        (init.headers as Record<string, string>)['Authorization'] === 'Bearer dws_saved'
          ? Response.json({ viewer }, { status })
          : undefined,
    });
    await settle();
    expect(session.ready()).toBe(true);
    await session.refresh();
    expect(session.viewer()?.id).toBe('u1');
    status = 401;
    await session.refresh();
    expect(session.token()).toBeNull();
    expect(session.viewer()).toBeNull();
  });

  test('sign out forgets the token and tells the Worker', async () => {
    const { session, fake } = setup({
      token: 'dws_saved',
      handler: () => new Response(null, { status: 204 }),
    });
    await settle();
    await session.signOut();
    expect(session.token()).toBeNull();
    expect(fake.calls[0]!.url.pathname).toBe('/api/logout');
  });
});

describe('Api', () => {
  test('a 401 for a replaced session does not sign out the new one', async () => {
    let answer!: (response: Response) => void;
    const { api, session } = setup({
      token: 'dws_old',
      handler: () => new Promise<Response>((resolve) => (answer = resolve)),
    });
    await settle();
    const request = api.get('/api/feed').catch(() => undefined);
    await settle();
    session.token.set('dws_new');
    answer(Response.json({ error: 'Sign in to continue.' }, { status: 401 }));
    await request;
    expect(session.token()).toBe('dws_new');
  });

  test('sends the bearer token, query and body', async () => {
    const { api, fake } = setup({ token: 'dws_saved', handler: () => Response.json({ ok: true }) });
    await settle();
    await api.request('/api/things', {
      method: 'POST',
      body: { a: 1 },
      query: { q: 'x', skip: null },
    });
    const call = fake.calls[0]!;
    expect(call.url.toString()).toBe(`${TEST_API}/api/things?q=x`);
    expect((call.init.headers as Record<string, string>)['Authorization']).toBe('Bearer dws_saved');
    expect(call.init.body).toBe('{"a":1}');
  });

  test('throws the Worker message, and a 401 clears the session', async () => {
    const { api, session } = setup({
      token: 'dws_saved',
      handler: () => Response.json({ error: 'Sign in to continue.' }, { status: 401 }),
    });
    await settle();
    await expect(api.get('/api/feed')).rejects.toEqual(new ApiError('Sign in to continue.', 401));
    expect(session.token()).toBeNull();
  });
});
