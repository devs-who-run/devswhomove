import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { workerModules } from './testing/bundle';
import { convertV4MiniflareOptions, Miniflare, Response } from 'miniflare';
import { readFile } from 'node:fs/promises';
import { createHash, generateKeyPairSync } from 'node:crypto';
import {
  atprotoProfileChanges,
  ATPROTO_OAUTH_SCOPE,
  oauthClient,
  webCryptoDigest,
} from './atproto';

describe('GitHub OAuth protocol with mocked GitHub responses', () => {
  let runtime: Miniflare;
  let db: Awaited<ReturnType<Miniflare['getD1Database']>>;
  const origin = 'https://move.example';
  let outboundCalls = 0;
  const atprotoResolverRequests: string[] = [];
  let githubTokenWasServerSide = false;
  let githubUsername = 'octo-runner';
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const atprotoSigningKey = Buffer.from(
    privateKey.export({ type: 'pkcs8', format: 'pem' }),
  ).toString('base64');
  const atprotoSessionKey = Buffer.alloc(32, 7).toString('base64');

  beforeAll(async () => {
    const bundled = await workerModules();
    runtime = new Miniflare(
      convertV4MiniflareOptions({
        ...bundled,
        compatibilityDate: '2026-11-03',
        d1Databases: ['DB'],
        r2Buckets: ['PHOTOS'],
        bindings: {
          APP_URL: origin,
          GITHUB_CLIENT_ID: 'test-client',
          GITHUB_CLIENT_SECRET: 'test-secret',
          ATPROTO_OAUTH_PRIVATE_KEY: atprotoSigningKey,
          ATPROTO_SESSION_KEY: atprotoSessionKey,
        },
        outboundService: async (request) => {
          const url = new URL(request.url);
          if (url.hostname === 'plc.directory' || url.hostname === 'redirected.example') {
            atprotoResolverRequests.push(url.href);
            return new Response(null, {
              status: 302,
              headers: { Location: 'https://redirected.example/did.json' },
            });
          }
          outboundCalls++;
          if (url.pathname === '/login/oauth/access_token') {
            expect(request.method).toBe('POST');
            const exchange = (await request.json()) as {
              code: string;
              client_secret: string;
              redirect_uri: string;
            };
            expect(exchange.client_secret).toBe('test-secret');
            expect(exchange.redirect_uri).toBe(`${origin}/auth/github/callback`);
            return Response.json(
              exchange.code === 'denied'
                ? { error: 'bad_verification_code' }
                : { access_token: 'test-github-access-token' },
            );
          }
          if (url.hostname === 'api.github.com' && url.pathname === '/user') {
            githubTokenWasServerSide =
              request.headers.get('Authorization') === 'Bearer test-github-access-token';
            return Response.json({
              id: 12345,
              login: githubUsername,
              name: 'Octo Runner',
              avatar_url: '',
              bio: 'A little movement.',
            });
          }
          throw new Error(`Unexpected external request: ${url.origin}${url.pathname}`);
        },
      }),
    );
    db = await runtime.getD1Database('DB');
    const migration = (
      await Promise.all(
        [
          '0001_initial.sql',
          '0002_activity_photos.sql',
          '0003_atproto.sql',
          '0004_atproto_handle_index.sql',
          '0005_event_conferences.sql',
          '0006_social.sql',
          '0007_photo_deletions.sql',
          '0008_rate_limits.sql',
          '0009_account_mutation_locks.sql',
          '0010_account_deletion_recovery.sql',
          '0011_account_deletion_failure_audit.sql',
          '0012_atproto_event_edit_tokens.sql',
          '0013_activity_imports.sql',
          '0014_strava_webhook_events.sql',
          '0015_strava_data_lifecycle.sql',
          '0016_strava_tombstones_and_retry.sql',
          '0010_activity_routes.sql',
          '0011_route_centers.sql',
          '0017_osm_route_cache.sql',
          '0018_mobile_auth_codes.sql',
          '0019_activity_steps.sql',
        ].map((file) => readFile(new URL(`../migrations/${file}`, import.meta.url), 'utf8')),
      )
    ).join(';');
    for (const statement of migration
      .split(';')
      .map((part) => part.trim())
      .filter(Boolean))
      await db.prepare(statement).run();
  });

  afterAll(async () => {
    await runtime?.dispose();
  });

  beforeEach(async () => {
    await db.prepare('DELETE FROM rate_limits').run();
  });

  it('only updates native AT Protocol profile fields that changed', () => {
    expect(
      atprotoProfileChanges('Bluesky name', 'Bluesky bio', 'Bluesky name', 'Bluesky bio'),
    ).toBeUndefined();
    expect(
      atprotoProfileChanges('Updated name', 'Bluesky bio', 'Bluesky name', 'Bluesky bio'),
    ).toEqual({ displayName: 'Updated name' });
    expect(
      atprotoProfileChanges('Bluesky name', 'Updated bio', 'Bluesky name', 'Bluesky bio'),
    ).toEqual({ description: 'Updated bio' });
  });

  async function begin() {
    const response = await runtime.dispatchFetch(`${origin}/auth/github`, { redirect: 'manual' });
    const url = new URL(response.headers.get('Location')!);
    const state = url.searchParams.get('state')!;
    return { response, url, state, cookie: `dwm_oauth_state=${state}` };
  }

  it('redirects to GitHub without requesting profile permissions and sets a secure state cookie', async () => {
    const { response, url, state } = await begin();
    expect(response.status).toBe(302);
    expect(url.origin).toBe('https://github.com');
    expect(url.searchParams.has('scope')).toBe(false);
    expect(url.searchParams.get('redirect_uri')).toBe(`${origin}/auth/github/callback`);
    expect(state).toMatch(/^[a-f0-9]{64}$/);
    expect(response.headers.get('Set-Cookie')).toContain(
      'HttpOnly; SameSite=Lax; Max-Age=600; Secure',
    );
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(outboundCalls).toBe(0);
  });

  it('publishes AT Protocol OAuth metadata and only the signing key’s public material', async () => {
    const metadataResponse = await runtime.dispatchFetch(`${origin}/oauth/client-metadata.json`);
    const metadata = await metadataResponse.json<{
      client_id: string;
      redirect_uris: string[];
      scope: string;
      dpop_bound_access_tokens: boolean;
    }>();
    expect(metadataResponse.status).toBe(200);
    expect(metadata.client_id).toBe(`${origin}/oauth/client-metadata.json`);
    expect(metadata.redirect_uris).toEqual([`${origin}/auth/atproto/callback`]);
    expect(metadata.scope).toBe(ATPROTO_OAUTH_SCOPE);
    expect(metadata.dpop_bound_access_tokens).toBe(true);

    const jwksResponse = await runtime.dispatchFetch(`${origin}/oauth/jwks.json`);
    const jwks = await jwksResponse.json<{ keys: Record<string, unknown>[] }>();
    expect(jwksResponse.status).toBe(200);
    expect(jwks.keys).toHaveLength(1);
    expect(jwks.keys[0]).toMatchObject({ kty: 'EC', crv: 'P-256' });
    expect(jwks.keys[0]).not.toHaveProperty('d');
    expect(JSON.stringify(jwks)).not.toContain(atprotoSigningKey);
  });

  it('uses the public loopback-client metadata for HTTP development origins', async () => {
    const client = await oauthClient({
      DB: db,
      APP_URL: 'http://localhost:8787',
      ATPROTO_OAUTH_PRIVATE_KEY: atprotoSigningKey,
      ATPROTO_SESSION_KEY: atprotoSessionKey,
    });
    expect(client.clientMetadata).toMatchObject({
      client_id:
        'http://localhost/?redirect_uri=http%3A%2F%2F127.0.0.1%3A8787%2Fauth%2Fatproto%2Fcallback&scope=atproto+repo%3Adev.devswhorun.activity+repo%3Adev.devswhorun.event+repo%3Adev.devswhorun.profile+repo%3Aapp.bsky.actor.profile',
      redirect_uris: ['http://127.0.0.1:8787/auth/atproto/callback'],
      scope: ATPROTO_OAUTH_SCOPE,
      token_endpoint_auth_method: 'none',
    });
    expect(client.clientMetadata).not.toHaveProperty('jwks_uri');
  });

  it('maps OAuth digest names to WebCrypto algorithm names', async () => {
    for (const name of ['sha256', 'sha384', 'sha512'] as const) {
      expect(webCryptoDigest(name)).toBe(`SHA-${name.slice(3)}`);
      await expect(
        crypto.subtle.digest(webCryptoDigest(name), new Uint8Array([1])),
      ).resolves.toBeInstanceOf(ArrayBuffer);
    }
  });

  it('resolves AT Protocol identities in the Workers runtime without following redirects', async () => {
    const did = 'did:plc:7sagqfh4v4t6zl7bdwbikdc2';
    const response = await runtime.dispatchFetch(`${origin}/auth/atproto?handle=${did}`, {
      redirect: 'manual',
    });
    expect(response.status).toBe(500);
    expect(atprotoResolverRequests).toEqual([`https://plc.directory/${encodeURIComponent(did)}`]);
  });

  it('accepts common AT Protocol secret formats and reports invalid keys as configuration errors', async () => {
    const env = {
      DB: db,
      APP_URL: origin,
      ATPROTO_OAUTH_PRIVATE_KEY: atprotoSigningKey,
      ATPROTO_SESSION_KEY: atprotoSessionKey,
    };
    const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
    for (const signingKey of [pem, pem.replace(/\n/g, '\\n'), `"${atprotoSigningKey}"\n`])
      await expect(
        oauthClient({ ...env, ATPROTO_OAUTH_PRIVATE_KEY: signingKey }),
      ).resolves.toBeDefined();

    const sec1 = Buffer.from(privateKey.export({ type: 'sec1', format: 'pem' })).toString('base64');
    for (const [overrides, message] of [
      [{ ATPROTO_OAUTH_PRIVATE_KEY: sec1 }, 'SEC1'],
      [{ ATPROTO_OAUTH_PRIVATE_KEY: 'not*base64' }, 'not valid base64'],
      [{ ATPROTO_SESSION_KEY: Buffer.alloc(16).toString('base64') }, '32 bytes'],
    ] as const)
      await expect(oauthClient({ ...env, ...overrides })).rejects.toMatchObject({
        status: 503,
        message: expect.stringContaining(message),
      });
  });

  it('rejects missing or mismatched state before exchanging any GitHub code', async () => {
    const { state } = await begin();
    const missing = await runtime.dispatchFetch(
      `${origin}/auth/github/callback?code=ok&state=${state}`,
    );
    expect(missing.status).toBe(400);
    const mismatch = await runtime.dispatchFetch(
      `${origin}/auth/github/callback?code=ok&state=wrong`,
      {
        headers: { Cookie: `dwm_oauth_state=${state}` },
      },
    );
    expect(mismatch.status).toBe(400);
    expect(outboundCalls).toBe(0);
  });

  it('surfaces denied or failed authorisation without creating an account', async () => {
    const { state, cookie } = await begin();
    const denied = await runtime.dispatchFetch(
      `${origin}/auth/github/callback?error=access_denied&state=${state}`,
      { headers: { Cookie: cookie } },
    );
    expect(denied.status).toBe(400);
    const failed = await runtime.dispatchFetch(
      `${origin}/auth/github/callback?code=denied&state=${state}`,
      { headers: { Cookie: cookie } },
    );
    expect(failed.status).toBe(502);
    expect(await db.prepare('SELECT COUNT(*) AS count FROM users').first()).toEqual({ count: 0 });
  });

  it('creates a private account and a hashed session without exposing the GitHub token', async () => {
    const { state, cookie } = await begin();
    const response = await runtime.dispatchFetch(
      `${origin}/auth/github/callback?code=ok&state=${state}`,
      {
        headers: { Cookie: cookie },
        redirect: 'manual',
      },
    );
    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe(`${origin}/?welcome=1`);
    expect(githubTokenWasServerSide).toBe(true);
    const cookies = response.headers.getSetCookie();
    const sessionCookie = cookies.find((value) => value.startsWith('dwm_session='))!;
    expect(sessionCookie).toContain('HttpOnly; SameSite=Lax; Max-Age=2592000; Secure');
    expect(cookies.find((value) => value.startsWith('dwm_oauth_state='))).toContain('Max-Age=0');
    expect(JSON.stringify([...response.headers])).not.toContain('test-github-access-token');
    const rawSession = sessionCookie.split(';')[0].split('=')[1];
    const stored = await db
      .prepare('SELECT token_hash FROM sessions')
      .first<{ token_hash: string }>();
    expect(stored?.token_hash).toBe(createHash('sha256').update(rawSession).digest('hex'));
    expect(stored?.token_hash).not.toBe(rawSession);
    const bootstrap = await runtime.dispatchFetch(`${origin}/api/bootstrap`, {
      headers: { Cookie: `dwm_session=${rawSession}` },
    });
    expect(await bootstrap.json()).toMatchObject({
      viewer: { username: 'octo-runner', name: 'Octo Runner', visibility: 'private' },
      githubConfigured: true,
    });
  });

  it('matches returning users by immutable GitHub ID and preserves customised profiles', async () => {
    await db
      .prepare(
        "UPDATE users SET name = 'Custom name', bio = 'My bio', visibility = 'public' WHERE github_id = 12345",
      )
      .run();
    githubUsername = 'new-github-handle';
    const { state, cookie } = await begin();
    expect(
      (
        await runtime.dispatchFetch(`${origin}/auth/github/callback?code=ok&state=${state}`, {
          headers: { Cookie: cookie },
          redirect: 'manual',
        })
      ).status,
    ).toBe(302);
    expect(await db.prepare('SELECT COUNT(*) AS count FROM users').first()).toEqual({ count: 1 });
    expect(await db.prepare('SELECT username, name, bio, visibility FROM users').first()).toEqual({
      username: 'new-github-handle',
      name: 'Custom name',
      bio: 'My bio',
      visibility: 'public',
    });
  });
  describe('mobile sign-in handoff', () => {
    const verifier = 'mobile-verifier_0123456789abcdefghijklmnopqrstuvwxyz.~';
    const challenge = createHash('sha256').update(verifier).digest('base64url');

    /** The value a response sets for a cookie, as the browser would send it back. */
    function setValue(response: { headers: Headers }, name: string): string {
      const header = response.headers.getSetCookie().find((value) => value.startsWith(`${name}=`));
      return header ? header.slice(name.length + 1).split(';')[0]! : '';
    }

    async function mobileStart(value = challenge) {
      const start = await runtime.dispatchFetch(`${origin}/auth/github?mobile_challenge=${value}`, {
        redirect: 'manual',
      });
      const state = new URL(start.headers.get('Location')!).searchParams.get('state')!;
      return { start, state, mobileCookie: setValue(start, 'dwm_mobile_challenge') };
    }

    async function mobileCode(): Promise<{ response: globalThis.Response; code: string }> {
      const { state, mobileCookie } = await mobileStart();
      const response = await runtime.dispatchFetch(
        `${origin}/auth/github/callback?code=ok&state=${state}`,
        {
          headers: { Cookie: `dwm_oauth_state=${state}; dwm_mobile_challenge=${mobileCookie}` },
          redirect: 'manual',
        },
      );
      const location = response.headers.get('Location') ?? '';
      return {
        response: response as unknown as globalThis.Response,
        code: location.startsWith('devswhomove://auth?code=') ? location.slice(24) : '',
      };
    }

    function exchange(payload: unknown, headers: Record<string, string> = {}) {
      return runtime.dispatchFetch(`${origin}/api/mobile/session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(payload),
      });
    }

    it('sets a challenge cookie on start and rejects malformed challenges', async () => {
      expect(challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
      const { start, state } = await mobileStart();
      expect(start.status).toBe(302);
      const cookies = start.headers.getSetCookie();
      // Bound to the OAuth state of this sign-in, so another start cannot swap it.
      expect(cookies).toContain(
        `dwm_mobile_challenge=${state}.${challenge}; Path=/; HttpOnly; SameSite=Lax; Max-Age=600; Secure`,
      );
      expect(cookies.some((value) => value.startsWith('dwm_oauth_state='))).toBe(true);
      for (const bad of ['short', `${challenge}=`, `${challenge.slice(0, 42)}+`]) {
        const rejected = await runtime.dispatchFetch(
          `${origin}/auth/github?mobile_challenge=${encodeURIComponent(bad)}`,
          { redirect: 'manual' },
        );
        expect(rejected.status).toBe(400);
        expect(rejected.headers.get('Set-Cookie')).toBeNull();
      }
      const atproto = await runtime.dispatchFetch(
        `${origin}/auth/atproto?handle=runner.example&mobile_challenge=bad`,
        { redirect: 'manual' },
      );
      expect(atproto.status).toBe(400);
      const plain = await runtime.dispatchFetch(`${origin}/auth/github`, { redirect: 'manual' });
      expect(plain.headers.getSetCookie()).toHaveLength(1);
      const leftover = await runtime.dispatchFetch(`${origin}/auth/github`, {
        headers: { Cookie: `dwm_mobile_challenge=${challenge}` },
        redirect: 'manual',
      });
      expect(
        leftover.headers.getSetCookie().find((value) => value.startsWith('dwm_mobile_challenge=')),
      ).toContain('Max-Age=0');
    });

    it('redirects a mobile callback to the app with a one-time code and no browser session', async () => {
      const { response, code } = await mobileCode();
      expect(response.status).toBe(302);
      expect(code).toMatch(/^[a-f0-9]{64}$/);
      const cookies = response.headers.getSetCookie();
      expect(cookies.some((value) => value.startsWith('dwm_session='))).toBe(false);
      expect(cookies.find((value) => value.startsWith('dwm_oauth_state='))).toContain('Max-Age=0');
      expect(cookies.find((value) => value.startsWith('dwm_mobile_challenge='))).toContain(
        'Max-Age=0',
      );
      const stored = await db
        .prepare('SELECT code_hash, challenge, provider, expires_at FROM mobile_auth_codes')
        .all<{ code_hash: string; challenge: string; provider: string; expires_at: string }>();
      const row = stored.results.find(
        (item) => item.code_hash === createHash('sha256').update(code).digest('hex'),
      );
      expect(row).toMatchObject({ challenge, provider: 'github' });
      expect(Date.parse(row!.expires_at) - Date.now()).toBeLessThanOrEqual(5 * 60_000);
    });

    it('sends mobile callback failures back to the app instead of an error page', async () => {
      const response = await runtime.dispatchFetch(
        `${origin}/auth/github/callback?code=ok&state=wrong`,
        {
          headers: { Cookie: `dwm_oauth_state=other; dwm_mobile_challenge=other.${challenge}` },
          redirect: 'manual',
        },
      );
      expect(response.status).toBe(302);
      expect(response.headers.get('Location')).toBe(
        `devswhomove://auth?error=${encodeURIComponent('Sign-in state expired or invalid. Please try again.')}`,
      );
      const cookies = response.headers.getSetCookie();
      expect(cookies.find((value) => value.startsWith('dwm_mobile_challenge='))).toContain(
        'Max-Age=0',
      );
      expect(cookies.some((value) => value.startsWith('dwm_session='))).toBe(false);
    });

    it('does not redeem a challenge set by a later sign-in start in the same browser', async () => {
      const { state, mobileCookie } = await mobileStart();
      expect(mobileCookie).toBe(`${state}.${challenge}`);
      // Another tab starts a mobile sign-in (any provider) with its own challenge: the shared
      // cookie now holds that start's state and challenge.
      const other = createHash('sha256')
        .update('attacker-verifier-0123456789abcdefghijklmnop')
        .digest('base64url');
      const response = await runtime.dispatchFetch(
        `${origin}/auth/github/callback?code=ok&state=${state}`,
        {
          headers: {
            Cookie: `dwm_oauth_state=${state}; dwm_mobile_challenge=someone-else.${other}`,
          },
          redirect: 'manual',
        },
      );
      expect(response.status).toBe(302);
      expect(response.headers.get('Location')).toBe(
        `devswhomove://auth?error=${encodeURIComponent('Sign-in expired. Please try again.')}`,
      );
      expect(
        response.headers.getSetCookie().some((value) => value.startsWith('dwm_session=')),
      ).toBe(false);
      expect(
        await db
          .prepare('SELECT COUNT(*) AS count FROM mobile_auth_codes WHERE challenge = ?')
          .bind(other)
          .first(),
      ).toEqual({ count: 0 });
    });

    it('lets only one of two concurrent exchanges redeem a code', async () => {
      const { code } = await mobileCode();
      const before = await db
        .prepare('SELECT COUNT(*) AS count FROM sessions')
        .first<{ count: number }>();
      const results = await Promise.all([
        exchange({ code, verifier }),
        exchange({ code, verifier }),
      ]);
      expect(results.map((result) => result.status).sort()).toEqual([200, 400]);
      const after = await db
        .prepare('SELECT COUNT(*) AS count FROM sessions')
        .first<{ count: number }>();
      expect(after!.count - before!.count).toBe(1);
    });

    it('exchanges a code and verifier, without an Origin, for a bearer session', async () => {
      const { code } = await mobileCode();
      const response = await exchange({ code, verifier });
      expect(response.status).toBe(200);
      const { token, viewer } = (await response.json()) as {
        token: string;
        viewer: Record<string, unknown>;
      };
      expect(token).toMatch(/^dws_[a-f0-9]{64}$/);
      expect(viewer).toMatchObject({ username: 'new-github-handle', name: 'Custom name' });
      const session = await db
        .prepare('SELECT user_id, expires_at FROM sessions WHERE token_hash = ?')
        .bind(createHash('sha256').update(token).digest('hex'))
        .first<{ user_id: string; expires_at: string }>();
      expect(session?.user_id).toBe(viewer['id']);
      expect(Date.parse(session!.expires_at) - Date.now()).toBeGreaterThan(29 * 86400_000);

      const auth = { Authorization: `Bearer ${token}` };
      const bootstrap = await runtime.dispatchFetch(`${origin}/api/bootstrap`, { headers: auth });
      expect(bootstrap.status).toBe(200);
      expect(((await bootstrap.json()) as { viewer: unknown }).viewer).toEqual(viewer);
      const feed = await runtime.dispatchFetch(`${origin}/api/feed?scope=following`, {
        headers: auth,
      });
      expect(feed.status).toBe(200);

      const reused = await exchange({ code, verifier });
      expect(reused.status).toBe(400);
      expect(await reused.json()).toEqual({ error: 'Sign-in expired. Please try again.' });
    });

    it('rejects a wrong verifier and burns the code', async () => {
      const { code } = await mobileCode();
      const wrong = await exchange({ code, verifier: `${verifier}x` });
      expect(wrong.status).toBe(400);
      expect(await wrong.json()).toEqual({ error: 'Sign-in expired. Please try again.' });
      expect((await exchange({ code, verifier })).status).toBe(400);
      expect((await exchange({ code, verifier: 'too-short' })).status).toBe(400);
    });

    it('rejects an expired code', async () => {
      const code = 'a'.repeat(64);
      await db
        .prepare(
          "INSERT INTO mobile_auth_codes (code_hash, challenge, provider, subject, expires_at) SELECT ?, ?, 'github', id, ? FROM users",
        )
        .bind(
          createHash('sha256').update(code).digest('hex'),
          challenge,
          new Date(Date.now() - 1000).toISOString(),
        )
        .run();
      expect((await exchange({ code, verifier })).status).toBe(400);
      expect(
        await db
          .prepare('SELECT COUNT(*) AS count FROM mobile_auth_codes WHERE expires_at <= ?')
          .bind(new Date().toISOString())
          .first(),
      ).toEqual({ count: 0 });
    });

    it('creates an AT Protocol session for an AT Protocol code', async () => {
      const did = 'did:plc:mobilerunner';
      await db
        .prepare(
          "INSERT INTO atproto_accounts (did, handle, name, avatar, bio, sports, updated_at) VALUES (?, 'mobile.example', 'Mobile Runner', '', '', '[]', ?)",
        )
        .bind(did, new Date().toISOString())
        .run();
      const code = 'b'.repeat(64);
      await db
        .prepare(
          "INSERT INTO mobile_auth_codes (code_hash, challenge, provider, subject, expires_at) VALUES (?, ?, 'atproto', ?, ?)",
        )
        .bind(
          createHash('sha256').update(code).digest('hex'),
          challenge,
          did,
          new Date(Date.now() + 60_000).toISOString(),
        )
        .run();
      const response = await exchange({ code, verifier });
      expect(response.status).toBe(200);
      const { token, viewer } = (await response.json()) as {
        token: string;
        viewer: Record<string, unknown>;
      };
      expect(viewer).toMatchObject({ id: did, username: 'mobile.example', provider: 'atproto' });
      expect(
        await db
          .prepare('SELECT did FROM atproto_sessions WHERE token_hash = ?')
          .bind(createHash('sha256').update(token).digest('hex'))
          .first(),
      ).toEqual({ did });
    });

    it('keeps the Origin check for other unauthenticated POSTs', async () => {
      const logout = await runtime.dispatchFetch(`${origin}/api/logout`, { method: 'POST' });
      expect(logout.status).toBe(403);
      const unknown = await runtime.dispatchFetch(`${origin}/api/mobile/other`, {
        method: 'POST',
      });
      expect(unknown.status).toBe(403);
    });

    it('rejects unknown bearer sessions and logs a bearer session out', async () => {
      const unknown = await runtime.dispatchFetch(`${origin}/api/bootstrap`, {
        headers: { Authorization: `Bearer dws_${'c'.repeat(64)}` },
      });
      expect(unknown.status).toBe(401);
      expect(await unknown.json()).toEqual({ error: 'Sign in to continue.' });

      const { code } = await mobileCode();
      const { token } = (await (await exchange({ code, verifier })).json()) as { token: string };
      const auth = { Authorization: `Bearer ${token}` };
      const logout = await runtime.dispatchFetch(`${origin}/api/logout`, {
        method: 'POST',
        headers: auth,
      });
      expect(logout.status).toBe(204);
      expect(
        (await runtime.dispatchFetch(`${origin}/api/bootstrap`, { headers: auth })).status,
      ).toBe(401);
    });

    it('leaves the browser callback unchanged when no challenge cookie is sent', async () => {
      const { state, cookie } = await begin();
      const response = await runtime.dispatchFetch(
        `${origin}/auth/github/callback?code=ok&state=${state}`,
        { headers: { Cookie: cookie }, redirect: 'manual' },
      );
      expect(response.headers.get('Location')).toBe(`${origin}/?welcome=1`);
      const cookies = response.headers.getSetCookie();
      expect(cookies).toHaveLength(2);
      expect(cookies[0]).toMatch(
        /^dwm_session=[a-f0-9]{64}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=2592000; Secure$/,
      );
      expect(cookies[1]).toBe(
        'dwm_oauth_state=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure',
      );
    });
  });
});
