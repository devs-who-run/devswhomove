import type { Provider } from '@angular/core';
import { Browser, type NativeBrowser } from '@ng-native/expo/browser';
import { Crypto, type NativeCrypto } from '@ng-native/expo/crypto';
import { SecureStorage } from '@ng-native/expo/secure-store';
import { Store, type NativeStore } from '@ng-native/expo/store';
import { createHash, randomBytes } from 'node:crypto';
import { API_URL, FETCH } from '../core/config.ts';

export const TEST_API = 'https://api.test';

/** A keychain in memory. */
export function memoryStore(initial: Record<string, string> = {}): NativeStore & { data: Map<string, string> } {
  const data = new Map(Object.entries(initial));
  return {
    data,
    get: async (key) => data.get(key) ?? null,
    getSync: (key) => data.get(key) ?? null,
    set: async (key, value) => void data.set(key, value),
    remove: async (key) => void data.delete(key),
  };
}

/** expo-crypto, answered by Node's. */
export const nodeCrypto = {
  randomUUID: () => crypto.randomUUID(),
  getRandomBytes: (n: number) => new Uint8Array(randomBytes(n)),
  getRandomBytesAsync: async (n: number) => new Uint8Array(randomBytes(n)),
  getRandomValues: <T>(array: T) => array,
  digest: async () => new ArrayBuffer(0),
  digestStringAsync: async (_algorithm: unknown, data: string, options?: { encoding?: string }) =>
    createHash('sha256')
      .update(data)
      .digest(options?.encoding === 'base64' ? 'base64' : 'hex'),
} as unknown as NativeCrypto;

/** A route handler for the fake API: return a Response, or undefined for a 404. */
export type Handler = (url: URL, init: RequestInit) => Response | Promise<Response> | undefined;

export interface FakeApi {
  fetch: typeof fetch;
  calls: { url: URL; init: RequestInit }[];
}

/** `fetch` that answers from `handler` and records every call. */
export function fakeFetch(handler: Handler): FakeApi {
  const calls: FakeApi['calls'] = [];
  const fetcher = (async (input: string, init: RequestInit = {}) => {
    const url = new URL(input);
    calls.push({ url, init });
    return (await handler(url, init)) ?? Response.json({ error: 'Not found.' }, { status: 404 });
  }) as unknown as typeof fetch;
  return { fetch: fetcher, calls };
}

export interface TestProviderOptions {
  /** The stored session token; null for signed out. */
  token?: string | null;
  handler?: Handler;
  browser?: NativeBrowser;
  /** The native crypto module; defaults to Node's. */
  crypto?: NativeCrypto;
}

/**
 * Providers for a component under test: a fake API, an in-memory keychain holding `token`, and
 * Node's crypto. Use with `render(Component, { providers: testProviders({...}).providers })`.
 */
export function testProviders(options: TestProviderOptions = {}): { providers: Provider[]; api: FakeApi; store: ReturnType<typeof memoryStore> } {
  const api = fakeFetch(options.handler ?? (() => undefined));
  const store = memoryStore(
    options.token ? { 'dwm.session': JSON.stringify(options.token) } : {},
  );
  return {
    api,
    store,
    providers: [
      { provide: API_URL, useValue: TEST_API },
      { provide: FETCH, useValue: api.fetch },
      { provide: SecureStorage, useValue: new Store(store) },
      { provide: Crypto.SOURCE, useValue: options.crypto ?? nodeCrypto },
      { provide: Browser.SOURCE, useValue: options.browser ?? null },
    ],
  };
}
