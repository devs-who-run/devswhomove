import {
  SPORTS,
  type Activity,
  type AgentScope,
  type Profile,
  type Sport,
  type SportEvent,
} from '@devs-who-move/shared-models';
import {
  ACTIVITY_COLLECTION,
  ATPROTO_OAUTH_SCOPE,
  atprotoAgent,
  atprotoProfileChanges,
  AtprotoRevocationUnsupportedError,
  EVENT_COLLECTION,
  guardAtprotoAgent,
  oauthClient,
  PROFILE_COLLECTION,
  revokeSavedAtprotoSession,
} from './atproto';
import {
  OAuthResponseError,
  TokenInvalidError,
  TokenRefreshError,
  TokenRevokedError,
} from '@atproto/oauth-client';
import type { Agent } from '@atproto/api';
import { MAX_PHOTO_BYTES, sanitizeImage } from './images';
import { handleMcp } from './mcp';
import { cardSvg, cardVersion, recapCardSvg, shareMeta, websiteShareTags } from './share-card';
import { renderPng } from './share-render';
import {
  getWeeklyRecap,
  getGithubInsights,
  getCodeMovementChallenge,
  getPeriodRecap,
} from './insights';
import { deleteAccountRateLimits, enforceRateLimit } from './rate-limit';
import {
  date,
  HttpError,
  number,
  routeSegments,
  type RouteSegments,
  sport,
  text,
  visibility,
} from './validation';
import {
  boundingBox,
  distanceKm,
  likePattern,
  networkOrigin,
  queryOrigin,
  queryRadius,
  queryText,
  routeCenter,
} from './explore';
import { mappedRoutes, pruneMappedRoutes } from './osm-routes';
import {
  FILE_IMPORT_SOURCES,
  importActivities,
  importSummary,
  MAX_IMPORT_BATCH,
  type ImportSource,
} from './imports';
import {
  applyStravaWebhook,
  connectStrava,
  disconnectStrava,
  stravaAuthorizeUrl,
  stravaConfigured,
  stravaStatus,
  purgeExpiredStravaImports,
  refreshStravaHistory,
  stravaRefreshesDue,
  syncStrava,
  webhookOwner,
  type StravaEnv,
  type StravaWebhookEvent,
} from './strava';
import {
  addComment,
  clubMembers,
  createClub,
  deleteActivitySocial,
  deleteClub,
  deleteComment,
  eventClub,
  findClub,
  listClubs,
  listComments,
  profileSocial,
  setFollow,
  setKudos,
  setMembership,
  withSocial,
} from './social';

interface Env extends StravaEnv {
  STRAVA_SUBSCRIPTION_ID?: string;
  DB: D1Database;
  ASSETS: Fetcher;
  PHOTOS: R2Bucket;
  APP_URL: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  ATPROTO_OAUTH_PRIVATE_KEY?: string;
  ATPROTO_SESSION_KEY?: string;
  TEST_MUTATION_PAUSE_ACTOR?: string;
  TEST_MUTATION_CHECKPOINT_ACTOR?: string;
}

interface UserRow extends Omit<Profile, 'sports'> {
  sports: string;
}
interface Identity {
  user: Profile;
  agent: boolean;
  scopes: AgentScope[];
  provider: 'github' | 'atproto';
  atprotoAgent?: Agent;
}
const ALL_SCOPES: AgentScope[] = ['activities:read', 'activities:write', 'events:read'];
const ATPROTO_SYNC_INTERVAL_MS = 5 * 60_000;
const ACTIVITY_SELECT = `SELECT a.id, a.user_id AS userId, u.username, u.name, u.avatar,
  a.title, a.sport, a.occurred_at AS occurredAt, a.duration, a.distance, a.steps, a.notes,
  a.visibility, a.source, a.import_source AS importSource,
  CASE WHEN a.photo_key IS NULL THEN NULL
    ELSE '/api/activities/' || a.id || '/photo?v=' || substr(a.photo_key, -12) END AS photo,
  CASE WHEN a.route_json IS NULL THEN NULL ELSE a.route_visibility END AS routeVisibility
  FROM activities a JOIN users u ON u.id = a.user_id`;
const ATPROTO_ACTIVITY_SELECT = `SELECT a.uri AS id, a.did AS userId, u.handle AS username,
  u.name, u.avatar,
  json_extract(a.record_json, '$.title') AS title,
  json_extract(a.record_json, '$.sport') AS sport,
  json_extract(a.record_json, '$.occurredAt') AS occurredAt,
  json_extract(a.record_json, '$.duration') AS duration,
  json_extract(a.record_json, '$.distance') AS distance,
  json_extract(a.record_json, '$.steps') AS steps,
  json_extract(a.record_json, '$.notes') AS notes,
  'public' AS visibility, json_extract(a.record_json, '$.source') AS source,
  NULL AS importSource, NULL AS photo, NULL AS routeVisibility
  FROM atproto_activities a JOIN atproto_accounts u ON u.did = a.did`;

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

/** Hash opaque browser sessions and bearer tokens before storage or lookup. */
async function hash(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Generate a cryptographically random opaque session or token. */
function secret(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
}

/** Read one named cookie from a request without exposing unrelated cookie values. */
function cookie(request: Request, name: string): string | undefined {
  return request.headers
    .get('Cookie')
    ?.split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${name}=`))
    ?.slice(name.length + 1);
}

/** Decode one URL path segment and reject malformed percent-encoding. */
function decodedPathPart(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    throw new HttpError(400, 'Invalid URL path.');
  }
}

/** Extract a record key only when the AT URI belongs to the expected DID and collection. */
function recordKey(uri: string, did: string, collection: string): string {
  const prefix = `at://${did}/${collection}/`;
  if (!uri.startsWith(prefix)) throw new HttpError(404, 'Record not found.');
  const key = uri.slice(prefix.length);
  if (!key || key.includes('/')) throw new HttpError(404, 'Record not found.');
  return key;
}

/** Check that a PDS record URI belongs to the expected repository and collection. */
function validRecordUri(uri: string, did: string, collection: string): boolean {
  const prefix = `at://${did}/${collection}/`;
  const rkey = uri.startsWith(prefix) ? uri.slice(prefix.length) : '';
  return Boolean(rkey) && !rkey.includes('/');
}

/** Normalize public PDS profile fields before storing them in the application projection. */
function atprotoProfile(
  handle: string,
  nativeProfile: unknown,
  appProfile: unknown,
): { name: string; bio: string; sports: Sport[] } {
  const native =
    nativeProfile && typeof nativeProfile === 'object' && !Array.isArray(nativeProfile)
      ? (nativeProfile as Record<string, unknown>)
      : {};
  const app =
    appProfile && typeof appProfile === 'object' && !Array.isArray(appProfile)
      ? (appProfile as Record<string, unknown>)
      : {};
  const name =
    typeof native['displayName'] === 'string' && native['displayName'].trim()
      ? native['displayName'].trim().slice(0, 80)
      : handle.slice(0, 80);
  const bio =
    typeof native['description'] === 'string' ? native['description'].trim().slice(0, 300) : '';
  const sports = Array.isArray(app['sports'])
    ? [
        ...new Set(
          app['sports'].flatMap((value): Sport[] => {
            const valid = SPORTS.find((item) => item === value);
            return valid ? [valid] : [];
          }),
        ),
      ].slice(0, 7)
    : [];
  return { name, bio, sports };
}

/** Create an HTTP-only session cookie with the configured origin's secure policy. */
function setCookie(env: Env, name: string, value: string, age: number): string {
  return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${new URL(env.APP_URL).protocol === 'https:' ? '; Secure' : ''}`;
}

/** Parse a stored user row's JSON sports list into the API profile shape. */
function profile(row: UserRow): Profile {
  return { ...row, sports: JSON.parse(row.sports) };
}

/** Authenticate a request using a scoped bearer token or a browser session cookie. */
async function identity(request: Request, env: Env): Promise<Identity | null> {
  const authorization = request.headers.get('Authorization');
  // Any Authorization header (even empty) bypasses the Origin check, so it must never fall back to the session cookie.
  if (authorization !== null) {
    const mobile = /^Bearer (dws_[a-f0-9]{64})$/.exec(authorization);
    if (mobile) {
      const auth = await sessionIdentity(env, mobile[1]);
      if (!auth) throw new HttpError(401, 'Sign in to continue.');
      return auth;
    }
    const match = /^Bearer (dwm_[a-f0-9]{64})$/.exec(authorization);
    if (!match) throw new HttpError(401, 'Invalid agent token.');
    const token = await env.DB.prepare(
      'SELECT user_id, scopes FROM agent_tokens WHERE token_hash = ? AND expires_at > ?',
    )
      .bind(await hash(match[1]), new Date().toISOString())
      .first<{ user_id: string; scopes: string }>();
    if (token) {
      const row = await env.DB.prepare(
        'SELECT id, username, name, avatar, bio, location, sports, visibility FROM users WHERE id = ?',
      )
        .bind(token.user_id)
        .first<UserRow>();
      if (!row) throw new HttpError(401, 'Account no longer exists.');
      return {
        user: profile(row),
        agent: true,
        scopes: JSON.parse(token.scopes),
        provider: 'github',
      };
    }
    const atprotoToken = await env.DB.prepare(
      'SELECT did, scopes FROM atproto_agent_tokens WHERE token_hash = ? AND expires_at > ?',
    )
      .bind(await hash(match[1]), new Date().toISOString())
      .first<{ did: string; scopes: string }>();
    if (!atprotoToken) throw new HttpError(401, 'Agent token expired or revoked.');
    const identity = await atprotoIdentity(
      env,
      atprotoToken.did,
      true,
      JSON.parse(atprotoToken.scopes),
    );
    if (!identity) throw new HttpError(401, 'AT Protocol authorization has expired.');
    return identity;
  }
  const session = cookie(request, 'dwm_session');
  if (!session) return null;
  return sessionIdentity(env, session);
}

/** Resolve a browser cookie session or a mobile `dws_` bearer session to a full-access identity. */
async function sessionIdentity(env: Env, session: string): Promise<Identity | null> {
  const row = await env.DB.prepare(
    `SELECT u.id, u.username, u.name, u.avatar, u.bio, u.location, u.sports, u.visibility
    FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?`,
  )
    .bind(await hash(session), new Date().toISOString())
    .first<UserRow>();
  if (row) return { user: profile(row), agent: false, scopes: ALL_SCOPES, provider: 'github' };
  const atprotoSession = await env.DB.prepare(
    `SELECT did FROM atproto_sessions WHERE token_hash = ? AND expires_at > ?`,
  )
    .bind(await hash(session), new Date().toISOString())
    .first<{ did: string }>();
  return atprotoSession ? atprotoIdentity(env, atprotoSession.did, false, ALL_SCOPES) : null;
}

/** Restore an AT Protocol identity, treating removed OAuth sessions as expired authorization. */
async function atprotoIdentity(
  env: Env,
  did: string,
  agent: boolean,
  scopes: AgentScope[],
): Promise<Identity | null> {
  const row = await env.DB.prepare(
    `SELECT did AS id, handle AS username, name, avatar, bio, '' AS location,
      sports, 'public' AS visibility FROM atproto_accounts WHERE did = ?`,
  )
    .bind(did)
    .first<UserRow>();
  if (!row) throw new HttpError(401, 'AT Protocol account no longer exists.');
  const storedBefore = await env.DB.prepare(
    'SELECT 1 AS found FROM atproto_oauth_sessions WHERE did = ?',
  )
    .bind(did)
    .first();
  if (!storedBefore) {
    await env.DB.prepare('DELETE FROM atproto_sessions WHERE did = ?').bind(did).run();
    if (agent) throw new HttpError(401, 'AT Protocol authorization has expired.');
    return null;
  }
  let session;
  try {
    const client = await oauthClient(env);
    session = await client.restore(did);
  } catch (error) {
    const storedAfter = await env.DB.prepare(
      'SELECT 1 AS found FROM atproto_oauth_sessions WHERE did = ?',
    )
      .bind(did)
      .first();
    if (storedAfter)
      throw new HttpError(503, 'AT Protocol authorization is temporarily unavailable.');
    await env.DB.prepare('DELETE FROM atproto_sessions WHERE did = ?').bind(did).run();
    const oauthError = causeOfType(error, OAuthResponseError);
    const permanentlyRejected =
      (oauthError instanceof OAuthResponseError && oauthError.error === 'invalid_grant') ||
      error instanceof TokenRefreshError ||
      error instanceof TokenRevokedError ||
      error instanceof TokenInvalidError;
    if (!permanentlyRejected)
      throw new HttpError(503, 'AT Protocol authorization is temporarily unavailable.');
    if (agent) throw new HttpError(401, 'AT Protocol authorization has expired.');
    return null;
  }
  return {
    user: { ...profile(row), provider: 'atproto' },
    agent,
    scopes,
    provider: 'atproto',
    atprotoAgent: atprotoAgent(session),
  };
}

/** Find a typed error in a nested cause chain returned by the OAuth client. */
function causeOfType<T extends Error>(
  error: unknown,
  ErrorType: new (...args: never[]) => T,
): T | undefined {
  let current = error;
  while (current instanceof Error) {
    if (current instanceof ErrorType) return current;
    current = current.cause;
  }
}

/** Enforce authentication, scope, and browser-only requirements for an endpoint. */
function requireIdentity(auth: Identity | null, scope?: AgentScope, browserOnly = false): Identity {
  if (!auth) throw new HttpError(401, 'Sign in to continue.');
  if (browserOnly && auth.agent)
    throw new HttpError(403, 'This action requires a browser session.');
  if (scope && !auth.scopes.includes(scope))
    throw new HttpError(403, `This token needs ${scope} permission.`);
  return auth;
}

/** Read a bounded request body and reject oversized payloads while streaming. */
async function readLimited(request: Request, limit: number): Promise<Uint8Array> {
  if (Number(request.headers.get('Content-Length') || 0) > limit)
    throw new HttpError(413, 'Request is too large.');
  const reader = request.body?.getReader();
  if (!reader) throw new HttpError(400, 'Request body is required.');
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > limit) {
      await reader.cancel();
      throw new HttpError(413, 'Request is too large.');
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

/** Parse a JSON object request body and return a client error for invalid input. */
async function body(request: Request, limit = 16_384): Promise<Record<string, unknown>> {
  if (!request.headers.get('Content-Type')?.includes('application/json')) {
    throw new HttpError(415, 'Use application/json.');
  }
  const bytes = await readLimited(request, limit);
  let data: unknown;
  try {
    data = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new HttpError(400, 'Request body must be valid JSON.');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data))
    throw new HttpError(400, 'Expected a JSON object.');
  return data as Record<string, unknown>;
}

/** Restrict a feed to public activities from a set of people, such as followed members or a club. */
interface Audience {
  sql: string;
  binding: string;
}

/**
 * Combine the public community feed with the signed-in GitHub user's own activities.
 * With an audience, only public activities from that audience are returned.
 */
async function activities(env: Env, userId?: string, audience?: Audience): Promise<Activity[]> {
  const github = env.DB.prepare(
    `${ACTIVITY_SELECT}
    WHERE (a.user_id = ? OR (a.visibility = 'public' AND u.visibility = 'public'))
    ${audience ? `AND a.user_id IN (${audience.sql})` : ''}
    ORDER BY a.occurred_at DESC LIMIT 100`,
  );
  const atprotoFilter = audience ? `WHERE a.did IN (${audience.sql})` : '';
  const [githubResult, atproto] = await Promise.all([
    (audience ? github.bind('', audience.binding) : github.bind(userId || '')).all<Activity>(),
    env.DB.prepare(
      `${ATPROTO_ACTIVITY_SELECT}
      ${atprotoFilter}
      ORDER BY json_extract(a.record_json, '$.occurredAt') DESC LIMIT 100`,
    )
      .bind(...(audience ? [audience.binding] : []))
      .all<Activity>(),
  ]);
  return [...githubResult.results, ...atproto.results]
    .sort((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt))
    .slice(0, 100);
}

/** Return indexed activities owned by one AT Protocol DID. */
async function atprotoActivitiesByDid(
  env: Env,
  did: string,
  recentOnly = false,
): Promise<Activity[]> {
  const result = await env.DB.prepare(
    `${ATPROTO_ACTIVITY_SELECT}
    WHERE a.did = ? ORDER BY json_extract(a.record_json, '$.occurredAt') DESC${recentOnly ? ' LIMIT 100' : ''}`,
  )
    .bind(did)
    .all<Activity>();
  return result.results;
}

const ROUTE_SELECT = ACTIVITY_SELECT.replace(
  /\s+FROM activities a/,
  ', a.route_json AS route, a.route_lat AS routeLat, a.route_lng AS routeLng FROM activities a',
);

/**
 * Public routes near a coarse location, with upcoming events and public people that match a
 * place name. Without a location in the query, Cloudflare's approximate IP location is used.
 */
async function explore(request: Request, env: Env, params: URLSearchParams, viewerId: string) {
  const requested = queryOrigin(params);
  const network = requested ? null : networkOrigin(request);
  const origin = requested ?? network;
  const radius = queryRadius(params);
  const query = queryText(params);
  const rawSport = params.get('sport');
  const chosen = rawSport && rawSport !== 'All' ? sport(rawSport) : null;
  let routes: (Activity & { distanceKm: number; segments: RouteSegments })[] = [];
  if (origin) {
    const box = boundingBox(origin, radius);
    const lngFilter = box.lngRanges.map(() => 'a.route_lng BETWEEN ? AND ?').join(' OR ');
    // Order candidates by an equirectangular distance (longitude wrapped at the antimeridian)
    // so the LIMIT keeps the nearest routes; the exact great-circle check runs below.
    const lngScale = Math.cos((origin.lat * Math.PI) / 180);
    const result = await env.DB.prepare(
      `${ROUTE_SELECT}
      WHERE a.route_json IS NOT NULL AND a.route_visibility = 'public'
        AND a.visibility = 'public' AND u.visibility = 'public'
        AND a.route_lat BETWEEN ? AND ? AND (${lngFilter})
        ${chosen ? 'AND a.sport = ?' : ''}
      ORDER BY (a.route_lat - ?) * (a.route_lat - ?) +
        (min(abs(a.route_lng - ?), 360 - abs(a.route_lng - ?)) * ?) *
        (min(abs(a.route_lng - ?), 360 - abs(a.route_lng - ?)) * ?)
      LIMIT 200`,
    )
      .bind(
        box.minLat,
        box.maxLat,
        ...box.lngRanges.flat(),
        ...(chosen ? [chosen] : []),
        origin.lat,
        origin.lat,
        origin.lng,
        origin.lng,
        lngScale,
        origin.lng,
        origin.lng,
        lngScale,
      )
      .all<Activity & { route: string; routeLat: number; routeLng: number }>();
    routes = result.results
      .map(({ route, routeLat, routeLng, ...activity }) => ({
        ...activity,
        distanceKm: Math.round(distanceKm(origin, { lat: routeLat, lng: routeLng }) * 10) / 10,
        segments: JSON.parse(route) as RouteSegments,
      }))
      .filter((item) => item.distanceKm <= radius)
      .sort((a, b) => a.distanceKm - b.distanceKm)
      .slice(0, 24);
  }

  const place = query || network?.label?.split(',')[0] || '';
  const upcoming = (
    await events(env, viewerId || undefined, undefined, { sport: chosen, query })
  ).slice(0, 24);

  let people: Pick<Profile, 'id' | 'username' | 'name' | 'avatar' | 'location' | 'sports'>[] = [];
  if (place) {
    const rows = await env.DB.prepare(
      `SELECT id, username, name, avatar, location, sports FROM users
      WHERE visibility = 'public' AND id != ?
        AND (location LIKE ? ESCAPE '\\'${query ? " OR name LIKE ? ESCAPE '\\'" : ''})
        ${chosen ? 'AND EXISTS (SELECT 1 FROM json_each(users.sports) WHERE value = ?)' : ''}
      ORDER BY name LIMIT 24`,
    )
      .bind(
        viewerId,
        likePattern(place),
        ...(query ? [likePattern(query)] : []),
        ...(chosen ? [chosen] : []),
      )
      .all<Omit<UserRow, 'bio' | 'visibility'>>();
    people = rows.results.map((row) => ({ ...row, sports: JSON.parse(row.sports) }));
  }

  return {
    origin: origin
      ? {
          lat: origin.lat,
          lng: origin.lng,
          label: network?.label ?? null,
          source: requested ? 'device' : 'network',
        }
      : null,
    radius,
    query,
    place,
    routes,
    events: upcoming,
    people,
  };
}

/** Return one activity the viewer may see: their own, or public on a public profile. */
async function visibleActivity(env: Env, id: string, viewerId: string): Promise<Activity | null> {
  if (id.startsWith('at://'))
    return env.DB.prepare(`${ATPROTO_ACTIVITY_SELECT} WHERE a.uri = ?`).bind(id).first<Activity>();
  return env.DB.prepare(
    `${ACTIVITY_SELECT} WHERE a.id = ?
    AND (a.user_id = ? OR (a.visibility = 'public' AND u.visibility = 'public'))`,
  )
    .bind(id, viewerId)
    .first<Activity>();
}

/** Return an activity only if anyone may see it. Share cards and link previews never use the viewer. */
async function publicActivity(env: Env, id: string): Promise<Activity | null> {
  const activity = await visibleActivity(env, id, '');
  return activity?.visibility === 'public' ? activity : null;
}

/** Refresh cached HTML rather than pairing a new CSP nonce with old injected scripts. */
async function assetResponse(request: Request, env: Env): Promise<Response> {
  const response = await env.ASSETS.fetch(request);
  if (response.status !== 304) return response;
  const headers = new Headers(request.headers);
  headers.delete('If-None-Match');
  headers.delete('If-Modified-Since');
  const fresh = await env.ASSETS.fetch(new Request(request, { headers }));
  if (!fresh.ok || fresh.headers.get('Content-Type')?.includes('text/html')) return fresh;
  await fresh.body?.cancel();
  return response;
}

/** Add the default brand image to SPA pages without affecting activity-specific previews. */
async function appPage(request: Request, env: Env): Promise<Response> {
  const page = await assetResponse(request, env);
  if (!page.ok || !page.headers.get('Content-Type')?.includes('text/html')) return page;
  const tags = websiteShareTags(new URL(env.APP_URL).origin, new URL(request.url).pathname);
  return new HTMLRewriter()
    .on('head', {
      element(element) {
        element.append(tags, { html: true });
      },
    })
    .transform(page);
}

/** Serve the SPA for a shared activity, with OpenGraph tags when the activity is public. */
async function activityPage(request: Request, env: Env, rawId: string): Promise<Response> {
  const page = await assetResponse(request, env);
  let id: string;
  try {
    id = decodeURIComponent(rawId);
  } catch {
    return page;
  }
  if (!page.ok || !page.headers.get('Content-Type')?.includes('text/html')) return page;
  const activity = await publicActivity(env, id);
  const headers = new Headers(page.headers);
  headers.set('Cache-Control', 'no-cache');
  const response = new Response(page.body, { status: page.status, headers });
  if (!activity) return response;
  const origin = new URL(env.APP_URL).origin;
  const meta = shareMeta(activity, origin, await cardVersion(activity));
  return new HTMLRewriter()
    .on('title', {
      element(element) {
        element.setInnerContent(meta.title);
      },
    })
    .on('meta[name="description"]', {
      element(element) {
        element.setAttribute('content', meta.description);
      },
    })
    .on('head', {
      element(element) {
        element.append(meta.tags, { html: true });
      },
    })
    .transform(response);
}

/** Render a public activity's 1200x630 PNG share card, cached by content version. */
async function activityCard(env: Env, id: string): Promise<Response> {
  const activity = await publicActivity(env, id);
  if (!activity) throw new HttpError(404, 'Activity not found.');
  const version = await cardVersion(activity);
  const cacheKey = new Request(
    `${new URL(env.APP_URL).origin}/__cards/${encodeURIComponent(id)}/${version}.png`,
  );
  const cache = typeof caches === 'undefined' ? undefined : caches.default;
  const cached = await cache?.match(cacheKey);
  if (cached) return cached;
  const png = await renderPng(cardSvg(activity, new URL(env.APP_URL).host));
  const response = new Response(png, {
    headers: {
      'Content-Type': 'image/png',
      'Content-Length': String(png.byteLength),
      'Cache-Control': 'public, max-age=600',
      'Content-Disposition': 'inline; filename="devs-who-move-activity.png"',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Access-Control-Allow-Origin': '*',
    },
  });
  await cache?.put(cacheKey, response.clone());
  return response;
}

/** Return activities visible on a GitHub profile or all public activities for a DID. */
async function profileActivities(
  env: Env,
  profileId: string,
  viewerId: string,
): Promise<Activity[]> {
  if (profileId.startsWith('did:')) return atprotoActivitiesByDid(env, profileId);
  const result = await env.DB.prepare(
    `${ACTIVITY_SELECT} WHERE a.user_id = ?
    AND (a.visibility = 'public' OR a.user_id = ?) ORDER BY a.occurred_at DESC`,
  )
    .bind(profileId, viewerId)
    .all<Activity>();
  return result.results;
}

/** Combine upcoming GitHub and AT Protocol events without exposing attendee identities. */
async function events(
  env: Env,
  userId?: string,
  clubId?: string,
  filter: { sport?: Sport | null; query?: string } = {},
): Promise<SportEvent[]> {
  // Sport and place filters run in SQL so the limits below apply to matching events only.
  const filterSql =
    (filter.sport ? ' AND e.sport = ?' : '') +
    (filter.query ? " AND (e.location LIKE ? ESCAPE '\\' OR e.title LIKE ? ESCAPE '\\')" : '');
  const filterBindings = [
    ...(filter.sport ? [filter.sport] : []),
    ...(filter.query ? [likePattern(filter.query), likePattern(filter.query)] : []),
  ];
  const [github, atproto] = await Promise.all([
    env.DB.prepare(
      `SELECT e.id, e.host_id AS hostId, u.name AS hostName,
    e.title, e.sport, e.starts_at AS startsAt, e.location, e.description, e.level, e.capacity,
    e.conference_name AS conferenceName, e.conference_url AS conferenceUrl,
    e.club_id AS clubId, c.name AS clubName, c.slug AS clubSlug,
    (SELECT COUNT(*) FROM event_attendees WHERE event_id = e.id) +
    (SELECT COUNT(*) FROM atproto_external_event_attendees WHERE event_id = e.id) AS attendees,
    EXISTS(SELECT 1 FROM event_attendees WHERE event_id = e.id AND user_id = ?) OR
    EXISTS(SELECT 1 FROM atproto_external_event_attendees
      WHERE event_id = e.id AND attendee_id = ?) AS joined
    FROM events e JOIN users u ON u.id = e.host_id LEFT JOIN clubs c ON c.id = e.club_id
    WHERE e.cancelled = 0 AND e.starts_at > ?${clubId ? ' AND e.club_id = ?' : ''}${filterSql}
    ORDER BY e.starts_at LIMIT 100`,
    )
      .bind(
        userId || '',
        userId ? `${userId.startsWith('did:') ? 'atproto' : 'github'}:${userId}` : '',
        new Date().toISOString(),
        ...(clubId ? [clubId] : []),
        ...filterBindings,
      )
      .all<SportEvent>(),
    env.DB.prepare(
      `SELECT e.uri AS id, e.did AS hostId, u.name AS hostName, e.title, e.sport,
        e.starts_at AS startsAt, e.location, e.description, e.level, e.capacity,
        e.conference_name AS conferenceName, e.conference_url AS conferenceUrl,
        e.club_id AS clubId, c.name AS clubName, c.slug AS clubSlug,
        (SELECT COUNT(*) FROM atproto_event_attendees WHERE event_uri = e.uri) AS attendees,
        EXISTS(SELECT 1 FROM atproto_event_attendees
          WHERE event_uri = e.uri AND attendee_id = ?) AS joined
      FROM atproto_events e JOIN atproto_accounts u ON u.did = e.did
      LEFT JOIN clubs c ON c.id = e.club_id
      WHERE e.starts_at > ?${clubId ? ' AND e.club_id = ?' : ''}${filterSql}
      ORDER BY e.starts_at LIMIT 100`,
    )
      .bind(
        userId ? `${userId.startsWith('did:') ? 'atproto' : 'github'}:${userId}` : '',
        new Date().toISOString(),
        ...(clubId ? [clubId] : []),
        ...filterBindings,
      )
      .all<SportEvent>(),
  ]);
  return [...github.results, ...atproto.results]
    .map((event) => ({ ...event, joined: Boolean(event.joined) }))
    .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt))
    .slice(0, 100);
}

/** Validate an optional whole-number step count; only walking activities keep one. */
function steps(value: unknown, activitySport: Sport): number | null {
  if (value == null) return null;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 1_000_000)
    throw new HttpError(400, 'Step count must be a whole number between 0 and 1000000.');
  return activitySport === 'Walking' ? value : null;
}

/** Build the public activity lexicon record for a validated application activity. */
function activityRecord(row: Record<string, unknown>, source: 'web' | 'agent') {
  return {
    $type: ACTIVITY_COLLECTION,
    title: row['title'],
    sport: row['sport'],
    occurredAt: row['occurredAt'],
    duration: row['duration'],
    ...(row['distance'] == null ? {} : { distance: row['distance'] }),
    ...(row['steps'] == null ? {} : { steps: row['steps'] }),
    notes: row['notes'],
    source,
  };
}

/** Build the public event lexicon record from validated event fields. */
function eventRecord(fields: ReturnType<typeof eventFields>) {
  const [
    title,
    eventSport,
    startsAt,
    location,
    description,
    level,
    capacity,
    conferenceName,
    conferenceUrl,
  ] = fields;
  return {
    $type: EVENT_COLLECTION,
    title,
    sport: eventSport,
    startsAt,
    location,
    description,
    level,
    capacity,
    ...(conferenceName ? { conferenceName } : {}),
    ...(conferenceUrl ? { conferenceUrl } : {}),
  };
}

/** Publish a validated public activity to the user's PDS and index it in D1. */
async function saveAtprotoActivity(
  env: Env,
  actor: Identity,
  input: Record<string, unknown>,
): Promise<string> {
  const { user, atprotoAgent: agent } = actor;
  if (!agent) throw new HttpError(500, 'AT Protocol session is unavailable.');
  const entry = {
    title: text(input['title'], 'Title', 100),
    sport: sport(input['sport']),
    occurredAt: date(input['occurredAt'], false),
    duration: number(input['duration'], 'Duration in minutes', 1, 1440),
    distance:
      input['distance'] == null ? null : number(input['distance'], 'Distance in km', 0, 2000),
    steps: null as number | null,
    notes: text(input['notes'] ?? '', 'Notes', 2000, false),
  };
  entry.steps = steps(input['steps'], entry.sport);
  const record = activityRecord(entry, actor.agent ? 'agent' : 'web');
  const created = await agent.com.atproto.repo.createRecord({
    repo: user.id,
    collection: ACTIVITY_COLLECTION,
    record,
  });
  await env.DB.prepare(
    `INSERT INTO atproto_activities (uri, did, rkey, record_json, indexed_at)
    VALUES (?, ?, ?, ?, ?)`,
  )
    .bind(
      created.data.uri,
      user.id,
      created.data.uri.split('/').at(-1),
      JSON.stringify(record),
      new Date().toISOString(),
    )
    .run();
  return created.data.uri;
}

async function saveActivity(
  env: Env,
  actor: Identity,
  data: Record<string, unknown>,
  keyInput?: unknown,
): Promise<{ id: string; status: number }> {
  const requestedVisibility = visibility(
    data['visibility'] ?? (actor.agent || actor.provider === 'atproto' ? 'public' : 'private'),
  );
  if (actor.provider === 'atproto') {
    if (!actor.agent && requestedVisibility !== 'public')
      throw new HttpError(
        400,
        'AT Protocol activities are public; private activities are not supported.',
      );
    if (keyInput != null)
      throw new HttpError(400, 'Idempotency keys are not supported for AT Protocol activities.');
    return { id: await saveAtprotoActivity(env, actor, data), status: 201 };
  }
  const entry = {
    title: text(data['title'], 'Title', 100),
    sport: sport(data['sport']),
    occurredAt: date(data['occurredAt'], false),
    duration: number(data['duration'], 'Duration in minutes', 1, 1440),
    distance: data['distance'] == null ? null : number(data['distance'], 'Distance in km', 0, 2000),
    notes: text(data['notes'] ?? '', 'Notes', 2000, false),
    visibility: actor.agent ? 'public' : requestedVisibility,
  };
  const stepCount = steps(data['steps'], entry.sport);
  const key = keyInput == null ? null : text(keyInput, 'Idempotency key', 128);
  // Hash the step count only when present so replays from before steps existed still match.
  const payloadHash = await hash(
    JSON.stringify(stepCount === null ? entry : { ...entry, steps: stepCount }),
  );
  const id = crypto.randomUUID();
  await env.DB.prepare(
    `INSERT INTO activities
    (id, user_id, title, sport, occurred_at, duration, distance, steps, notes, visibility, source, idempotency_key, payload_hash)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(user_id, idempotency_key) DO NOTHING`,
  )
    .bind(
      id,
      actor.user.id,
      entry.title,
      entry.sport,
      entry.occurredAt,
      entry.duration,
      entry.distance,
      stepCount,
      entry.notes,
      entry.visibility,
      actor.agent ? 'agent' : 'web',
      key,
      payloadHash,
    )
    .run();
  if (key) {
    const existing = await env.DB.prepare(
      'SELECT id, payload_hash FROM activities WHERE user_id = ? AND idempotency_key = ?',
    )
      .bind(actor.user.id, key)
      .first<{ id: string; payload_hash: string }>();
    if (!existing || existing.payload_hash !== payloadHash)
      throw new HttpError(409, 'Idempotency key was already used with a different activity.');
    return { id: existing.id, status: existing.id === id ? 201 : 200 };
  }
  return { id, status: 201 };
}

/** The fields `PATCH /api/activities/:id` can change on a GitHub account's activity. */
const EDITABLE_ACTIVITY_FIELDS = [
  'title',
  'sport',
  'occurredAt',
  'duration',
  'distance',
  'steps',
  'notes',
] as const;

/**
 * Validate an activity edit: its visibility, its details, or both. Only the fields sent change.
 * Strava imports are refreshed from Strava, so only their visibility can change here.
 */
async function activityChanges(
  env: Env,
  userId: string,
  activityId: string,
  data: Record<string, unknown>,
): Promise<{ columns: string[]; values: unknown[]; readSport: Sport | null }> {
  const columns: string[] = [];
  const values: unknown[] = [];
  const editsDetails = EDITABLE_ACTIVITY_FIELDS.some((field) => field in data);
  if (!editsDetails && !('visibility' in data))
    throw new HttpError(400, 'Send the activity fields to change.');
  if ('visibility' in data) {
    const nextVisibility = visibility(data['visibility']);
    await assertNotStravaPublish(env, userId, [activityId], nextVisibility);
    columns.push('visibility');
    values.push(nextVisibility);
  }
  if (!editsDetails) return { columns, values, readSport: null };

  const current = await env.DB.prepare(
    'SELECT sport, steps, import_source AS importSource FROM activities WHERE id = ? AND user_id = ?',
  )
    .bind(activityId, userId)
    .first<{ sport: Sport; steps: number | null; importSource: string | null }>();
  if (!current) throw new HttpError(404, 'Activity not found.');
  if (current.importSource === 'strava')
    throw new HttpError(400, 'Activities imported from Strava are updated from Strava.');

  const set = (column: string, value: unknown) => {
    columns.push(column);
    values.push(value);
  };
  const nextSport = 'sport' in data ? sport(data['sport']) : current.sport;
  if ('title' in data) set('title', text(data['title'], 'Title', 100));
  if ('sport' in data) set('sport', nextSport);
  if ('occurredAt' in data) set('occurred_at', date(data['occurredAt'], false));
  if ('duration' in data)
    set('duration', number(data['duration'], 'Duration in minutes', 1, 1440));
  if ('distance' in data)
    set(
      'distance',
      data['distance'] == null ? null : number(data['distance'], 'Distance in km', 0, 2000),
    );
  if ('notes' in data) set('notes', text(data['notes'] ?? '', 'Notes', 2000, false));
  // Steps belong to walks: a change of sport away from walking drops them.
  if ('steps' in data || 'sport' in data)
    set('steps', steps('steps' in data ? data['steps'] : current.steps, nextSport));
  return { columns, values, readSport: current.sport };
}

const STRAVA_PRIVATE_MESSAGE =
  'Strava’s API terms only allow showing Strava data to the athlete who owns it, so activities imported from Strava stay private.';

/** Reject publishing activities that were imported through the Strava API. */
async function assertNotStravaPublish(
  env: Env,
  userId: string,
  ids: string[],
  nextVisibility: string,
): Promise<void> {
  if (nextVisibility !== 'public' || !ids.length) return;
  const placeholders = ids.map(() => '?').join(', ');
  const strava = await env.DB.prepare(
    `SELECT 1 AS found FROM activities WHERE user_id = ? AND import_source = 'strava'
    AND id IN (${placeholders}) LIMIT 1`,
  )
    .bind(userId, ...ids)
    .first();
  if (strava) throw new HttpError(400, STRAVA_PRIVATE_MESSAGE);
}

/** Delete a GitHub account's activity with its social data, queueing its photo for removal. */
async function deleteGithubActivity(
  env: Env,
  userId: string,
  activityId: string,
): Promise<boolean> {
  try {
    const owned = await env.DB.prepare(
      'SELECT 1 AS found FROM activities WHERE id = ? AND user_id = ?',
    )
      .bind(activityId, userId)
      .first();
    if (!owned) return false;
    // The photo key is queued in the same transaction as the delete, so it survives R2 failures.
    const [, , deleted] = await env.DB.batch([
      env.DB.prepare(
        `INSERT OR IGNORE INTO photo_deletions (key, queued_at, actor_id)
      SELECT photo_key, ?, ? FROM activities
      WHERE id = ? AND user_id = ? AND photo_key IS NOT NULL`,
      ).bind(new Date().toISOString(), `github:${userId}`, activityId, userId),
      // Remember deleted Strava imports so the periodic re-fetch does not bring them back.
      env.DB.prepare(
        `INSERT OR IGNORE INTO strava_deleted_activities (user_id, external_id, deleted_at)
        SELECT user_id, external_id, ? FROM activities
        WHERE id = ? AND user_id = ? AND import_source = 'strava' AND external_id IS NOT NULL`,
      ).bind(new Date().toISOString(), activityId, userId),
      env.DB.prepare('DELETE FROM activities WHERE id = ? AND user_id = ?').bind(
        activityId,
        userId,
      ),
      ...deleteActivitySocial(env.DB, activityId),
    ]);
    return Boolean(deleted?.meta.changes);
  } finally {
    await purgeDeletedPhotos(env);
  }
}

/** Publish a hosted event to the host's PDS and index it for community discovery. */
async function saveAtprotoEvent(
  env: Env,
  actor: Identity,
  fields: ReturnType<typeof eventFields>,
  clubId: string | null = null,
): Promise<string> {
  const agent = actor.atprotoAgent;
  if (!agent) throw new HttpError(500, 'AT Protocol session is unavailable.');
  const record = eventRecord(fields);
  const created = await agent.com.atproto.repo.createRecord({
    repo: actor.user.id,
    collection: EVENT_COLLECTION,
    record,
  });
  const uri = created.data.uri;
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO atproto_events
    (uri, did, rkey, record_json, title, sport, starts_at, location, description, level, capacity, conference_name, conference_url, indexed_at, club_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      uri,
      actor.user.id,
      uri.split('/').at(-1),
      JSON.stringify(record),
      ...fields,
      new Date().toISOString(),
      clubId,
    ),
    env.DB.prepare(
      'INSERT INTO atproto_event_attendees (event_uri, attendee_id) VALUES (?, ?)',
    ).bind(uri, `atproto:${actor.user.id}`),
  ]);
  return uri;
}

/** Read a bounded set of pages from a PDS collection and report whether it is complete. */
async function listAtprotoRecords(
  agent: Agent,
  did: string,
  collection: string,
  maxRecords = 1000,
): Promise<{ records: { uri: string; value: unknown }[]; complete: boolean }> {
  const records: { uri: string; value: unknown }[] = [];
  let cursor: string | undefined;
  do {
    const response = await agent.com.atproto.repo.listRecords({
      repo: did,
      collection,
      limit: 100,
      ...(cursor ? { cursor } : {}),
    });
    records.push(...response.data.records.map(({ uri, value }) => ({ uri, value })));
    cursor = response.data.cursor;
    if (records.length >= maxRecords)
      return {
        records: records.slice(0, maxRecords),
        complete: !cursor && records.length <= maxRecords,
      };
  } while (cursor);
  return { records, complete: true };
}

/** Validate an external activity record before indexing it in D1. */
function atprotoActivityRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const record = value as Record<string, unknown>;
  const {
    title,
    sport: activitySport,
    occurredAt,
    duration,
    distance,
    steps: stepCount,
    notes,
    source,
  } = record;
  if (
    record['$type'] !== ACTIVITY_COLLECTION ||
    typeof title !== 'string' ||
    !title.trim() ||
    title.length > 100 ||
    typeof activitySport !== 'string' ||
    !SPORTS.includes(activitySport as Sport) ||
    typeof occurredAt !== 'string' ||
    occurredAt.length > 40 ||
    !Number.isFinite(Date.parse(occurredAt)) ||
    new Date(occurredAt).toISOString() !== occurredAt ||
    typeof duration !== 'number' ||
    !Number.isFinite(duration) ||
    duration < 1 ||
    duration > 1440 ||
    (distance != null &&
      (typeof distance !== 'number' ||
        !Number.isFinite(distance) ||
        distance < 0 ||
        distance > 2000)) ||
    (stepCount != null &&
      (typeof stepCount !== 'number' ||
        !Number.isInteger(stepCount) ||
        stepCount < 0 ||
        stepCount > 1_000_000)) ||
    typeof notes !== 'string' ||
    notes.length > 2000
  )
    return;
  return {
    $type: ACTIVITY_COLLECTION,
    title: title.trim(),
    sport: activitySport,
    occurredAt,
    duration,
    ...(distance == null ? {} : { distance }),
    ...(stepCount == null || activitySport !== 'Walking' ? {} : { steps: stepCount }),
    notes,
    source: source === 'agent' ? 'agent' : 'web',
  };
}

/** Validate an external event record before indexing it in D1. */
function atprotoEventRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const record = value as Record<string, unknown>;
  const { title, sport: eventSport, startsAt, location, description, level, capacity } = record;
  if (
    record['$type'] !== EVENT_COLLECTION ||
    typeof title !== 'string' ||
    !title.trim() ||
    title.length > 100 ||
    typeof eventSport !== 'string' ||
    !SPORTS.includes(eventSport as Sport) ||
    typeof startsAt !== 'string' ||
    startsAt.length > 40 ||
    !Number.isFinite(Date.parse(startsAt)) ||
    new Date(startsAt).toISOString() !== startsAt ||
    typeof location !== 'string' ||
    !location.trim() ||
    location.length > 150 ||
    typeof description !== 'string' ||
    description.length > 1000 ||
    typeof level !== 'string' ||
    !level.trim() ||
    level.length > 60 ||
    typeof capacity !== 'number' ||
    !Number.isInteger(capacity) ||
    capacity < 2 ||
    capacity > 200
  )
    return;
  let conferenceName: string | null;
  let conferenceUrl: string | null;
  try {
    [conferenceName, conferenceUrl] = conferenceFields(record);
  } catch {
    return;
  }
  return {
    $type: EVENT_COLLECTION,
    title: title.trim(),
    sport: eventSport,
    startsAt,
    location: location.trim(),
    description,
    level,
    capacity,
    ...(conferenceName ? { conferenceName } : {}),
    ...(conferenceUrl ? { conferenceUrl } : {}),
  };
}

/** Remove projection rows absent from a complete PDS listing, in bounded D1 batches. */
async function removeStaleAtprotoRecords(
  env: Env,
  table: 'atproto_activities' | 'atproto_events',
  did: string,
  liveUris: string[],
  startedAt: string,
): Promise<void> {
  const existing = await env.DB.prepare(`SELECT uri FROM ${table} WHERE did = ? AND indexed_at < ?`)
    .bind(did, startedAt)
    .all<{ uri: string }>();
  const live = new Set(liveUris);
  const stale = existing.results.filter(({ uri }) => !live.has(uri)).map(({ uri }) => uri);
  // Each chunk's record and social deletes share one batch, so they commit or roll back together.
  for (let offset = 0; offset < stale.length; offset += 50) {
    const batch = stale.slice(offset, offset + 50);
    await env.DB.batch([
      env.DB.prepare(
        `DELETE FROM ${table} WHERE did = ? AND uri IN (${batch.map(() => '?').join(',')})`,
      ).bind(did, ...batch),
      ...(table === 'atproto_activities' ? deleteActivitySocial(env.DB, batch) : []),
    ]);
  }
}

/** Remove queued photos from R2; failed keys stay queued for a later activity delete or cron run. */
async function purgeDeletedPhotos(env: Env, all = false): Promise<void> {
  try {
    let cursor: { queuedAt: string; key: string } | undefined;
    do {
      const queued = await env.DB.prepare(
        `SELECT key, queued_at AS queuedAt FROM photo_deletions
        WHERE next_attempt_at <= ? AND NOT EXISTS (
          SELECT 1 FROM account_mutation_reservations
          WHERE kind = 'export' AND lease_until > ?
            AND (photo_deletions.actor_id IS NULL OR actor_id = photo_deletions.actor_id)
        ) ${cursor ? 'AND (queued_at > ? OR (queued_at = ? AND key > ?))' : ''}
        ORDER BY queued_at, key LIMIT 20`,
      )
        .bind(
          new Date().toISOString(),
          new Date().toISOString(),
          ...(cursor ? [cursor.queuedAt, cursor.queuedAt, cursor.key] : []),
        )
        .all<{ key: string; queuedAt: string }>();
      if (!queued.results.length) return;
      const last = queued.results[queued.results.length - 1];
      cursor = { queuedAt: last.queuedAt, key: last.key };
      for (const { key } of queued.results) {
        try {
          await env.PHOTOS.delete(key);
          await env.DB.prepare('DELETE FROM photo_deletions WHERE key = ?').bind(key).run();
        } catch (error) {
          console.error(`Photo cleanup failed for ${key}; it will be retried.`, error);
          await env.DB.prepare('UPDATE photo_deletions SET next_attempt_at = ? WHERE key = ?')
            .bind(new Date(Date.now() + 60 * 60_000).toISOString(), key)
            .run();
        }
      }
      if (!all) return;
    } while (true);
  } catch (error) {
    console.error('Photo cleanup failed; it will be retried.', error);
  }
}

const EXPORT_PART_BYTES = 5 * 1024 * 1024;
const TEMP_EXPORT_PREFIX = 'tmp-account-exports/';
const TEMP_EXPORT_TTL_MS = 24 * 60 * 60_000;

/** Write JSON text to an R2 multipart upload with bounded memory use. */
class AccountExportWriter {
  private buffer = new Uint8Array(EXPORT_PART_BYTES);
  private used = 0;
  private readonly parts: R2UploadedPart[] = [];

  constructor(private readonly upload: R2MultipartUpload) {}

  async write(text: string): Promise<void> {
    const bytes = new TextEncoder().encode(text);
    let offset = 0;
    while (offset < bytes.length) {
      const length = Math.min(this.buffer.length - this.used, bytes.length - offset);
      this.buffer.set(bytes.subarray(offset, offset + length), this.used);
      offset += length;
      this.used += length;
      if (this.used === this.buffer.length) await this.uploadPart(this.buffer);
    }
  }

  async complete(): Promise<R2Object> {
    if (this.used) await this.uploadPart(this.buffer.subarray(0, this.used));
    return this.upload.complete(this.parts);
  }

  async abort(): Promise<void> {
    await this.upload.abort();
  }

  private async uploadPart(bytes: Uint8Array): Promise<void> {
    const part = await this.upload.uploadPart(this.parts.length + 1, bytes);
    this.parts.push(part);
    this.buffer = new Uint8Array(EXPORT_PART_BYTES);
    this.used = 0;
  }
}

/** Yield pretty-printed JSON a scalar at a time rather than serializing an entire export. */
function* prettyJson(value: unknown, depth = 0): Generator<string> {
  const indentation = '  '.repeat(depth);
  if (Array.isArray(value)) {
    if (!value.length) {
      yield '[]';
      return;
    }
    yield '[\n';
    for (let index = 0; index < value.length; index++) {
      yield `${'  '.repeat(depth + 1)}`;
      yield* prettyJson(value[index], depth + 1);
      yield index === value.length - 1 ? '\n' : ',\n';
    }
    yield `${indentation}]`;
    return;
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value).filter(([, entry]) => entry !== undefined);
    if (!entries.length) {
      yield '{}';
      return;
    }
    yield '{\n';
    let index = 0;
    for (const [key, entry] of entries) {
      yield `${'  '.repeat(depth + 1)}${JSON.stringify(key)}: `;
      yield* prettyJson(entry, depth + 1);
      yield ++index === entries.length ? '\n' : ',\n';
    }
    yield `${indentation}}`;
    return;
  }
  yield JSON.stringify(value) ?? 'null';
}

/** Encode a photo stream while retaining at most two trailing bytes between chunks. */
async function writeBase64(
  writer: AccountExportWriter,
  stream: ReadableStream<Uint8Array>,
): Promise<void> {
  const reader = stream.getReader();
  let remainder = new Uint8Array();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const bytes = new Uint8Array(remainder.length + value.length);
      bytes.set(remainder);
      bytes.set(value, remainder.length);
      const completeLength = bytes.length - (bytes.length % 3);
      for (let offset = 0; offset < completeLength; offset += 0x6000) {
        const end = Math.min(completeLength, offset + 0x6000);
        await writer.write(btoa(String.fromCharCode(...bytes.subarray(offset, end))));
      }
      remainder = bytes.slice(completeLength);
    }
    if (remainder.length) await writer.write(btoa(String.fromCharCode(...remainder)));
  } finally {
    reader.releaseLock();
  }
}

/** Stream the completed temporary export to the response and delete it when delivery ends. */
function serveTemporaryExport(
  object: R2ObjectBody,
  key: string,
  env: Env,
  ctx: ExecutionContext,
): Response {
  const reader = object.body.getReader();
  let cleanupStarted = false;
  const cleanup = () => {
    if (cleanupStarted) return;
    cleanupStarted = true;
    ctx.waitUntil(
      env.PHOTOS.delete(key).catch((error) => {
        console.error('Temporary account export cleanup failed.', error);
      }),
    );
  };
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
          cleanup();
        } else {
          controller.enqueue(value);
        }
      } catch (error) {
        controller.error(error);
        cleanup();
      }
    },
    async cancel(reason) {
      await reader.cancel(reason);
      cleanup();
    },
  });
  return new Response(body, {
    headers: {
      'Cache-Control': 'no-store',
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': 'attachment; filename="devs-who-move-account-export.json"',
      'Content-Length': String(object.size),
    },
  });
}

/** Remove completed temporary exports abandoned by disconnected clients. */
async function purgeExpiredAccountExports(env: Env): Promise<void> {
  const cutoff = Date.now() - TEMP_EXPORT_TTL_MS;
  let cursor: string | undefined;
  do {
    const page = await env.PHOTOS.list({ prefix: TEMP_EXPORT_PREFIX, limit: 1000, cursor });
    const expired = page.objects.filter((object) => object.uploaded.getTime() < cutoff);
    for (let offset = 0; offset < expired.length; offset += 1000)
      await env.PHOTOS.delete(expired.slice(offset, offset + 1000).map(({ key }) => key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
}

/** Build a complete export of the browser account's application data and attached photos. */
interface ExportQuery {
  table: string;
  where: string;
  args: string[];
  columns?: string;
}

async function* exportRows(
  db: D1Database,
  query: ExportQuery,
): AsyncGenerator<Record<string, unknown>> {
  let cursor = 0;
  for (;;) {
    const page = await db
      .prepare(
        `SELECT rowid AS __export_rowid, ${query.columns ?? '*'} FROM ${query.table}
        WHERE (${query.where}) AND rowid > ? ORDER BY rowid LIMIT 50`,
      )
      .bind(...query.args, cursor)
      .all<Record<string, unknown> & { __export_rowid: number }>();
    for (const { __export_rowid, ...row } of page.results) {
      cursor = __export_rowid;
      yield row;
    }
    if (page.results.length < 50) return;
  }
}

async function exportAccount(
  env: Env,
  identity: Identity,
  ctx: ExecutionContext,
): Promise<Response> {
  const { user } = identity;
  const actorId = user.id;
  const github = identity.provider === 'github';
  const socialWhere =
    'actor_id = ? OR activity_id IN (SELECT id FROM activities WHERE user_id = ?) OR activity_id IN (SELECT uri FROM atproto_activities WHERE did = ?)';
  const queries: Record<string, ExportQuery> = {
    activities: {
      table: github ? 'activities' : 'atproto_activities',
      where: github ? 'user_id = ?' : 'did = ?',
      args: [actorId],
    },
    hostedEvents: {
      table: github ? 'events' : 'atproto_events',
      where: github ? 'host_id = ?' : 'did = ?',
      args: [actorId],
    },
    ...(github
      ? { eventRsvps: { table: 'event_attendees', where: 'user_id = ?', args: [actorId] } }
      : {}),
    atprotoEventRsvps: {
      table: 'atproto_event_attendees',
      where: 'attendee_id = ?',
      args: [`${identity.provider}:${actorId}`],
    },
    externalEventRsvps: {
      table: 'atproto_external_event_attendees',
      where: 'attendee_id = ?',
      args: [`${identity.provider}:${actorId}`],
    },
    ownedClubs: { table: 'clubs', where: 'owner_id = ?', args: [actorId] },
    clubMemberships: { table: 'club_members', where: 'actor_id = ?', args: [actorId] },
    follows: {
      table: 'follows',
      where: 'follower_id = ? OR followee_id = ?',
      args: [actorId, actorId],
    },
    comments: { table: 'activity_comments', where: socialWhere, args: [actorId, actorId, actorId] },
    kudos: { table: 'activity_kudos', where: socialWhere, args: [actorId, actorId, actorId] },
    agentTokens: {
      table: github ? 'agent_tokens' : 'atproto_agent_tokens',
      columns: 'id, name, scopes, created_at, expires_at',
      where: github ? 'user_id = ?' : 'did = ?',
      args: [actorId],
    },
    ...(github
      ? {
          stravaConnection: {
            table: 'strava_connections',
            columns: 'athlete_id, scope, history_complete, last_synced_at, created_at',
            where: 'user_id = ?',
            args: [actorId],
          },
        }
      : {}),
  };
  const photoRows: { activityId: unknown; photoKey: string; contentType: unknown }[] = [];
  const atprotoRecords: Record<string, { uri: string; value: unknown }[]> = {};
  if (identity.provider === 'atproto') {
    if (!identity.atprotoAgent) throw new HttpError(503, 'AT Protocol session is unavailable.');
    for (const collection of [
      PROFILE_COLLECTION,
      ACTIVITY_COLLECTION,
      EVENT_COLLECTION,
      'app.bsky.actor.profile',
    ]) {
      const listed = await listAtprotoRecords(identity.atprotoAgent, actorId, collection, 10_000);
      if (!listed.complete)
        throw new HttpError(413, 'This account has too many AT Protocol records for one export.');
      atprotoRecords[collection] = listed.records;
    }
  }
  const data = {
    exportedAt: new Date().toISOString(),
    account: user,
    provider: identity.provider,
    activities: [],
    hostedEvents: [],
    eventRsvps: [],
    atprotoEventRsvps: [],
    externalEventRsvps: [],
    ownedClubs: [],
    clubMemberships: [],
    follows: [],
    comments: [],
    kudos: [],
    agentTokens: [],
    atprotoRecords,
  };
  const key = `${TEMP_EXPORT_PREFIX}${crypto.randomUUID()}.json`;
  const upload = await env.PHOTOS.createMultipartUpload(key, {
    httpMetadata: { contentType: 'application/json; charset=utf-8', cacheControl: 'no-store' },
    customMetadata: { purpose: 'account-export' },
  });
  const writer = new AccountExportWriter(upload);
  let complete = false;
  try {
    const fields: [string, unknown][] = [
      ['exportedAt', data.exportedAt],
      ['account', data.account],
      ['provider', data.provider],
      ['activities', data.activities],
      ['hostedEvents', data.hostedEvents],
      ['eventRsvps', data.eventRsvps],
      ['atprotoEventRsvps', data.atprotoEventRsvps],
      ['externalEventRsvps', data.externalEventRsvps],
      ['ownedClubs', data.ownedClubs],
      ['clubMemberships', data.clubMemberships],
      ['follows', data.follows],
      ['comments', data.comments],
      ['kudos', data.kudos],
      ['agentTokens', data.agentTokens],
      ...(github ? ([['stravaConnection', []]] as [string, unknown][]) : []),
      ['photos', []],
      ['atprotoRecords', data.atprotoRecords],
    ];
    await writer.write('{\n');
    for (let index = 0; index < fields.length; index++) {
      const [name, value] = fields[index];
      await writer.write(`  ${JSON.stringify(name)}: `);
      if (queries[name]) {
        await writer.write('[');
        let first = true;
        for await (const row of exportRows(env.DB, queries[name])) {
          await writer.write(first ? '\n    ' : ',\n    ');
          first = false;
          if (name === 'activities' && github && typeof row['photo_key'] === 'string') {
            photoRows.push({
              activityId: row['id'],
              photoKey: row['photo_key'],
              contentType: row['photo_type'],
            });
          }
          for (const chunk of prettyJson(row, 2)) await writer.write(chunk);
        }
        await writer.write(first ? ']' : '\n  ]');
      } else if (name === 'photos') {
        await writer.write(photoRows.length ? '[\n    ' : '[]');
        for (let photoIndex = 0; photoIndex < photoRows.length; photoIndex++) {
          const row = photoRows[photoIndex];
          const object = await env.PHOTOS.get(row.photoKey);
          if (!object)
            throw new HttpError(503, 'A stored photo could not be read; retry the export shortly.');
          if (photoIndex) await writer.write(',\n    ');
          await writer.write(
            `{\n      "activityId": ${JSON.stringify(row.activityId)},\n      "contentType": ${JSON.stringify(row.contentType)},\n      "dataBase64": "`,
          );
          await writeBase64(writer, object.body);
          await writer.write('"\n    }');
        }
        if (photoRows.length) await writer.write('\n  ]');
      } else {
        for (const chunk of prettyJson(value, 1)) await writer.write(chunk);
      }
      await writer.write(index === fields.length - 1 ? '\n' : ',\n');
    }
    await writer.write('}');
    await writer.complete();
    complete = true;
    const object = await env.PHOTOS.get(key);
    if (!object) throw new HttpError(500, 'Could not read the completed account export.');
    return serveTemporaryExport(object, key, env, ctx);
  } catch (error) {
    if (complete) await env.PHOTOS.delete(key);
    else await writer.abort().catch(() => undefined);
    throw error;
  }
}

const MUTATION_LEASE_MS = 30 * 60_000;
const DELETION_LEASE_MS = 30 * 60_000;

interface AccountMutationReservation {
  assertActive: () => Promise<void>;
  assertNotLost: () => void;
  release: () => Promise<void>;
  signal: AbortSignal;
}

/** Atomically reserve an account mutation unless deletion has already started. */
async function beginAccountMutation(
  env: Env,
  db: D1Database,
  identity: Identity,
  kind: 'mutation' | 'export' = 'mutation',
): Promise<AccountMutationReservation> {
  const table = identity.provider === 'github' ? 'users' : 'atproto_accounts';
  const column = identity.provider === 'github' ? 'id' : 'did';
  const actorId = `${identity.provider}:${identity.user.id}`;
  await db
    .prepare(
      `INSERT OR IGNORE INTO account_mutation_locks (actor_id)
      SELECT ? WHERE EXISTS (SELECT 1 FROM ${table} WHERE ${column} = ?)`,
    )
    .bind(actorId, identity.user.id)
    .run();
  const id = crypto.randomUUID();
  const leaseUntil = new Date(Date.now() + MUTATION_LEASE_MS).toISOString();
  const reserved = await db
    .prepare(
      `INSERT INTO account_mutation_reservations (id, actor_id, generation, lease_until, kind)
      SELECT ?, actor_id, generation, ?, ? FROM account_mutation_locks
      WHERE actor_id = ? AND deleting = 0 AND EXISTS (SELECT 1 FROM ${table} WHERE ${column} = ?)`,
    )
    .bind(id, leaseUntil, kind, actorId, identity.user.id)
    .run();
  if (!reserved.meta.changes) throw new HttpError(409, 'Account deletion is in progress.');
  let released = false;
  let lost = false;
  const abortController = new AbortController();
  const assertActive = async () => {
    if (released || lost)
      throw new HttpError(409, 'Account mutation reservation is no longer active.');
    try {
      const result = await db
        .prepare(
          `UPDATE account_mutation_reservations SET lease_until = ? WHERE id = ?
          AND lease_until > ? AND EXISTS (
            SELECT 1 FROM account_mutation_locks
            WHERE actor_id = ?
          )`,
        )
        .bind(
          new Date(Date.now() + MUTATION_LEASE_MS).toISOString(),
          id,
          new Date().toISOString(),
          actorId,
        )
        .run();
      if (result.meta.changes) return;
      lost = true;
      abortController.abort();
      throw new HttpError(409, 'Account mutation reservation is no longer active.');
    } catch (error) {
      if (!lost) {
        lost = true;
        abortController.abort();
      }
      throw error;
    }
  };
  const renew = async () => {
    if (released || lost) return;
    await assertActive();
  };
  const timer = setInterval(
    () => {
      void renew().catch((error) => {
        console.error(
          'Account mutation reservation was lost; the mutation has been stopped.',
          error,
        );
      });
    },
    Math.floor(MUTATION_LEASE_MS / 3),
  );
  if (env.TEST_MUTATION_CHECKPOINT_ACTOR === identity.user.id && kind === 'mutation') {
    while (
      await db.prepare('SELECT 1 FROM account_mutation_reservations WHERE id = ?').bind(id).first()
    )
      await new Promise((resolve) => setTimeout(resolve, 1));
  } else if (env.TEST_MUTATION_PAUSE_ACTOR === identity.user.id) {
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return {
    assertActive,
    assertNotLost: () => {
      if (released || lost)
        throw new HttpError(409, 'Account mutation reservation is no longer active.');
    },
    signal: abortController.signal,
    release: async () => {
      if (released) return;
      released = true;
      clearInterval(timer);
      await db.prepare('DELETE FROM account_mutation_reservations WHERE id = ?').bind(id).run();
    },
  };
}

const unguardedDatabases = new WeakMap<D1Database, D1Database>();

function unguardedDatabase(db: D1Database): D1Database {
  return unguardedDatabases.get(db) ?? db;
}

/** Guard D1 operations so a request cannot continue after its lease is lost. */
function guardMutationDatabase(db: D1Database, assertNotLost: () => void): D1Database {
  const unwrapped = new WeakMap<D1PreparedStatement, D1PreparedStatement>();
  const wrapStatement = (statement: D1PreparedStatement): D1PreparedStatement => {
    const wrapped = new Proxy(statement, {
      get(target, property, receiver) {
        const value: unknown = Reflect.get(target, property, receiver);
        if (property === 'bind' && typeof value === 'function')
          return (...values: unknown[]) =>
            wrapStatement(Reflect.apply(value, target, values) as D1PreparedStatement);
        if (
          ['all', 'first', 'raw', 'run'].includes(String(property)) &&
          typeof value === 'function'
        )
          return (...args: unknown[]) =>
            Promise.resolve().then(() => {
              assertNotLost();
              return Reflect.apply(value, target, args);
            });
        return value;
      },
    });
    unwrapped.set(wrapped, statement);
    return wrapped;
  };

  const guarded = new Proxy(db, {
    get(target, property, receiver) {
      const value: unknown = Reflect.get(target, property, receiver);
      if (property === 'prepare' && typeof value === 'function')
        return (query: string) => wrapStatement(Reflect.apply(value, target, [query]));
      if (property === 'batch' && typeof value === 'function')
        return (statements: D1PreparedStatement[]) =>
          Promise.resolve().then(() => {
            assertNotLost();
            return Reflect.apply(value, target, [
              statements.map((statement) => unwrapped.get(statement) ?? statement),
            ]);
          });
      if (property === 'exec' && typeof value === 'function')
        return (...args: unknown[]) =>
          Promise.resolve().then(() => {
            assertNotLost();
            return Reflect.apply(value, target, args);
          });
      return value;
    },
  });
  unguardedDatabases.set(guarded, db);
  return guarded;
}

/** Close the account to new writes before waiting for writes already in flight. */
async function startAccountDeletion(
  db: D1Database,
  identity: Identity,
): Promise<{ actorId: string; attemptId: string }> {
  const table = identity.provider === 'github' ? 'users' : 'atproto_accounts';
  const column = identity.provider === 'github' ? 'id' : 'did';
  const actorId = `${identity.provider}:${identity.user.id}`;
  await db
    .prepare(
      `INSERT OR IGNORE INTO account_mutation_locks (actor_id)
      SELECT ? WHERE EXISTS (SELECT 1 FROM ${table} WHERE ${column} = ?)`,
    )
    .bind(actorId, identity.user.id)
    .run();
  const now = new Date().toISOString();
  const attemptId = crypto.randomUUID();
  const result = await db
    .prepare(
      `UPDATE account_mutation_locks SET deleting = 1, deletion_attempt_id = ?,
        deletion_lease_until = ?, generation = generation + 1
      WHERE actor_id = ? AND EXISTS (SELECT 1 FROM ${table} WHERE ${column} = ?)
      AND (deleting = 0 OR deletion_lease_until < ?)`,
    )
    .bind(
      attemptId,
      new Date(Date.now() + DELETION_LEASE_MS).toISOString(),
      actorId,
      identity.user.id,
      now,
    )
    .run();
  if (!result.meta.changes) {
    const existing = await db
      .prepare('SELECT deleting FROM account_mutation_locks WHERE actor_id = ?')
      .bind(actorId)
      .first<{ deleting: number }>();
    throw new HttpError(
      existing?.deleting ? 409 : 404,
      existing?.deleting ? 'Account deletion is already in progress.' : 'Account no longer exists.',
    );
  }
  const ownsAttempt = async () =>
    db
      .prepare(
        'SELECT 1 FROM account_mutation_locks WHERE actor_id = ? AND deleting = 1 AND deletion_attempt_id = ?',
      )
      .bind(actorId, attemptId)
      .first();
  try {
    for (let attempt = 0; attempt < 120; attempt++) {
      if (!(await ownsAttempt()))
        throw new HttpError(409, 'Account deletion attempt was superseded.');
      const row = await db
        .prepare(
          'SELECT COUNT(*) AS activeWrites FROM account_mutation_reservations WHERE actor_id = ? AND lease_until > ?',
        )
        .bind(actorId, new Date().toISOString())
        .first<{ activeWrites: number }>();
      await db
        .prepare(
          'DELETE FROM account_mutation_reservations WHERE actor_id = ? AND lease_until <= ?',
        )
        .bind(actorId, new Date().toISOString())
        .run();
      if (!row || row.activeWrites === 0) return { actorId, attemptId };
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new HttpError(503, 'Account writes are still finishing. Retry deletion shortly.');
  } catch (error) {
    await clearUnstartedDeletionAttempt(db, { actorId, attemptId });
    throw error;
  }
}

/** Retry remote AT Protocol revocation from the durable job committed with account deletion. */
async function retryAtprotoDeletion(env: Env, jobId?: string): Promise<void> {
  const now = new Date();
  const nowIso = now.toISOString();
  const expireFailures = () =>
    env.DB.prepare('DELETE FROM account_deletion_failures WHERE delete_after <= ?').bind(nowIso);
  const jobs = await env.DB.prepare(
    `SELECT id, actor_id AS actorId, encrypted_oauth_session AS encryptedSession,
      created_at AS createdAt
    FROM account_deletion_jobs WHERE (? IS NOT NULL AND id = ?)
      OR (? IS NULL AND next_attempt_at <= ?)
    ORDER BY next_attempt_at, created_at, id LIMIT 20`,
  )
    .bind(jobId ?? null, jobId ?? null, jobId ?? null, nowIso)
    .all<{ id: string; actorId: string; encryptedSession: string; createdAt: string }>();
  for (const job of jobs.results) {
    const failureCode =
      Date.parse(job.createdAt) + 30 * 86400_000 <= now.getTime()
        ? 'revocation_expired'
        : undefined;
    if (failureCode) {
      await env.DB.batch([
        expireFailures(),
        env.DB.prepare(
          `INSERT INTO account_deletion_failures (id, actor_id, failure_code, recorded_at, delete_after)
          VALUES (?, ?, ?, ?, ?)`,
        ).bind(
          job.id,
          job.actorId,
          failureCode,
          nowIso,
          new Date(now.getTime() + 30 * 86400_000).toISOString(),
        ),
        env.DB.prepare('DELETE FROM account_deletion_jobs WHERE id = ?').bind(job.id),
      ]);
      console.error(
        `AT Protocol revocation was not completed for deletion ${job.id}: ${failureCode}.`,
      );
      continue;
    }
    try {
      await revokeSavedAtprotoSession(env, job.actorId, job.encryptedSession);
      await env.DB.batch([
        expireFailures(),
        env.DB.prepare('DELETE FROM account_deletion_jobs WHERE id = ?').bind(job.id),
      ]);
    } catch (error) {
      if (error instanceof AtprotoRevocationUnsupportedError) {
        await env.DB.batch([
          expireFailures(),
          env.DB.prepare(
            `INSERT INTO account_deletion_failures (id, actor_id, failure_code, recorded_at, delete_after)
            VALUES (?, ?, 'revocation_unsupported', ?, ?)`,
          ).bind(
            job.id,
            job.actorId,
            nowIso,
            new Date(now.getTime() + 30 * 86400_000).toISOString(),
          ),
          env.DB.prepare('DELETE FROM account_deletion_jobs WHERE id = ?').bind(job.id),
        ]);
        console.error(
          `AT Protocol revocation was not supported for deletion ${job.id}; encrypted credentials were discarded.`,
        );
        continue;
      }
      console.error(
        `AT Protocol deletion cleanup failed for ${job.actorId}; it will be retried.`,
        error,
      );
      await env.DB.batch([
        expireFailures(),
        env.DB.prepare('UPDATE account_deletion_jobs SET next_attempt_at = ? WHERE id = ?').bind(
          new Date(Date.now() + 60 * 60_000).toISOString(),
          job.id,
        ),
      ]);
    }
  }
  if (!jobs.results.length) await expireFailures().run();
}

async function clearUnstartedDeletionAttempt(
  db: D1Database,
  attempt: { actorId: string; attemptId: string },
): Promise<void> {
  await db
    .prepare(
      `UPDATE account_mutation_locks SET deleting = 0, deletion_attempt_id = NULL,
      deletion_lease_until = NULL, generation = generation - 1
      WHERE actor_id = ? AND deleting = 1 AND deletion_attempt_id = ? AND remote_cleanup_started = 0`,
    )
    .bind(attempt.actorId, attempt.attemptId)
    .run();
}

/** Delete app-owned PDS records, then erase this account and its related application data. */
async function deleteAccount(env: Env, identity: Identity, request: Request): Promise<Response> {
  const data = await body(request);
  if (data['confirmation'] !== 'DELETE')
    throw new HttpError(400, 'Type DELETE to confirm account deletion.');
  const { user } = identity;
  const actorId = user.id;
  const mutationLockId = await startAccountDeletion(env.DB, identity);
  if (identity.provider === 'atproto') {
    try {
      const agent = identity.atprotoAgent;
      if (!agent) throw new HttpError(503, 'AT Protocol session is unavailable.');
      const records: { collection: string; rkey: string }[] = [];
      for (const collection of [PROFILE_COLLECTION, ACTIVITY_COLLECTION, EVENT_COLLECTION]) {
        const listed = await listAtprotoRecords(agent, actorId, collection, 10_000);
        if (!listed.complete)
          throw new HttpError(
            409,
            'This account has too many public records to delete in one request.',
          );
        records.push(
          ...listed.records.map(({ uri }) => ({
            collection,
            rkey: recordKey(uri, actorId, collection),
          })),
        );
      }
      for (let offset = 0; offset < records.length; offset += 100) {
        const owner = await env.DB.prepare(
          `UPDATE account_mutation_locks SET remote_cleanup_started = 1
          WHERE actor_id = ? AND deleting = 1 AND deletion_attempt_id = ?
            AND deletion_lease_until > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
        )
          .bind(mutationLockId.actorId, mutationLockId.attemptId)
          .run();
        if (!owner.meta.changes)
          throw new HttpError(409, 'Account deletion attempt was superseded.');
        await agent.com.atproto.repo.applyWrites({
          repo: actorId,
          writes: records.slice(offset, offset + 100).map(({ collection, rkey }) => ({
            $type: 'com.atproto.repo.applyWrites#delete' as const,
            collection,
            rkey,
          })),
        });
      }
    } catch (error) {
      await clearUnstartedDeletionAttempt(env.DB, mutationLockId);
      throw error;
    }
  }
  if (identity.provider === 'github') {
    try {
      await disconnectStrava(env, env.DB, actorId);
    } catch (error) {
      console.error('Strava could not be disconnected; the account is deleted anyway.', error);
    }
  }
  const rateLimitCleanup = await deleteAccountRateLimits(env.DB, actorId);
  const oauthDeletionJob =
    identity.provider === 'atproto'
      ? env.DB.prepare(
          `INSERT INTO account_deletion_jobs (id, actor_id, encrypted_oauth_session, created_at, next_attempt_at)
        SELECT ?, did, encrypted_session, ?, ? FROM atproto_oauth_sessions WHERE did = ?`,
        ).bind(
          mutationLockId.attemptId,
          new Date().toISOString(),
          new Date().toISOString(),
          actorId,
        )
      : null;
  const photoQueue =
    identity.provider === 'github'
      ? env.DB.prepare(
          `INSERT OR IGNORE INTO photo_deletions (key, queued_at, actor_id)
      SELECT photo_key, ?, ? FROM activities WHERE user_id = ? AND photo_key IS NOT NULL`,
        ).bind(new Date().toISOString(), mutationLockId.actorId, actorId)
      : null;
  const cleanup = [
    env.DB.prepare(
      `INSERT INTO account_deletion_guard (owned) VALUES (
        EXISTS(SELECT 1 FROM account_mutation_locks
          WHERE actor_id = ? AND deleting = 1 AND deletion_attempt_id = ?
            AND deletion_lease_until > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')))`,
    ).bind(mutationLockId.actorId, mutationLockId.attemptId),
    env.DB.prepare('DELETE FROM account_deletion_guard'),
    ...(photoQueue ? [photoQueue] : []),
    env.DB.prepare(
      `DELETE FROM activity_comments WHERE actor_id = ? OR activity_id IN (SELECT id FROM activities WHERE user_id = ?) OR activity_id IN (SELECT uri FROM atproto_activities WHERE did = ?)`,
    ).bind(actorId, actorId, actorId),
    env.DB.prepare(
      `DELETE FROM activity_kudos WHERE actor_id = ? OR activity_id IN (SELECT id FROM activities WHERE user_id = ?) OR activity_id IN (SELECT uri FROM atproto_activities WHERE did = ?)`,
    ).bind(actorId, actorId, actorId),
    env.DB.prepare('DELETE FROM follows WHERE follower_id = ? OR followee_id = ?').bind(
      actorId,
      actorId,
    ),
    env.DB.prepare('DELETE FROM club_members WHERE actor_id = ?').bind(actorId),
    env.DB.prepare('DELETE FROM atproto_event_attendees WHERE attendee_id IN (?, ?)').bind(
      actorId,
      `${identity.provider}:${actorId}`,
    ),
    env.DB.prepare('DELETE FROM atproto_external_event_attendees WHERE attendee_id IN (?, ?)').bind(
      actorId,
      `${identity.provider}:${actorId}`,
    ),
    env.DB.prepare('DELETE FROM clubs WHERE owner_id = ?').bind(actorId),
    ...(identity.provider === 'github'
      ? [env.DB.prepare('DELETE FROM users WHERE id = ?').bind(actorId)]
      : []),
    ...(identity.provider === 'atproto'
      ? [env.DB.prepare('DELETE FROM atproto_accounts WHERE did = ?').bind(actorId)]
      : []),
    rateLimitCleanup,
    ...(oauthDeletionJob ? [oauthDeletionJob] : []),
    ...(oauthDeletionJob
      ? [env.DB.prepare('DELETE FROM atproto_oauth_sessions WHERE did = ?').bind(actorId)]
      : []),
    env.DB.prepare(
      'DELETE FROM account_mutation_locks WHERE actor_id = ? AND deletion_attempt_id = ?',
    ).bind(mutationLockId.actorId, mutationLockId.attemptId),
  ];
  try {
    await env.DB.batch(cleanup);
  } catch (error) {
    await clearUnstartedDeletionAttempt(env.DB, mutationLockId);
    throw error;
  }
  if (identity.provider === 'atproto') {
    try {
      await retryAtprotoDeletion(env, mutationLockId.attemptId);
    } catch (error) {
      console.error(
        'AT Protocol deletion cleanup could not be started; it will be retried.',
        error,
      );
    }
  }
  if (photoQueue) await purgeDeletedPhotos(env, true);
  return new Response(null, {
    status: 204,
    headers: { 'Set-Cookie': setCookie(env, 'dwm_session', '', 0) },
  });
}

/** Refresh the bounded D1 projection from the user's PDS when its sync interval has elapsed. */
async function syncAtprotoData(env: Env, auth: Identity): Promise<void> {
  const agent = auth.atprotoAgent;
  if (!agent || auth.provider !== 'atproto') return;
  const account = await env.DB.prepare('SELECT updated_at FROM atproto_accounts WHERE did = ?')
    .bind(auth.user.id)
    .first<{ updated_at: string }>();
  if (account && Date.now() - Date.parse(account.updated_at) < ATPROTO_SYNC_INTERVAL_MS) return;
  const startedAt = new Date().toISOString();
  const [repo, profiles, profileRecords, activitiesResult, eventsResult] = await Promise.all([
    agent.com.atproto.repo.describeRepo({ repo: auth.user.id }).then((response) => response.data),
    agent.com.atproto.repo
      .listRecords({ repo: auth.user.id, collection: 'app.bsky.actor.profile', limit: 1 })
      .then((response) => response.data),
    agent.com.atproto.repo
      .listRecords({ repo: auth.user.id, collection: PROFILE_COLLECTION, limit: 10 })
      .then((response) => response.data),
    listAtprotoRecords(agent, auth.user.id, ACTIVITY_COLLECTION),
    listAtprotoRecords(agent, auth.user.id, EVENT_COLLECTION),
  ]);
  const appProfile = profileRecords.records.find((record) => record.uri.endsWith('/self'))?.value;
  const { name, bio, sports } = atprotoProfile(repo.handle, profiles.records[0]?.value, appProfile);
  auth.user = { ...auth.user, username: repo.handle, name, bio, sports };

  const validActivities = activitiesResult.records.flatMap((item) => {
    const record = atprotoActivityRecord(item.value);
    return record && validRecordUri(item.uri, auth.user.id, ACTIVITY_COLLECTION)
      ? [{ ...item, record }]
      : [];
  });
  const validEvents = eventsResult.records.flatMap((item) => {
    const record = atprotoEventRecord(item.value);
    return record && validRecordUri(item.uri, auth.user.id, EVENT_COLLECTION)
      ? [{ ...item, record }]
      : [];
  });
  const writes = [
    ...validActivities.map((item) =>
      env.DB.prepare(
        `INSERT INTO atproto_activities (uri, did, rkey, record_json, indexed_at)
        VALUES (?, ?, ?, ?, ?) ON CONFLICT(uri) DO UPDATE SET
          record_json = excluded.record_json, indexed_at = excluded.indexed_at`,
      ).bind(
        item.uri,
        auth.user.id,
        item.uri.split('/').at(-1),
        JSON.stringify(item.record),
        new Date().toISOString(),
      ),
    ),
    ...validEvents.map((item) => {
      const { record } = item;
      return env.DB.prepare(
        `INSERT INTO atproto_events
        (uri, did, rkey, record_json, title, sport, starts_at, location, description, level, capacity, conference_name, conference_url, indexed_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(uri) DO UPDATE SET record_json = excluded.record_json,
          title = excluded.title, sport = excluded.sport, starts_at = excluded.starts_at,
          location = excluded.location, description = excluded.description,
          level = excluded.level, capacity = excluded.capacity,
          conference_name = excluded.conference_name, conference_url = excluded.conference_url,
          indexed_at = excluded.indexed_at, edit_token = NULL`,
      ).bind(
        item.uri,
        auth.user.id,
        item.uri.split('/').at(-1),
        JSON.stringify(record),
        record['title'],
        record['sport'],
        record['startsAt'],
        record['location'],
        record['description'],
        record['level'],
        record['capacity'],
        record['conferenceName'] ?? null,
        record['conferenceUrl'] ?? null,
        new Date().toISOString(),
      );
    }),
  ];
  for (let offset = 0; offset < writes.length; offset += 50)
    await env.DB.batch(writes.slice(offset, offset + 50));
  if (activitiesResult.complete)
    await removeStaleAtprotoRecords(
      env,
      'atproto_activities',
      auth.user.id,
      validActivities.map((item) => item.uri),
      startedAt,
    );
  if (eventsResult.complete)
    await removeStaleAtprotoRecords(
      env,
      'atproto_events',
      auth.user.id,
      validEvents.map((item) => item.uri),
      startedAt,
    );
  await env.DB.prepare(
    `UPDATE atproto_accounts SET handle = ?, name = ?, bio = ?, sports = ?, updated_at = ?
    WHERE did = ?`,
  )
    .bind(repo.handle, name, bio, JSON.stringify(sports), new Date().toISOString(), auth.user.id)
    .run();
}

function conferenceFields(data: Record<string, unknown>): readonly [string | null, string | null] {
  const name = text(data['conferenceName'] ?? '', 'Conference name', 100, false) || null;
  const link = text(data['conferenceUrl'] ?? '', 'Conference URL', 2048, false) || null;
  if (link) {
    if (!name) throw new HttpError(400, 'Add a conference name for the conference URL.');
    let url: URL;
    try {
      url = new URL(link);
    } catch {
      throw new HttpError(400, 'Conference URL must be a safe HTTPS URL without credentials.');
    }
    if (
      !/^https:\/\/[^/?#]+/i.test(link) ||
      /^https:\/\/[^/?#]*@/i.test(link) ||
      /[\s\\\u0000-\u001f\u007f]/.test(link) ||
      url.protocol !== 'https:' ||
      !url.hostname ||
      url.username ||
      url.password
    )
      throw new HttpError(400, 'Conference URL must be a safe HTTPS URL without credentials.');
  }
  return [name, link];
}

/** Validate hosted-event input fields and enforce the supported capacity range. */
function eventFields(data: Record<string, unknown>) {
  const capacity = number(data['capacity'], 'Capacity', 2, 200);
  if (!Number.isInteger(capacity)) throw new HttpError(400, 'Capacity must be a whole number.');
  return [
    text(data['title'], 'Title', 100),
    sport(data['sport']),
    date(data['startsAt'], true),
    text(data['location'], 'Meeting area', 150),
    text(data['description'] ?? '', 'Description', 1000, false),
    text(data['level'], 'Level', 60),
    capacity,
    ...conferenceFields(data),
  ] as const;
}

/** Start or complete GitHub OAuth sign-in and create a private account session. */
async function githubAuth(request: Request, env: Env, url: URL): Promise<Response> {
  if (!env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET) {
    throw new HttpError(
      503,
      'GitHub sign-in is not configured. Add the OAuth credentials to the Worker.',
    );
  }
  const callback = `${new URL(env.APP_URL).origin}/auth/github/callback`;
  if (url.pathname === '/auth/github') {
    const challenge = mobileChallenge(url);
    const state = secret();
    const authorize = new URL('https://github.com/login/oauth/authorize');
    authorize.search = new URLSearchParams({
      client_id: env.GITHUB_CLIENT_ID,
      redirect_uri: callback,
      state,
    }).toString();
    const headers = new Headers({
      Location: authorize.toString(),
      'Set-Cookie': setCookie(env, 'dwm_oauth_state', state, 600),
    });
    // A browser sign-in must not inherit a challenge left behind by an abandoned mobile sign-in.
    if (challenge || cookie(request, MOBILE_CHALLENGE_COOKIE) !== undefined)
      headers.append('Set-Cookie', mobileChallengeCookie(env, state, challenge));
    return new Response(null, { status: 302, headers });
  }
  const challenge = mobileChallengeFor(request, 'dwm_oauth_state');
  if (challenge !== undefined) {
    return mobileCallback(env, 'dwm_oauth_state', challenge, async () => ({
      provider: 'github',
      subject: await githubAccount(request, env, url, callback),
    }));
  }
  const accountId = await githubAccount(request, env, url, callback);
  const session = secret();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(new Date().toISOString()),
    env.DB.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)').bind(
      await hash(session),
      accountId,
      new Date(Date.now() + 30 * 86400_000).toISOString(),
    ),
  ]);
  const headers = new Headers({ Location: `${new URL(env.APP_URL).origin}/?welcome=1` });
  headers.append('Set-Cookie', setCookie(env, 'dwm_session', session, 30 * 86400));
  headers.append('Set-Cookie', setCookie(env, 'dwm_oauth_state', '', 0));
  return new Response(null, { status: 302, headers });
}

/** Validate a GitHub OAuth callback, upsert the account, and return its users.id. */
async function githubAccount(
  request: Request,
  env: Env,
  url: URL,
  callback: string,
): Promise<string> {
  const state = url.searchParams.get('state');
  if (!state || state !== cookie(request, 'dwm_oauth_state'))
    throw new HttpError(400, 'Sign-in state expired or invalid. Please try again.');
  const code = url.searchParams.get('code');
  if (!code || url.searchParams.has('error'))
    throw new HttpError(400, 'GitHub sign-in was not approved.');
  const tokenResponse = await fetch('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_id: env.GITHUB_CLIENT_ID,
      client_secret: env.GITHUB_CLIENT_SECRET,
      code,
      redirect_uri: callback,
    }),
  });
  const token = await tokenResponse.json<{ access_token?: string }>();
  if (!tokenResponse.ok || !token.access_token)
    throw new HttpError(502, 'GitHub could not complete sign-in. Please try again.');
  const userResponse = await fetch('https://api.github.com/user', {
    headers: {
      Authorization: `Bearer ${token.access_token}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'devs-who-move',
    },
  });
  if (!userResponse.ok) throw new HttpError(502, 'Could not load your GitHub identity.');
  const user = await userResponse.json<{
    id: number;
    login: string;
    name: string | null;
    avatar_url: string;
    bio: string | null;
  }>();
  if (!Number.isSafeInteger(user.id) || typeof user.login !== 'string')
    throw new HttpError(502, 'GitHub returned an invalid identity.');
  await env.DB.prepare(
    `INSERT INTO users (id, github_id, username, name, avatar, bio) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(github_id) DO UPDATE SET username = excluded.username, avatar = excluded.avatar`,
  )
    .bind(
      crypto.randomUUID(),
      user.id,
      user.login,
      user.name || user.login,
      user.avatar_url,
      user.bio || '',
    )
    .run();
  const account = await env.DB.prepare('SELECT id FROM users WHERE github_id = ?')
    .bind(user.id)
    .first<{ id: string }>();
  if (!account) throw new HttpError(500, 'Could not create your account.');
  return account.id;
}

/** Start AT Protocol OAuth or validate its callback and create a browser session. */
async function atprotoAuth(request: Request, env: Env, url: URL): Promise<Response> {
  if (!env.ATPROTO_OAUTH_PRIVATE_KEY || !env.ATPROTO_SESSION_KEY)
    throw new HttpError(
      503,
      'AT Protocol sign-in is not configured. Add the OAuth signing and session encryption keys to the Worker.',
    );
  const client = await oauthClient(env);
  if (url.pathname === '/auth/atproto') {
    const handle = url.searchParams.get('handle')?.trim();
    if (!handle || handle.length > 253)
      throw new HttpError(400, 'Enter a valid AT Protocol handle or DID.');
    const challenge = mobileChallenge(url);
    const state = secret();
    const authorize = await client.authorize(handle, { state, scope: ATPROTO_OAUTH_SCOPE });
    const headers = new Headers({
      Location: authorize.toString(),
      'Set-Cookie': setCookie(env, 'dwm_atproto_state', state, 600),
    });
    // A browser sign-in must not inherit a challenge left behind by an abandoned mobile sign-in.
    if (challenge || cookie(request, MOBILE_CHALLENGE_COOKIE) !== undefined)
      headers.append('Set-Cookie', mobileChallengeCookie(env, state, challenge));
    return new Response(null, { status: 302, headers });
  }

  const challenge = mobileChallengeFor(request, 'dwm_atproto_state');
  if (challenge !== undefined) {
    return mobileCallback(env, 'dwm_atproto_state', challenge, async () => ({
      provider: 'atproto',
      subject: await atprotoAccount(request, client, env, url),
    }));
  }
  const did = await atprotoAccount(request, client, env, url);
  const session = secret();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM atproto_sessions WHERE expires_at <= ?').bind(
      new Date().toISOString(),
    ),
    env.DB.prepare(
      'INSERT INTO atproto_sessions (token_hash, did, expires_at) VALUES (?, ?, ?)',
    ).bind(await hash(session), did, new Date(Date.now() + 30 * 86400_000).toISOString()),
  ]);
  const headers = new Headers({ Location: `${new URL(env.APP_URL).origin}/?welcome=1` });
  headers.append('Set-Cookie', setCookie(env, 'dwm_session', session, 30 * 86400));
  headers.append('Set-Cookie', setCookie(env, 'dwm_atproto_state', '', 0));
  return new Response(null, { status: 302, headers });
}

/** Validate an AT Protocol OAuth callback, refresh the account projection, and return its DID. */
async function atprotoAccount(
  request: Request,
  client: Awaited<ReturnType<typeof oauthClient>>,
  env: Env,
  url: URL,
): Promise<string> {
  const result = await client.callback(url.searchParams);
  const stateCookie = cookie(request, 'dwm_atproto_state');
  if (!stateCookie || result.state !== stateCookie) {
    await client.revoke(result.session.did);
    throw new HttpError(400, 'Sign-in state expired or invalid. Please try again.');
  }

  const agent = atprotoAgent(result.session);
  const repo = (await agent.com.atproto.repo.describeRepo({ repo: result.session.did })).data;
  const [profiles, appProfiles] = await Promise.all([
    agent.com.atproto.repo
      .listRecords({
        repo: result.session.did,
        collection: 'app.bsky.actor.profile',
        limit: 1,
      })
      .then((response) => response.data),
    agent.com.atproto.repo
      .listRecords({
        repo: result.session.did,
        collection: PROFILE_COLLECTION,
        limit: 10,
      })
      .then((response) => response.data),
  ]);
  const appProfile = appProfiles.records.find((record) => record.uri.endsWith('/self'))?.value;
  const { name, bio, sports } = atprotoProfile(repo.handle, profiles.records[0]?.value, appProfile);
  await env.DB.prepare(
    `INSERT INTO atproto_accounts (did, handle, name, avatar, bio, sports, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(did) DO UPDATE SET handle = excluded.handle, name = excluded.name,
      avatar = excluded.avatar, bio = excluded.bio, sports = excluded.sports,
      updated_at = excluded.updated_at`,
  )
    .bind(
      result.session.did,
      repo.handle,
      name,
      '',
      bio,
      JSON.stringify(sports),
      '1970-01-01T00:00:00.000Z',
    )
    .run();
  return result.session.did;
}

const MOBILE_CHALLENGE_COOKIE = 'dwm_mobile_challenge';
const MOBILE_CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const MOBILE_VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;
const MOBILE_REDIRECT = 'devswhomove://auth';
const MOBILE_SIGN_IN_EXPIRED = 'Sign-in expired. Please try again.';

/** Read an optional mobile PKCE challenge from a sign-in start URL, rejecting malformed values. */
function mobileChallenge(url: URL): string | undefined {
  const challenge = url.searchParams.get('mobile_challenge');
  if (challenge === null) return undefined;
  if (!MOBILE_CHALLENGE.test(challenge))
    throw new HttpError(400, 'mobile_challenge must be a base64url SHA-256 digest.');
  return challenge;
}

/**
 * The challenge cookie, bound to the OAuth state of the sign-in that set it, or an expired cookie
 * that clears a stale one. Binding matters because every sign-in start shares the cookie jar: a
 * second start (another tab, another provider) must not swap its challenge into the first one's
 * callback.
 */
function mobileChallengeCookie(env: Env, state: string, challenge: string | undefined): string {
  return challenge
    ? setCookie(env, MOBILE_CHALLENGE_COOKIE, `${state}.${challenge}`, 600)
    : setCookie(env, MOBILE_CHALLENGE_COOKIE, '', 0);
}

/**
 * The challenge a callback may redeem: only one stored with the same state the callback is about
 * to validate. Undefined when no mobile sign-in is pending; an empty string (which the callback
 * rejects as expired) when one is pending but belongs to a different sign-in.
 */
function mobileChallengeFor(request: Request, stateCookie: string): string | undefined {
  const stored = cookie(request, MOBILE_CHALLENGE_COOKIE);
  if (stored === undefined) return undefined;
  const separator = stored.indexOf('.');
  const state = cookie(request, stateCookie);
  if (separator < 0 || !state || !constantTimeEqual(stored.slice(0, separator), state)) return '';
  return stored.slice(separator + 1);
}

/**
 * Finish a mobile sign-in: instead of a browser session, issue a five-minute one-time code bound to
 * the app's PKCE challenge and hand it to the app's URL scheme. Failures also go back to the app.
 */
async function mobileCallback(
  env: Env,
  stateCookie: string,
  challenge: string,
  resolve: () => Promise<{ provider: Identity['provider']; subject: string }>,
): Promise<Response> {
  let location: string;
  try {
    if (!MOBILE_CHALLENGE.test(challenge)) throw new HttpError(400, MOBILE_SIGN_IN_EXPIRED);
    const { provider, subject } = await resolve();
    const code = secret();
    const now = new Date();
    await env.DB.batch([
      env.DB.prepare('DELETE FROM mobile_auth_codes WHERE expires_at <= ?').bind(now.toISOString()),
      env.DB.prepare(
        'INSERT INTO mobile_auth_codes (code_hash, challenge, provider, subject, expires_at) VALUES (?, ?, ?, ?, ?)',
      ).bind(
        await hash(code),
        challenge,
        provider,
        subject,
        new Date(now.getTime() + 5 * 60_000).toISOString(),
      ),
    ]);
    location = `${MOBILE_REDIRECT}?code=${code}`;
  } catch (error) {
    if (!(error instanceof HttpError))
      console.error(
        'Mobile sign-in failed',
        error instanceof Error ? error.message : 'Unknown error',
      );
    const message =
      error instanceof HttpError
        ? error.message
        : 'Sign-in could not be completed. Please try again.';
    location = `${MOBILE_REDIRECT}?error=${encodeURIComponent(message)}`;
  }
  const headers = new Headers({ Location: location });
  headers.append('Set-Cookie', setCookie(env, stateCookie, '', 0));
  headers.append('Set-Cookie', setCookie(env, MOBILE_CHALLENGE_COOKIE, '', 0));
  return new Response(null, { status: 302, headers });
}

/** Compare two strings without short-circuiting on the first differing character. */
function constantTimeEqual(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++)
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

/** base64url-encode the SHA-256 digest of a PKCE verifier without padding (RFC 7636 S256). */
async function pkceChallenge(verifier: string): Promise<string> {
  const digest = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)),
  );
  return btoa(String.fromCharCode(...digest))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

/** Exchange a one-time mobile sign-in code and its PKCE verifier for a 30-day bearer session. */
async function mobileSession(request: Request, env: Env): Promise<Response> {
  const data = await body(request);
  const code = data['code'];
  const verifier = data['verifier'];
  if (
    typeof code !== 'string' ||
    !/^[a-f0-9]{64}$/.test(code) ||
    typeof verifier !== 'string' ||
    !MOBILE_VERIFIER.test(verifier)
  )
    throw new HttpError(400, MOBILE_SIGN_IN_EXPIRED);
  const now = new Date().toISOString();
  // Deleting with RETURNING makes each code single use, even when two exchanges race.
  const stored = await env.DB.prepare(
    'DELETE FROM mobile_auth_codes WHERE code_hash = ? RETURNING challenge, provider, subject, expires_at',
  )
    .bind(await hash(code))
    .first<{
      challenge: string;
      provider: Identity['provider'];
      subject: string;
      expires_at: string;
    }>();
  await env.DB.prepare('DELETE FROM mobile_auth_codes WHERE expires_at <= ?').bind(now).run();
  if (
    !stored ||
    stored.expires_at <= now ||
    !constantTimeEqual(await pkceChallenge(verifier), stored.challenge)
  )
    throw new HttpError(400, MOBILE_SIGN_IN_EXPIRED);

  const github = stored.provider === 'github';
  const row = await env.DB.prepare(
    github
      ? 'SELECT id, username, name, avatar, bio, location, sports, visibility FROM users WHERE id = ?'
      : `SELECT did AS id, handle AS username, name, avatar, bio, '' AS location,
          sports, 'public' AS visibility FROM atproto_accounts WHERE did = ?`,
  )
    .bind(stored.subject)
    .first<UserRow>();
  if (!row) throw new HttpError(400, MOBILE_SIGN_IN_EXPIRED);
  const viewer: Profile = github ? profile(row) : { ...profile(row), provider: 'atproto' };
  const token = `dws_${secret()}`;
  const expires = new Date(Date.now() + 30 * 86400_000).toISOString();
  await env.DB.batch(
    github
      ? [
          env.DB.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(now),
          env.DB.prepare(
            'INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)',
          ).bind(await hash(token), stored.subject, expires),
        ]
      : [
          env.DB.prepare('DELETE FROM atproto_sessions WHERE expires_at <= ?').bind(now),
          env.DB.prepare(
            'INSERT INTO atproto_sessions (token_hash, did, expires_at) VALUES (?, ?, ?)',
          ).bind(await hash(token), stored.subject, expires),
        ],
  );
  return json({ token, viewer });
}

const IMPORT_ACCOUNT_MESSAGE =
  'Importing is available for GitHub accounts. AT Protocol activities are public records, so health and workout imports are not written to your PDS.';

/** Imports write private health data, so they need a GitHub browser session. */
function githubImporter(auth: Identity | null): Identity {
  const actor = requireIdentity(auth, undefined, true);
  if (actor.provider !== 'github') throw new HttpError(400, IMPORT_ACCOUNT_MESSAGE);
  return actor;
}

/** Start Strava OAuth for the signed-in GitHub user, or store the connection on callback. */
async function stravaAuth(request: Request, env: Env, url: URL): Promise<Response> {
  const origin = new URL(env.APP_URL).origin;
  const back = (params: Record<string, string>) => {
    const headers = new Headers({
      Location: `${origin}/profile?${new URLSearchParams(params).toString()}`,
    });
    headers.append('Set-Cookie', setCookie(env, 'dwm_strava_state', '', 0));
    return new Response(null, { status: 302, headers });
  };
  if (!stravaConfigured(env))
    throw new HttpError(
      503,
      'Strava import is not configured. Add STRAVA_CLIENT_ID, STRAVA_CLIENT_SECRET and STRAVA_TOKEN_KEY to the Worker.',
    );
  const viewer = await identity(request, env);
  if (!viewer || viewer.agent)
    return back({ strava: 'error', reason: 'Sign in to connect Strava.' });
  if (viewer.provider !== 'github')
    return back({ strava: 'error', reason: IMPORT_ACCOUNT_MESSAGE });
  const callback = `${origin}/auth/strava/callback`;
  // The state cookie also records who started the connection, so a callback completed after a
  // different user signs in on the same browser is rejected.
  const owner = await hash(`strava-state:${viewer.user.id}`);
  if (url.pathname === '/auth/strava') {
    const state = secret();
    return new Response(null, {
      status: 302,
      headers: {
        Location: stravaAuthorizeUrl(env, callback, state),
        'Set-Cookie': setCookie(env, 'dwm_strava_state', `${state}.${owner}`, 600),
      },
    });
  }
  if (url.pathname !== '/auth/strava/callback') throw new HttpError(404, 'Not found.');
  const state = url.searchParams.get('state');
  if (!state || `${state}.${owner}` !== cookie(request, 'dwm_strava_state'))
    return back({ strava: 'error', reason: 'Strava connection expired. Please try again.' });
  const code = url.searchParams.get('code');
  if (!code || url.searchParams.has('error')) return back({ strava: 'denied' });
  const reservation = await beginAccountMutation(env, env.DB, viewer);
  try {
    await connectStrava(
      env,
      guardMutationDatabase(env.DB, reservation.assertNotLost),
      viewer.user.id,
      code,
      url.searchParams.get('scope') ?? '',
    );
  } catch (error) {
    if (error instanceof HttpError && error.status < 500)
      return back({ strava: 'error', reason: error.message });
    throw error;
  } finally {
    await reservation.release();
  }
  return back({ strava: 'connected' });
}

/** Verify Strava's webhook subscription, or acknowledge an event and process it afterwards. */
async function stravaWebhook(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  url: URL,
): Promise<Response> {
  if (request.method === 'GET') {
    if (
      !env.STRAVA_WEBHOOK_VERIFY_TOKEN ||
      url.searchParams.get('hub.mode') !== 'subscribe' ||
      url.searchParams.get('hub.verify_token') !== env.STRAVA_WEBHOOK_VERIFY_TOKEN
    )
      throw new HttpError(403, 'Webhook verification failed.');
    return json({ 'hub.challenge': url.searchParams.get('hub.challenge') ?? '' });
  }
  if (request.method !== 'POST') throw new HttpError(405, 'Method not allowed.');
  if (!stravaConfigured(env)) return json({ ok: true });
  const event = (await body(request)) as StravaWebhookEvent & { subscription_id?: unknown };
  if (env.STRAVA_SUBSCRIPTION_ID && String(event.subscription_id) !== env.STRAVA_SUBSCRIPTION_ID)
    throw new HttpError(403, 'Unknown webhook subscription.');
  // Events for athletes without a connection are acknowledged and dropped, so forged events
  // cannot fill the queue.
  if (!(await webhookOwner(env.DB, event))) return json({ ok: true });
  // Store the event before acknowledging it; if this write fails, Strava retries the delivery.
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await env.DB.prepare(
    `INSERT INTO strava_webhook_events (id, payload, next_attempt_at, created_at)
    VALUES (?, ?, ?, ?)`,
  )
    .bind(id, JSON.stringify(event), now, now)
    .run();
  // Strava expects an acknowledgement within two seconds, so the work continues after responding.
  ctx.waitUntil(runStravaWebhookEvent(env, { id, payload: JSON.stringify(event), attempts: 0 }));
  return json({ ok: true });
}

const STRAVA_WEBHOOK_MAX_ATTEMPTS = 10;

/** Process one stored webhook event; on failure, schedule a retry with exponential backoff. */
async function runStravaWebhookEvent(
  env: Env,
  row: { id: string; payload: string; attempts: number },
): Promise<void> {
  try {
    await processStravaWebhook(env, JSON.parse(row.payload) as StravaWebhookEvent);
    await env.DB.prepare('DELETE FROM strava_webhook_events WHERE id = ?').bind(row.id).run();
  } catch (error) {
    const attempts = row.attempts + 1;
    console.error(
      'Strava webhook event failed',
      attempts,
      error instanceof Error ? error.message : error,
    );
    try {
      if (attempts >= STRAVA_WEBHOOK_MAX_ATTEMPTS) {
        console.error('Strava webhook event abandoned after retries', row.id);
        await env.DB.prepare('DELETE FROM strava_webhook_events WHERE id = ?').bind(row.id).run();
      } else {
        const delayMinutes = Math.min(2 ** attempts, 360);
        await env.DB.prepare(
          'UPDATE strava_webhook_events SET attempts = ?, next_attempt_at = ? WHERE id = ?',
        )
          .bind(attempts, new Date(Date.now() + delayMinutes * 60_000).toISOString(), row.id)
          .run();
      }
    } catch (scheduleError) {
      // The row is still due, so the next cron run picks it up again.
      console.error('Could not reschedule Strava webhook event', scheduleError);
    }
  }
}

/**
 * Per-cron-run bounds. D1 allows 1,000 queries per invocation on Workers Paid and a batch counts
 * as one query. A re-fetch costs about a dozen queries per connection (reservation, token, two
 * pages of one batch each, cursor write), so 10 connections use ~100; the purge uses two per
 * chunk of 200, so 25 chunks use 50 and remove up to 5,000 rows per run. Together with the
 * webhook retries and the other jobs this stays well below the limit. Rows become purgeable half
 * a day before the 7-day deadline, so 48 runs (240,000 rows) can drain a backlog in time; a run
 * that hits the cap logs it and the next run continues.
 */
const STRAVA_REFRESHES_PER_RUN = 10;
const STRAVA_PURGE_CHUNKS_PER_RUN = 25;

/**
 * Keep Strava data within its retention window: advance due re-fetch passes, then delete
 * imports that Strava has not re-confirmed for seven days. Runs from the Worker's cron trigger.
 */
async function runStravaLifecycle(env: Env): Promise<void> {
  let due: string[] = [];
  if (stravaConfigured(env)) {
    try {
      due = await stravaRefreshesDue(env.DB, STRAVA_REFRESHES_PER_RUN);
    } catch (error) {
      // A failed lookup must not skip the purge below.
      console.error('Could not list due Strava re-fetches', error);
    }
  }
  for (const userId of due) {
    try {
      const actor = {
        user: { id: userId } as Profile,
        agent: false,
        scopes: [],
        provider: 'github',
      } as Identity;
      const reservation = await beginAccountMutation(env, env.DB, actor);
      try {
        await refreshStravaHistory(
          env,
          guardMutationDatabase(env.DB, reservation.assertNotLost),
          userId,
        );
      } finally {
        await reservation.release();
      }
    } catch (error) {
      console.error('Strava re-fetch failed', error instanceof Error ? error.message : error);
    }
  }
  // Purge even when Strava is not configured, so data never outlives the retention window.
  const purged = await purgeExpiredStravaImports(env.DB, STRAVA_PURGE_CHUNKS_PER_RUN);
  if (purged >= STRAVA_PURGE_CHUNKS_PER_RUN * 200)
    console.warn('Strava purge hit its per-run cap; the next cron run continues the backlog.');
  if (purged) await purgeDeletedPhotos(env, true);
}

/** Retry stored webhook events that are due. Runs from the Worker's cron trigger. */
async function retryStravaWebhookEvents(env: Env): Promise<void> {
  const due = await env.DB.prepare(
    `SELECT id, payload, attempts FROM strava_webhook_events
    WHERE next_attempt_at <= ? ORDER BY next_attempt_at LIMIT 50`,
  )
    .bind(new Date().toISOString())
    .all<{ id: string; payload: string; attempts: number }>();
  for (const row of due.results) await runStravaWebhookEvent(env, row);
}

async function processStravaWebhook(env: Env, event: StravaWebhookEvent): Promise<void> {
  const userId = await webhookOwner(env.DB, event);
  if (!userId) return;
  const actor = {
    user: { id: userId } as Profile,
    agent: false,
    scopes: [],
    provider: 'github',
  } as Identity;
  const reservation = await beginAccountMutation(env, env.DB, actor);
  try {
    const guarded = { ...env, DB: guardMutationDatabase(env.DB, reservation.assertNotLost) };
    await applyStravaWebhook(guarded, guarded.DB, userId, event, async (activityId) => {
      await deleteGithubActivity(guarded, userId, activityId);
    });
  } finally {
    await reservation.release();
  }
}

/** Route Worker requests to authentication, API, MCP, or static asset handlers. */
async function handle(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  const method = request.method;
  if (url.pathname.startsWith('/auth/')) await enforceRateLimit(request, env.DB);
  if (url.pathname.startsWith('/auth/github') && method === 'GET')
    return githubAuth(request, env, url);
  if (url.pathname === '/oauth/client-metadata.json' && method === 'GET') {
    if (!env.ATPROTO_OAUTH_PRIVATE_KEY || !env.ATPROTO_SESSION_KEY)
      throw new HttpError(503, 'AT Protocol OAuth is not configured.');
    return json((await oauthClient(env)).clientMetadata);
  }
  if (url.pathname === '/oauth/jwks.json' && method === 'GET') {
    if (!env.ATPROTO_OAUTH_PRIVATE_KEY || !env.ATPROTO_SESSION_KEY)
      throw new HttpError(503, 'AT Protocol OAuth is not configured.');
    return json((await oauthClient(env)).jwks);
  }
  if (url.pathname.startsWith('/auth/atproto') && method === 'GET')
    return atprotoAuth(request, env, url);
  if (url.pathname.startsWith('/auth/strava') && method === 'GET')
    return stravaAuth(request, env, url);
  if (url.pathname === '/webhooks/strava') return stravaWebhook(request, env, ctx, url);
  if (url.pathname === '/mcp') {
    await enforceRateLimit(request, env.DB);
    return handleMcp(
      request,
      env.APP_URL,
      () => identity(request, env),
      (apiRequest) => handle(apiRequest, env, ctx),
    );
  }
  const sharedActivity = /^\/activities\/([^/]+)\/?$/.exec(url.pathname);
  if (sharedActivity && (method === 'GET' || method === 'HEAD'))
    return activityPage(request, env, sharedActivity[1]);
  if (!url.pathname.startsWith('/api/')) {
    const appRoute =
      url.pathname === '/' ||
      /^\/(?:feed|events|agents)\/?$/.test(url.pathname) ||
      /^\/(?:clubs|profile)(?:\/|$)/.test(url.pathname);
    return appRoute ? appPage(request, env) : assetResponse(request, env);
  }

  await enforceRateLimit(request, env.DB);

  // Native apps send no Origin; the one-time code and its PKCE verifier are the proof instead.
  if (url.pathname === '/api/mobile/session' && method === 'POST')
    return mobileSession(request, env);

  if (!['GET', 'HEAD'].includes(method) && !request.headers.has('Authorization')) {
    if (request.headers.get('Origin') !== new URL(env.APP_URL).origin) {
      throw new HttpError(403, 'Request origin is not allowed.');
    }
  }
  const auth = await identity(request, env);
  const isAccountDeletion = url.pathname === '/api/account' && method === 'DELETE';
  const isAccountExport = url.pathname === '/api/account/export' && method === 'GET';
  let releaseMutation =
    auth && !isAccountDeletion && (isAccountExport || !['GET', 'HEAD', 'OPTIONS'].includes(method))
      ? await beginAccountMutation(env, env.DB, auth, isAccountExport ? 'export' : 'mutation')
      : undefined;
  let releaseQuotaReservation =
    auth && !isAccountDeletion && !releaseMutation
      ? await beginAccountMutation(env, env.DB, auth)
      : undefined;
  try {
    const syncsAtproto =
      auth?.provider === 'atproto' &&
      method === 'GET' &&
      (url.pathname === '/api/bootstrap' || url.pathname === '/api/activities');
    if (!syncsAtproto) {
      await releaseQuotaReservation?.release();
      releaseQuotaReservation = undefined;
    }
    const activeReservation = releaseMutation ?? releaseQuotaReservation;
    if (activeReservation) {
      await activeReservation.assertActive();
      env = { ...env, DB: guardMutationDatabase(env.DB, activeReservation.assertNotLost) };
      if (auth?.atprotoAgent)
        auth.atprotoAgent = guardAtprotoAgent(
          auth.atprotoAgent,
          activeReservation.assertActive,
          activeReservation.signal,
        );
    }
    if (auth && !isAccountDeletion)
      await enforceRateLimit(request, env.DB, { accountId: auth.user.id, includeIp: false });
    if (url.pathname === '/api/insights/weekly' && method === 'GET') {
      const who = requireIdentity(auth, 'activities:read');
      return json(await getWeeklyRecap(env.DB, who));
    }
    if (url.pathname === '/api/insights/github' && method === 'GET') {
      const who = requireIdentity(auth, undefined, true);
      return json(await getGithubInsights(env.DB, who));
    }
    if (url.pathname === '/api/insights/recap' && method === 'GET') {
      const who = requireIdentity(auth, undefined, true);
      return json(
        await getPeriodRecap(
          env.DB,
          who,
          url.searchParams.get('type'),
          url.searchParams.get('month'),
        ),
      );
    }
    if (url.pathname === '/api/insights/recap/card.png' && method === 'GET') {
      const who = requireIdentity(auth, undefined, true);
      const recap = await getPeriodRecap(
        env.DB,
        who,
        url.searchParams.get('type'),
        url.searchParams.get('month'),
      );
      const png = await renderPng(recapCardSvg(recap, who.user, new URL(env.APP_URL).host));
      return new Response(png, {
        headers: {
          'Content-Type': 'image/png',
          'Content-Length': String(png.byteLength),
          // Totals can include private activities, so the card is only for its owner to download.
          'Cache-Control': 'private, no-store',
          'Content-Disposition': `inline; filename="devs-who-move-${recap.kind}-${recap.period.start.slice(0, recap.kind === 'wrapped' ? 4 : 7)}.png"`,
          'Content-Security-Policy': "default-src 'none'; sandbox",
        },
      });
    }
    if (url.pathname === '/api/insights/code-movement' && method === 'GET') {
      const who = requireIdentity(auth, undefined, true);
      return json(await getCodeMovementChallenge(env.DB, who));
    }
    if (url.pathname === '/api/bootstrap' && method === 'GET') {
      if (auth?.agent)
        throw new HttpError(403, 'Use the scoped /api/activities and /api/events endpoints.');
      if (auth?.provider === 'atproto') {
        try {
          await syncAtprotoData(env, auth);
        } catch {
          console.warn('AT Protocol sync failed; serving the cached community projection.');
        }
      }
      const [feed, upcoming, clubs] = await Promise.all([
        activities(env, auth?.user.id).then((items) => withSocial(env.DB, items, auth?.user.id)),
        events(env, auth?.user.id),
        listClubs(env.DB, auth?.user.id),
      ]);
      return json({
        viewer: auth?.user || null,
        activities: feed,
        events: upcoming,
        clubs,
        githubConfigured: Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET),
        atprotoConfigured: Boolean(env.ATPROTO_OAUTH_PRIVATE_KEY && env.ATPROTO_SESSION_KEY),
      });
    }
    // OpenStreetMap routes load separately because Overpass can take several seconds.
    if (url.pathname === '/api/explore/mapped' && method === 'GET') {
      if (auth?.agent) throw new HttpError(403, 'Agent tokens cannot search the community.');
      const origin = queryOrigin(url.searchParams) ?? networkOrigin(request);
      const rawSport = url.searchParams.get('sport');
      const chosen = rawSport && rawSport !== 'All' ? sport(rawSport) : null;
      const radius = queryRadius(url.searchParams);
      return json(
        origin
          ? await mappedRoutes(env.DB, origin, radius, chosen, env.APP_URL)
          : { status: 'ok', routes: [] },
      );
    }
    if (url.pathname === '/api/explore' && method === 'GET') {
      if (auth?.agent) throw new HttpError(403, 'Agent tokens cannot search the community.');
      return json(await explore(request, env, url.searchParams, auth?.user.id || ''));
    }
    if (url.pathname === '/api/logout' && method === 'POST') {
      const identity = requireIdentity(auth, undefined, true);
      const authorization = request.headers.get('Authorization');
      const session =
        authorization === null
          ? cookie(request, 'dwm_session')
          : /^Bearer (dws_[a-f0-9]{64})$/.exec(authorization)?.[1];
      if (session && identity.provider === 'atproto') {
        const client = await oauthClient(env);
        await client.revoke(identity.user.id);
        await env.DB.batch([
          env.DB.prepare('DELETE FROM atproto_sessions WHERE did = ?').bind(identity.user.id),
          env.DB.prepare('DELETE FROM atproto_oauth_sessions WHERE did = ?').bind(identity.user.id),
        ]);
      } else if (session) {
        await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?')
          .bind(await hash(session))
          .run();
      }
      return new Response(null, {
        status: 204,
        headers: { 'Set-Cookie': setCookie(env, 'dwm_session', '', 0) },
      });
    }
    if (url.pathname === '/api/account/export' && method === 'GET') {
      return await exportAccount(env, requireIdentity(auth, undefined, true), ctx);
    }
    if (url.pathname === '/api/account' && method === 'DELETE') {
      return deleteAccount(env, requireIdentity(auth, undefined, true), request);
    }
    if (url.pathname === '/api/me' && method === 'PATCH') {
      const identity = requireIdentity(auth, undefined, true);
      const data = await body(request);
      const sports = data['sports'];
      if (!Array.isArray(sports) || sports.length > 7)
        throw new HttpError(400, 'Choose up to seven sports.');
      const selected = [...new Set(sports.map(sport))];
      const name = text(data['name'], 'Name', 80);
      const bio = text(data['bio'], 'Bio', 300, false);
      if (identity.provider === 'atproto') {
        if (visibility(data['visibility']) !== 'public')
          throw new HttpError(400, 'AT Protocol profiles are public and cannot be made private.');
        const agent = identity.atprotoAgent;
        if (!agent) throw new HttpError(500, 'AT Protocol session is unavailable.');
        const profileChanges = atprotoProfileChanges(
          name,
          bio,
          identity.user.name,
          identity.user.bio,
        );
        if (profileChanges)
          await agent.upsertProfile((existing) => ({ ...existing, ...profileChanges }));
        const profileRecord = {
          $type: PROFILE_COLLECTION,
          sports: selected,
        };
        await agent.com.atproto.repo.putRecord({
          repo: identity.user.id,
          collection: PROFILE_COLLECTION,
          rkey: 'self',
          record: profileRecord,
        });
        await env.DB.prepare(
          'UPDATE atproto_accounts SET name = ?, bio = ?, sports = ?, updated_at = ? WHERE did = ?',
        )
          .bind(name, bio, JSON.stringify(selected), new Date().toISOString(), identity.user.id)
          .run();
        return json({ ok: true });
      }
      await env.DB.prepare(
        'UPDATE users SET name = ?, bio = ?, location = ?, sports = ?, visibility = ? WHERE id = ?',
      )
        .bind(
          name,
          bio,
          text(data['location'], 'Location', 80, false),
          JSON.stringify(selected),
          visibility(data['visibility']),
          identity.user.id,
        )
        .run();
      return json({ ok: true });
    }
    if (url.pathname === '/api/activities' && method === 'GET') {
      const identity = requireIdentity(auth, 'activities:read');
      if (identity.provider === 'atproto') {
        await syncAtprotoData(env, identity);
        return json({ activities: await atprotoActivitiesByDid(env, identity.user.id, true) });
      }
      const result = await env.DB.prepare(
        `${ACTIVITY_SELECT} WHERE a.user_id = ? ORDER BY a.occurred_at DESC LIMIT 100`,
      )
        .bind(identity.user.id)
        .all<Activity>();
      return json({ activities: result.results });
    }
    if (url.pathname === '/api/activities' && method === 'POST') {
      const actor = requireIdentity(auth, 'activities:write');
      const data = await body(request);
      const { id, status } = await saveActivity(
        env,
        actor,
        data,
        request.headers.get('Idempotency-Key'),
      );
      return json({ id }, status);
    }
    if (url.pathname === '/api/activities/bulk' && method === 'POST') {
      const actor = requireIdentity(auth, 'activities:write');
      const data = await body(request, 1_048_576);
      const items = data['activities'];
      if (!Array.isArray(items) || items.length < 1 || items.length > 100)
        throw new HttpError(400, 'Provide between 1 and 100 activities.');
      if (request.headers.has('Idempotency-Key'))
        throw new HttpError(400, 'Use an idempotencyKey on each activity, not a batch header.');
      const results = [];
      for (const [index, item] of items.entries()) {
        try {
          if (!item || typeof item !== 'object' || Array.isArray(item))
            throw new HttpError(400, 'Expected an activity object.');
          const { id, status } = await saveActivity(env, actor, item, item['idempotencyKey']);
          results.push({ index, status, id });
        } catch (error) {
          if (!(error instanceof HttpError) || error.status >= 500) throw error;
          results.push({ index, status: error.status, error: error.message });
        }
      }
      return json({ results });
    }
    if (url.pathname === '/api/imports' && method === 'POST') {
      const actor = githubImporter(auth);
      const data = await body(request, 1_048_576);
      const source = data['source'] as ImportSource;
      if (!FILE_IMPORT_SOURCES.includes(source))
        throw new HttpError(400, 'Choose garmin, apple-health or file as the import source.');
      const items = data['activities'];
      if (!Array.isArray(items) || items.length < 1 || items.length > MAX_IMPORT_BATCH)
        throw new HttpError(400, `Provide between 1 and ${MAX_IMPORT_BATCH} activities.`);
      // Only a missing field defaults; an explicit null is refused like any other bad value.
      const requested = data['visibility'] === undefined ? 'private' : data['visibility'];
      if (requested !== 'public' && requested !== 'private')
        throw new HttpError(400, 'Visibility must be public or private.');
      // Public only while the profile is: the insert checks the profile as each row goes in, so a
      // switch to private during the import cannot leave public rows that reappear when the
      // profile is reopened.
      const results = await importActivities(env.DB, actor.user.id, source, items, {
        visibility: requested,
      });
      // The visibility applied, so a client can tell this API honoured the one it asked for.
      const first = results.find((result) => result.status === 'imported');
      const applied =
        first && 'id' in first
          ? await env.DB.prepare('SELECT visibility FROM activities WHERE id = ?')
              .bind(first.id)
              .first<string>('visibility')
          : requested === 'public' && actor.user.visibility === 'public'
            ? 'public'
            : 'private';
      return json({ ...importSummary(results), results, visibility: applied ?? 'private' });
    }
    if (url.pathname === '/api/strava' && method === 'GET') {
      const actor = requireIdentity(auth, undefined, true);
      if (actor.provider !== 'github')
        return json({ configured: stravaConfigured(env), connected: false });
      return json(await stravaStatus(env, env.DB, actor.user.id));
    }
    if (url.pathname === '/api/strava/sync' && method === 'POST') {
      const actor = githubImporter(auth);
      if (!stravaConfigured(env)) throw new HttpError(503, 'Strava import is not configured.');
      return json(await syncStrava(env, env.DB, actor.user.id));
    }
    if (url.pathname === '/api/strava' && method === 'DELETE') {
      const actor = githubImporter(auth);
      const removed = await disconnectStrava(env, env.DB, actor.user.id);
      await purgeDeletedPhotos(env);
      return json({ ok: true, removed });
    }
    const cardMatch = /^\/api\/activities\/([^/]+)\/card\.png$/.exec(url.pathname);
    if (cardMatch && (method === 'GET' || method === 'HEAD'))
      return activityCard(env, decodedPathPart(cardMatch[1]));
    const photoMatch = /^\/api\/activities\/([^/]+)\/photo$/.exec(url.pathname);
    if (photoMatch && method === 'GET') {
      if (auth) requireIdentity(auth, 'activities:read');
      const activityId = decodedPathPart(photoMatch[1]);
      const row = await env.DB.prepare(
        `SELECT a.photo_key AS key, a.photo_type AS type FROM activities a JOIN users u ON u.id = a.user_id
      WHERE a.id = ? AND a.photo_key IS NOT NULL
      AND (a.user_id = ? OR (a.visibility = 'public' AND u.visibility = 'public'))`,
      )
        .bind(activityId, auth?.user.id || '')
        .first<{ key: string; type: string }>();
      const object = row && (await env.PHOTOS.get(row.key));
      if (!row || !object) throw new HttpError(404, 'Photo not found.');
      return new Response(object.body, {
        headers: {
          'Content-Type': row.type,
          'Content-Length': String(object.size),
          'Cache-Control': 'private, max-age=300',
          'Content-Security-Policy': "default-src 'none'; sandbox",
          'Content-Disposition': 'inline',
        },
      });
    }
    if (photoMatch && (method === 'PUT' || method === 'DELETE')) {
      const actor = requireIdentity(auth, 'activities:write');
      if (actor.provider === 'atproto')
        throw new HttpError(400, 'Activity photos are not supported for AT Protocol accounts yet.');
      const activityId = decodedPathPart(photoMatch[1]);
      const current = await env.DB.prepare(
        'SELECT photo_key AS key FROM activities WHERE id = ? AND user_id = ?',
      )
        .bind(activityId, actor.user.id)
        .first<{ key: string | null }>();
      if (!current) throw new HttpError(404, 'Activity not found.');
      let key: string | null = null;
      let type: string | null = null;
      if (method === 'PUT') {
        const image = sanitizeImage(await readLimited(request, MAX_PHOTO_BYTES));
        key = `activities/${activityId}/${crypto.randomUUID()}`;
        type = image.type;
        await env.PHOTOS.put(key, image.bytes, { httpMetadata: { contentType: image.type } });
      }
      const [, result] = await env.DB.batch([
        env.DB.prepare(
          `INSERT OR IGNORE INTO photo_deletions (key, queued_at, actor_id)
          SELECT photo_key, ?, ? FROM activities
          WHERE id = ? AND user_id = ? AND photo_key IS NOT NULL`,
        ).bind(new Date().toISOString(), `github:${actor.user.id}`, activityId, actor.user.id),
        env.DB.prepare(
          'UPDATE activities SET photo_key = ?, photo_type = ? WHERE id = ? AND user_id = ?',
        ).bind(key, type, activityId, actor.user.id),
      ]);
      if (!result.meta.changes) {
        if (key) await env.PHOTOS.delete(key);
        throw new HttpError(404, 'Activity not found.');
      }
      await purgeDeletedPhotos(env);
      return json({
        photo: key ? `/api/activities/${activityId}/photo?v=${key.slice(-12)}` : null,
      });
    }
    const routeMatch = /^\/api\/activities\/([^/]+)\/route$/.exec(url.pathname);
    if (routeMatch && method === 'GET') {
      if (auth) requireIdentity(auth, 'activities:read');
      const row = await env.DB.prepare(
        `SELECT a.route_json AS route FROM activities a JOIN users u ON u.id = a.user_id
      WHERE a.id = ? AND a.route_json IS NOT NULL
      AND (a.user_id = ? OR (a.route_visibility = 'public' AND a.visibility = 'public'
        AND u.visibility = 'public'))`,
      )
        .bind(decodedPathPart(routeMatch[1]), auth?.user.id || '')
        .first<{ route: string }>();
      if (!row) throw new HttpError(404, 'Route not found.');
      return new Response(`{"segments":${row.route}}`, {
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' },
      });
    }
    if (routeMatch && (method === 'PUT' || method === 'DELETE')) {
      const actor = requireIdentity(auth, 'activities:write');
      if (actor.provider === 'atproto')
        throw new HttpError(400, 'Activity routes are not supported for AT Protocol accounts.');
      let route: string | null = null;
      let center: { lat: number; lng: number } | null = null;
      let routeVisibility = 'hidden';
      if (method === 'PUT') {
        const data = await body(request, 32_768);
        const segments = routeSegments(data['segments']);
        route = JSON.stringify(segments);
        center = routeCenter(segments);
        const requested = data['visibility'] ?? 'hidden';
        if (requested !== 'hidden' && requested !== 'public')
          throw new HttpError(400, 'Route visibility must be hidden or public.');
        routeVisibility = requested;
      }
      const result = await env.DB.prepare(
        `UPDATE activities SET route_json = ?, route_visibility = ?, route_lat = ?, route_lng = ?
        WHERE id = ? AND user_id = ?`,
      )
        .bind(
          route,
          routeVisibility,
          center?.lat ?? null,
          center?.lng ?? null,
          decodedPathPart(routeMatch[1]),
          actor.user.id,
        )
        .run();
      if (!result.meta.changes) throw new HttpError(404, 'Activity not found.');
      return json({ routeVisibility: route ? routeVisibility : null });
    }
    if (url.pathname === '/api/activities/bulk-visibility' && method === 'PATCH') {
      const { user } = requireIdentity(auth, undefined, true);
      const data = await body(request);
      const rawIds = data['ids'];
      if (!Array.isArray(rawIds) || rawIds.length < 1 || rawIds.length > 100)
        throw new HttpError(400, 'Select between 1 and 100 activities.');
      const ids = [...new Set(rawIds.map((id) => text(id, 'Activity ID', 128)))];
      const nextVisibility = visibility(data['visibility']);
      await assertNotStravaPublish(env, user.id, ids, nextVisibility);
      const placeholders = ids.map(() => '?').join(', ');
      const result = await env.DB.prepare(
        `UPDATE activities SET visibility = ? WHERE user_id = ? AND id IN (${placeholders})
      AND (SELECT COUNT(*) FROM activities WHERE user_id = ? AND id IN (${placeholders})) = ?`,
      )
        .bind(nextVisibility, user.id, ...ids, user.id, ...ids, ids.length)
        .run();
      if (result.meta.changes !== ids.length) throw new HttpError(404, 'Activity not found.');
      return json({ ok: true, updated: ids.length });
    }
    const activityMatch = /^\/api\/activities\/([^/]+)$/.exec(url.pathname);
    if (activityMatch && method === 'GET') {
      if (auth) requireIdentity(auth, 'activities:read');
      const activity = await visibleActivity(
        env,
        decodedPathPart(activityMatch[1]),
        auth?.user.id || '',
      );
      if (!activity) throw new HttpError(404, 'Activity is private or does not exist.');
      const [withCounts] = await withSocial(env.DB, [activity], auth?.user.id);
      return json({ activity: withCounts });
    }
    if (activityMatch && (method === 'PATCH' || method === 'DELETE')) {
      const identity = requireIdentity(auth, undefined, true);
      const activityId = decodedPathPart(activityMatch[1]);
      if (identity.provider === 'atproto') {
        if (method === 'DELETE') {
          const key = recordKey(activityId, identity.user.id, ACTIVITY_COLLECTION);
          const agent = identity.atprotoAgent;
          if (!agent) throw new HttpError(500, 'AT Protocol session is unavailable.');
          await agent.com.atproto.repo.deleteRecord({
            repo: identity.user.id,
            collection: ACTIVITY_COLLECTION,
            rkey: key,
          });
          await env.DB.batch([
            env.DB.prepare('DELETE FROM atproto_activities WHERE uri = ? AND did = ?').bind(
              activityId,
              identity.user.id,
            ),
            ...deleteActivitySocial(env.DB, activityId),
          ]);
        } else {
          const data = await body(request);
          if (visibility(data['visibility']) !== 'public')
            throw new HttpError(
              400,
              'AT Protocol activities are public and cannot be made private.',
            );
          const exists = await env.DB.prepare(
            'SELECT 1 AS found FROM atproto_activities WHERE uri = ? AND did = ?',
          )
            .bind(activityId, identity.user.id)
            .first();
          if (!exists) throw new HttpError(404, 'Activity not found.');
        }
        return json({ ok: true });
      }
      if (method === 'DELETE') {
        if (!(await deleteGithubActivity(env, identity.user.id, activityId)))
          throw new HttpError(404, 'Activity not found.');
      } else {
        const data = await body(request);
        const changes = await activityChanges(env, identity.user.id, activityId, data);
        // A details edit is checked against the sport it read, so steps computed for a walk are
        // never written onto an activity another request has just made a run.
        const sportGuard = changes.readSport === null ? '' : ' AND sport = ?';
        const result = await env.DB.prepare(
          `UPDATE activities SET ${changes.columns.map((column) => `${column} = ?`).join(', ')}
          WHERE id = ? AND user_id = ?${sportGuard}`,
        )
          .bind(
            ...changes.values,
            activityId,
            identity.user.id,
            ...(changes.readSport === null ? [] : [changes.readSport]),
          )
          .run();
        if (!result.meta.changes) {
          const exists =
            changes.readSport !== null &&
            (await env.DB.prepare('SELECT 1 AS found FROM activities WHERE id = ? AND user_id = ?')
              .bind(activityId, identity.user.id)
              .first());
          // Gone, or deleted since it was read: 404. Still there with another sport: a conflict.
          if (!exists) throw new HttpError(404, 'Activity not found.');
          throw new HttpError(409, 'This activity changed while you were editing. Reload and try again.');
        }
      }
      return json({ ok: true });
    }
    if (url.pathname === '/api/events' && method === 'GET') {
      if (auth) requireIdentity(auth, 'events:read');
      return json({ events: await events(env, auth?.user.id) });
    }
    if (url.pathname === '/api/events' && method === 'POST') {
      const identity = requireIdentity(auth, undefined, true);
      const data = await body(request);
      const fields = eventFields(data);
      const clubId = await eventClub(env.DB, identity.user, data['clubId']);
      if (identity.provider === 'atproto') {
        const id = await saveAtprotoEvent(env, identity, fields, clubId);
        return json({ id }, 201);
      }
      const id = crypto.randomUUID();
      await env.DB.batch([
        env.DB.prepare(
          `INSERT INTO events (id, host_id, title, sport, starts_at, location, description, level, capacity, conference_name, conference_url, club_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(id, identity.user.id, ...fields, clubId),
        env.DB.prepare('INSERT INTO event_attendees (event_id, user_id) VALUES (?, ?)').bind(
          id,
          identity.user.id,
        ),
      ]);
      return json({ id }, 201);
    }
    const attendeeMatch = /^\/api\/events\/([^/]+)\/attendees$/.exec(url.pathname);
    const attendeeEventId = attendeeMatch ? decodedPathPart(attendeeMatch[1]) : '';
    if (attendeeMatch && method === 'GET') {
      const identity = requireIdentity(auth, undefined, true);
      if (attendeeEventId.startsWith('at://')) {
        const event = await env.DB.prepare('SELECT did FROM atproto_events WHERE uri = ?')
          .bind(attendeeEventId)
          .first<{ did: string }>();
        if (!event) throw new HttpError(404, 'Event not found.');
        if (event.did !== identity.user.id)
          throw new HttpError(403, 'Only the host can view event attendees.');
        const attendees = await env.DB.prepare(
          `SELECT name, avatar FROM (
          SELECT u.name AS name, u.avatar AS avatar
          FROM atproto_event_attendees a JOIN users u
            ON a.attendee_id = 'github:' || u.id
          WHERE a.event_uri = ?
          UNION ALL
          SELECT COALESCE(NULLIF(u.name, ''), u.handle, 'AT Protocol member') AS name,
            u.avatar AS avatar
          FROM atproto_event_attendees a LEFT JOIN atproto_accounts u
            ON a.attendee_id = 'atproto:' || u.did
          WHERE a.event_uri = ? AND a.attendee_id LIKE 'atproto:%'
        ) ORDER BY name`,
        )
          .bind(attendeeEventId, attendeeEventId)
          .all<{ name: string; avatar: string }>();
        return json({ attendees: attendees.results });
      }
      const event = await env.DB.prepare('SELECT host_id FROM events WHERE id = ?')
        .bind(attendeeEventId)
        .first<{ host_id: string }>();
      if (!event) throw new HttpError(404, 'Event not found.');
      if (event.host_id !== identity.user.id)
        throw new HttpError(403, 'Only the host can view event attendees.');
      const attendees = await env.DB.prepare(
        `SELECT name, avatar FROM (
        SELECT u.name AS name, u.avatar AS avatar
        FROM event_attendees a JOIN users u ON u.id = a.user_id
        WHERE a.event_id = ?
        UNION ALL
        SELECT COALESCE(NULLIF(u.name, ''), u.handle, 'AT Protocol member') AS name,
          u.avatar AS avatar
        FROM atproto_external_event_attendees a LEFT JOIN atproto_accounts u
          ON a.attendee_id = 'atproto:' || u.did
        WHERE a.event_id = ? AND a.attendee_id LIKE 'atproto:%'
      ) ORDER BY name`,
      )
        .bind(attendeeEventId, attendeeEventId)
        .all<{ name: string; avatar: string }>();
      return json({ attendees: attendees.results });
    }
    const eventMatch = /^\/api\/events\/([^/]+)(\/join)?$/.exec(url.pathname);
    const eventId = eventMatch ? decodedPathPart(eventMatch[1]) : '';
    if (eventMatch && !eventMatch[2] && method === 'PATCH') {
      const identity = requireIdentity(auth, undefined, true);
      const data = await body(request);
      const fields = eventFields(data);
      const updateClub = 'clubId' in data;
      const clubId = updateClub ? await eventClub(env.DB, identity.user, data['clubId']) : null;
      if (eventId.startsWith('at://')) {
        if (identity.provider !== 'atproto')
          throw new HttpError(403, 'Only the AT Protocol event host can edit this event.');
        const key = recordKey(eventId, identity.user.id, EVENT_COLLECTION);
        const event = await env.DB.prepare(
          `SELECT record_json AS record, starts_at AS startsAt, edit_token AS editToken,
          (SELECT COUNT(*) FROM atproto_event_attendees WHERE event_uri = atproto_events.uri) AS attendees
        FROM atproto_events WHERE uri = ? AND did = ?`,
        )
          .bind(eventId, identity.user.id)
          .first<{
            record: string;
            startsAt: string;
            editToken: string | null;
            attendees: number;
          }>();
        if (!event || event.startsAt <= new Date().toISOString())
          throw new HttpError(404, 'Event is no longer available.');
        if (event.attendees > fields[6])
          throw new HttpError(
            409,
            `${event.attendees} people are already going. Capacity can’t be lower than that.`,
          );
        const nextRecord = eventRecord(fields);
        const editToken = crypto.randomUUID();
        const indexed = await env.DB.prepare(
          `UPDATE atproto_events SET record_json = ?, title = ?, sport = ?, starts_at = ?,
          location = ?, description = ?, level = ?, capacity = ?, conference_name = ?, conference_url = ?,
          edit_token = ?
        WHERE uri = ? AND did = ? AND
          (SELECT COUNT(*) FROM atproto_event_attendees WHERE event_uri = ?) <= ?`,
        )
          .bind(
            JSON.stringify(nextRecord),
            ...fields,
            editToken,
            eventId,
            identity.user.id,
            eventId,
            fields[6],
          )
          .run();
        if (!indexed.meta.changes)
          throw new HttpError(409, 'Event capacity changed. Please review the attendee count.');
        try {
          await identity.atprotoAgent!.com.atproto.repo.putRecord({
            repo: identity.user.id,
            collection: EVENT_COLLECTION,
            rkey: key,
            record: nextRecord,
          });
        } catch (error) {
          const previous = JSON.parse(event.record) as Record<string, unknown>;
          await unguardedDatabase(env.DB)
            .prepare(
              `UPDATE atproto_events SET record_json = ?, title = ?, sport = ?, starts_at = ?,
              location = ?, description = ?, level = ?, capacity = ?, conference_name = ?, conference_url = ?,
              edit_token = ?
            WHERE uri = ? AND did = ? AND edit_token = ?`,
            )
            .bind(
              event.record,
              previous['title'],
              previous['sport'],
              previous['startsAt'],
              previous['location'],
              previous['description'],
              previous['level'],
              previous['capacity'],
              previous['conferenceName'] ?? null,
              previous['conferenceUrl'] ?? null,
              event.editToken,
              eventId,
              identity.user.id,
              editToken,
            )
            .run();
          throw error;
        }
        await env.DB.prepare(
          'UPDATE atproto_events SET edit_token = NULL WHERE uri = ? AND did = ? AND edit_token = ?',
        )
          .bind(eventId, identity.user.id, editToken)
          .run();
        if (updateClub)
          await env.DB.prepare('UPDATE atproto_events SET club_id = ? WHERE uri = ? AND did = ?')
            .bind(clubId, eventId, identity.user.id)
            .run();
        return json({ ok: true });
      }
      const id = eventId;
      const event = await env.DB.prepare(
        `SELECT host_id, starts_at, cancelled,
      (SELECT COUNT(*) FROM event_attendees WHERE event_id = events.id) +
      (SELECT COUNT(*) FROM atproto_external_event_attendees WHERE event_id = events.id) AS attendees
      FROM events WHERE id = ?`,
      )
        .bind(id)
        .first<{ host_id: string; starts_at: string; cancelled: number; attendees: number }>();
      if (!event || event.cancelled || event.starts_at <= new Date().toISOString())
        throw new HttpError(404, 'Event is no longer available.');
      if (event.host_id !== identity.user.id)
        throw new HttpError(403, 'Only the host can edit an event.');
      const result = await env.DB.prepare(
        `UPDATE events SET title = ?, sport = ?, starts_at = ?, location = ?, description = ?,
      level = ?, capacity = ?, conference_name = ?, conference_url = ?,
      club_id = CASE WHEN ? THEN ? ELSE club_id END
      WHERE id = ? AND host_id = ? AND cancelled = 0
      AND (SELECT COUNT(*) FROM event_attendees WHERE event_id = ?) +
      (SELECT COUNT(*) FROM atproto_external_event_attendees WHERE event_id = ?) <= ?`,
      )
        .bind(...fields, updateClub ? 1 : 0, clubId, id, identity.user.id, id, id, fields[6])
        .run();
      if (!result.meta.changes)
        throw new HttpError(
          409,
          `${event.attendees} people are already going. Capacity can’t be lower than that.`,
        );
      return json({ ok: true });
    }
    if (eventMatch && method === 'POST') {
      const identity = requireIdentity(auth, undefined, true);
      if (eventId.startsWith('at://')) {
        const event = await env.DB.prepare(
          `SELECT did, starts_at AS startsAt FROM atproto_events WHERE uri = ?`,
        )
          .bind(eventId)
          .first<{ did: string; startsAt: string }>();
        if (!event || event.startsAt <= new Date().toISOString())
          throw new HttpError(404, 'Event is no longer available.');
        if (eventMatch[2]) {
          const data = await body(request);
          if (typeof data['join'] !== 'boolean')
            throw new HttpError(400, 'Specify whether to join or leave.');
          const attendeeId = `${identity.provider}:${identity.user.id}`;
          if (data['join']) {
            if (event.did === identity.user.id)
              throw new HttpError(400, 'As host, cancel the event instead of joining.');
            await env.DB.prepare(
              `INSERT OR IGNORE INTO atproto_event_attendees (event_uri, attendee_id)
            SELECT uri, ? FROM atproto_events WHERE uri = ? AND starts_at > ? AND
              (SELECT COUNT(*) FROM atproto_event_attendees WHERE event_uri = ?) < capacity`,
            )
              .bind(attendeeId, eventId, new Date().toISOString(), eventId)
              .run();
            const joined = await env.DB.prepare(
              'SELECT 1 AS joined FROM atproto_event_attendees WHERE event_uri = ? AND attendee_id = ?',
            )
              .bind(eventId, attendeeId)
              .first();
            if (!joined) throw new HttpError(409, 'This event is full.');
          } else {
            if (event.did === identity.user.id)
              throw new HttpError(400, 'As host, cancel the event instead of leaving.');
            await env.DB.prepare(
              'DELETE FROM atproto_event_attendees WHERE event_uri = ? AND attendee_id = ?',
            )
              .bind(eventId, attendeeId)
              .run();
          }
        } else {
          if (identity.provider !== 'atproto' || event.did !== identity.user.id)
            throw new HttpError(403, 'Only the host can cancel an event.');
          const key = recordKey(eventId, identity.user.id, EVENT_COLLECTION);
          await identity.atprotoAgent!.com.atproto.repo.deleteRecord({
            repo: identity.user.id,
            collection: EVENT_COLLECTION,
            rkey: key,
          });
          await env.DB.prepare('DELETE FROM atproto_events WHERE uri = ? AND did = ?')
            .bind(eventId, identity.user.id)
            .run();
        }
        return json({ ok: true });
      }
      const id = eventId;
      const event = await env.DB.prepare(
        'SELECT host_id, starts_at, cancelled FROM events WHERE id = ?',
      )
        .bind(id)
        .first<{ host_id: string; starts_at: string; cancelled: number }>();
      if (!event || event.cancelled || event.starts_at <= new Date().toISOString())
        throw new HttpError(404, 'Event is no longer available.');
      if (eventMatch[2]) {
        const data = await body(request);
        if (typeof data['join'] !== 'boolean')
          throw new HttpError(400, 'Specify whether to join or leave.');
        if (data['join']) {
          if (identity.provider === 'atproto') {
            await env.DB.prepare(
              `INSERT OR IGNORE INTO atproto_external_event_attendees (event_id, attendee_id)
            SELECT id, ? FROM events WHERE id = ? AND cancelled = 0 AND
              (SELECT COUNT(*) FROM event_attendees WHERE event_id = ?) +
              (SELECT COUNT(*) FROM atproto_external_event_attendees WHERE event_id = ?) < capacity`,
            )
              .bind(`atproto:${identity.user.id}`, id, id, id)
              .run();
          } else {
            await env.DB.prepare(
              `INSERT OR IGNORE INTO event_attendees (event_id, user_id)
            SELECT id, ? FROM events WHERE id = ? AND cancelled = 0 AND
              (SELECT COUNT(*) FROM event_attendees WHERE event_id = ?) +
              (SELECT COUNT(*) FROM atproto_external_event_attendees WHERE event_id = ?) < capacity`,
            )
              .bind(identity.user.id, id, id, id)
              .run();
          }
          const joined =
            identity.provider === 'atproto'
              ? await env.DB.prepare(
                  'SELECT 1 AS joined FROM atproto_external_event_attendees WHERE event_id = ? AND attendee_id = ?',
                )
                  .bind(id, `atproto:${identity.user.id}`)
                  .first()
              : await env.DB.prepare(
                  'SELECT 1 AS joined FROM event_attendees WHERE event_id = ? AND user_id = ?',
                )
                  .bind(id, identity.user.id)
                  .first();
          if (!joined) throw new HttpError(409, 'This event is full.');
        } else {
          if (event.host_id === identity.user.id)
            throw new HttpError(400, 'As host, cancel the event instead of leaving.');
          if (identity.provider === 'atproto') {
            await env.DB.prepare(
              'DELETE FROM atproto_external_event_attendees WHERE event_id = ? AND attendee_id = ?',
            )
              .bind(id, `atproto:${identity.user.id}`)
              .run();
          } else {
            await env.DB.prepare('DELETE FROM event_attendees WHERE event_id = ? AND user_id = ?')
              .bind(id, identity.user.id)
              .run();
          }
        }
      } else {
        if (event.host_id !== identity.user.id)
          throw new HttpError(403, 'Only the host can cancel an event.');
        await env.DB.prepare('UPDATE events SET cancelled = 1 WHERE id = ?').bind(id).run();
      }
      return json({ ok: true });
    }
    if (url.pathname === '/api/tokens' && method === 'GET') {
      const identity = requireIdentity(auth, undefined, true);
      if (identity.provider === 'atproto') {
        const result = await env.DB.prepare(
          `SELECT id, name, scopes, created_at AS createdAt, expires_at AS expiresAt
        FROM atproto_agent_tokens WHERE did = ? ORDER BY created_at DESC`,
        )
          .bind(identity.user.id)
          .all<{
            id: string;
            name: string;
            scopes: string;
            createdAt: string;
            expiresAt: string;
          }>();
        return json({
          tokens: result.results.map((token) => ({ ...token, scopes: JSON.parse(token.scopes) })),
        });
      }
      const result = await env.DB.prepare(
        `SELECT id, name, scopes, created_at AS createdAt, expires_at AS expiresAt
      FROM agent_tokens WHERE user_id = ? ORDER BY created_at DESC`,
      )
        .bind(identity.user.id)
        .all<{ id: string; name: string; scopes: string; createdAt: string; expiresAt: string }>();
      return json({
        tokens: result.results.map((token) => ({ ...token, scopes: JSON.parse(token.scopes) })),
      });
    }
    if (url.pathname === '/api/tokens' && method === 'POST') {
      const identity = requireIdentity(auth, undefined, true);
      const data = await body(request);
      const scopes = data['scopes'];
      if (
        !Array.isArray(scopes) ||
        scopes.length === 0 ||
        !scopes.every((scope) => ALL_SCOPES.includes(scope))
      ) {
        throw new HttpError(400, 'Choose at least one supported permission.');
      }
      const token = `dwm_${secret()}`;
      const id = crypto.randomUUID();
      const createdAt = new Date().toISOString();
      const expiresAt = new Date(Date.now() + 90 * 86400_000).toISOString();
      const tokenHash = await hash(token);
      const name = text(data['name'], 'Agent name', 60);
      const result =
        identity.provider === 'atproto'
          ? await env.DB.prepare(
              `INSERT INTO atproto_agent_tokens (id, did, token_hash, name, scopes, created_at, expires_at)
            SELECT ?, ?, ?, ?, ?, ?, ? WHERE
            (SELECT COUNT(*) FROM atproto_agent_tokens WHERE did = ? AND expires_at > ?) < 10`,
            )
              .bind(
                id,
                identity.user.id,
                tokenHash,
                name,
                JSON.stringify([...new Set(scopes)]),
                createdAt,
                expiresAt,
                identity.user.id,
                createdAt,
              )
              .run()
          : await env.DB.prepare(
              `INSERT INTO agent_tokens (id, user_id, token_hash, name, scopes, created_at, expires_at)
            SELECT ?, ?, ?, ?, ?, ?, ? WHERE
            (SELECT COUNT(*) FROM agent_tokens WHERE user_id = ? AND expires_at > ?) < 10`,
            )
              .bind(
                id,
                identity.user.id,
                tokenHash,
                name,
                JSON.stringify([...new Set(scopes)]),
                createdAt,
                expiresAt,
                identity.user.id,
                createdAt,
              )
              .run();
      if (!result.meta.changes)
        throw new HttpError(400, 'You can have at most ten active agent tokens. Revoke one first.');
      return json({ id, token, expiresAt }, 201);
    }
    const tokenMatch = /^\/api\/tokens\/([^/]+)$/.exec(url.pathname);
    if (tokenMatch && method === 'DELETE') {
      const identity = requireIdentity(auth, undefined, true);
      const tokenId = decodedPathPart(tokenMatch[1]);
      const result =
        identity.provider === 'atproto'
          ? await env.DB.prepare('DELETE FROM atproto_agent_tokens WHERE id = ? AND did = ?')
              .bind(tokenId, identity.user.id)
              .run()
          : await env.DB.prepare('DELETE FROM agent_tokens WHERE id = ? AND user_id = ?')
              .bind(tokenId, identity.user.id)
              .run();
      if (!result.meta.changes) throw new HttpError(404, 'Agent token not found.');
      return json({ ok: true });
    }
    const profileMatch = /^\/api\/profiles\/([^/]+)$/.exec(url.pathname);
    if (profileMatch && method === 'GET') {
      if (auth?.agent) throw new HttpError(403, 'Agent tokens cannot read profiles.');
      const username = decodedPathPart(profileMatch[1]);
      const row = await env.DB.prepare(
        `SELECT id, username, name, avatar, bio, location, sports, visibility
      FROM users WHERE username = ? AND (visibility = 'public' OR id = ?)`,
      )
        .bind(username, auth?.user.id || '')
        .first<UserRow>();
      if (row)
        return json({
          profile: profile(row),
          activities: await withSocial(
            env.DB,
            await profileActivities(env, row.id, auth?.user.id || ''),
            auth?.user.id,
          ),
          social: await profileSocial(env.DB, row.id, auth?.user.id),
        });
      const atprotoRow = await env.DB.prepare(
        `SELECT did AS id, handle AS username, name, avatar, bio, '' AS location,
        sports, 'public' AS visibility
      FROM atproto_accounts WHERE handle = ? OR did = ?
      ORDER BY updated_at DESC, did LIMIT 1`,
      )
        .bind(username, username)
        .first<UserRow>();
      if (!atprotoRow) throw new HttpError(404, 'Profile is private or does not exist.');
      return json({
        profile: { ...profile(atprotoRow), provider: 'atproto' },
        activities: await withSocial(
          env.DB,
          await profileActivities(env, atprotoRow.id, auth?.user.id || ''),
          auth?.user.id,
        ),
        social: await profileSocial(env.DB, atprotoRow.id, auth?.user.id),
      });
    }
    return await social(request, env, auth, url);
  } finally {
    try {
      await releaseQuotaReservation?.release();
      await releaseMutation?.release();
    } catch (error) {
      console.error('Account mutation reservation release failed; it will expire.', error);
    }
  }
}

/** Require an explicit boolean toggle in a social request body. */
function toggle(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') throw new HttpError(400, `${label} must be true or false.`);
  return value;
}

/** Kudos, comments, follows, and clubs. These are browser-only and never available to agent tokens. */
async function social(
  request: Request,
  env: Env,
  auth: Identity | null,
  url: URL,
): Promise<Response> {
  const { method } = request;
  if (
    auth?.agent &&
    /^\/api\/(feed|follows|clubs|activities\/[^/]+\/(kudos|comments))/.test(url.pathname)
  )
    throw new HttpError(403, 'Agent tokens cannot use social features.');
  if (url.pathname === '/api/feed' && method === 'GET') {
    const { user } = requireIdentity(auth, undefined, true);
    if (url.searchParams.get('scope') !== 'following')
      throw new HttpError(400, 'Unsupported feed scope.');
    const feed = await activities(env, '', {
      sql: 'SELECT followee_id FROM follows WHERE follower_id = ?',
      binding: user.id,
    });
    return json({ activities: await withSocial(env.DB, feed, user.id) });
  }
  const kudosMatch = /^\/api\/activities\/([^/]+)\/kudos$/.exec(url.pathname);
  if (kudosMatch && method === 'POST') {
    const { user } = requireIdentity(auth, undefined, true);
    const data = await body(request);
    return json(
      await setKudos(env.DB, user, decodedPathPart(kudosMatch[1]), toggle(data['kudos'], 'Kudos')),
    );
  }
  const commentsMatch = /^\/api\/activities\/([^/]+)\/comments(?:\/([^/]+))?$/.exec(url.pathname);
  if (commentsMatch) {
    const activityId = decodedPathPart(commentsMatch[1]);
    if (!commentsMatch[2] && method === 'GET')
      return json({ comments: await listComments(env.DB, activityId, auth?.user.id) });
    if (!commentsMatch[2] && method === 'POST') {
      const { user } = requireIdentity(auth, undefined, true);
      const data = await body(request);
      return json({ comment: await addComment(env.DB, user, activityId, data['body']) }, 201);
    }
    if (commentsMatch[2] && method === 'DELETE') {
      const { user } = requireIdentity(auth, undefined, true);
      await deleteComment(env.DB, user, activityId, decodedPathPart(commentsMatch[2]));
      return json({ ok: true });
    }
  }
  if (url.pathname === '/api/follows' && method === 'POST') {
    const { user } = requireIdentity(auth, undefined, true);
    const data = await body(request);
    return json(await setFollow(env.DB, user, data['userId'], toggle(data['follow'], 'Follow')));
  }
  if (url.pathname === '/api/clubs' && method === 'GET')
    return json({ clubs: await listClubs(env.DB, auth?.user.id) });
  if (url.pathname === '/api/clubs' && method === 'POST') {
    const { user } = requireIdentity(auth, undefined, true);
    return json({ club: await createClub(env.DB, user, await body(request)) }, 201);
  }
  const clubMatch = /^\/api\/clubs\/([^/]+)(\/membership)?$/.exec(url.pathname);
  if (clubMatch) {
    const slug = decodedPathPart(clubMatch[1]);
    if (!clubMatch[2] && method === 'GET') {
      const club = await findClub(env.DB, slug, auth?.user.id);
      const [members, feed, upcoming] = await Promise.all([
        clubMembers(env.DB, club.id),
        activities(env, '', {
          sql: 'SELECT actor_id FROM club_members WHERE club_id = ?',
          binding: club.id,
        }),
        events(env, auth?.user.id, club.id),
      ]);
      return json({
        club,
        members,
        activities: await withSocial(env.DB, feed, auth?.user.id),
        events: upcoming,
      });
    }
    if (clubMatch[2] && method === 'POST') {
      const { user } = requireIdentity(auth, undefined, true);
      const data = await body(request);
      return json({ club: await setMembership(env.DB, user, slug, toggle(data['join'], 'Join')) });
    }
    if (!clubMatch[2] && method === 'DELETE') {
      const { user } = requireIdentity(auth, undefined, true);
      await deleteClub(env.DB, user, slug);
      return json({ ok: true });
    }
  }
  throw new HttpError(404, 'Endpoint not found.');
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    try {
      const response = await handle(request, env, ctx);
      const secured = new Response(response.body, response);
      secured.headers.set('X-Content-Type-Options', 'nosniff');
      secured.headers.set('Referrer-Policy', 'same-origin');
      secured.headers.set('X-Frame-Options', 'DENY');
      secured.headers.set('Permissions-Policy', 'geolocation=(self), camera=(), microphone=(self)');
      const nonce = secured.headers.get('Content-Type')?.includes('text/html')
        ? secret()
        : undefined;
      if (nonce || !secured.headers.has('Content-Security-Policy')) {
        secured.headers.set(
          'Content-Security-Policy',
          `default-src 'self'; script-src 'self' https://static.cloudflareinsights.com https://cdn.jsdelivr.net blob:${nonce ? ` 'nonce-${nonce}'` : ''}; style-src 'self' 'unsafe-inline'; font-src 'self' https://fonts.gstatic.com; img-src 'self' https://avatars.githubusercontent.com data: blob:; media-src 'self' blob:; connect-src 'self' https://cloudflareinsights.com https://*.elevenlabs.io wss://*.elevenlabs.io; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'`,
        );
      }
      if (nonce) {
        // Cloudflare reads this nonce to authorize its request-specific bot-detection scripts.
        secured.headers.set('Cache-Control', 'no-store');
        secured.headers.delete('ETag');
        secured.headers.delete('Last-Modified');
      }
      if (new URL(request.url).pathname.startsWith('/auth/'))
        secured.headers.set('Cache-Control', 'no-store');
      return secured;
    } catch (error) {
      if (error instanceof HttpError) {
        const response = json({ error: error.message }, error.status);
        for (const [name, value] of Object.entries(error.headers))
          response.headers.set(name, value);
        if (new URL(request.url).pathname === '/mcp' && error.status === 401) {
          response.headers.set(
            'WWW-Authenticate',
            'Bearer realm="devs-who-move MCP", scope="activities:read activities:write events:read"',
          );
        }
        return response;
      }
      console.error(
        'Worker request failed',
        error instanceof Error ? error.message : 'Unknown error',
      );
      return json({ error: 'Something went wrong. Please try again.' }, 500);
    }
  },
  async scheduled(_event, env) {
    await Promise.all([
      purgeDeletedPhotos(env, true),
      purgeExpiredAccountExports(env),
      retryAtprotoDeletion(env),
      retryStravaWebhookEvents(env),
      runStravaLifecycle(env),
      pruneMappedRoutes(env.DB),
    ]);
  },
} satisfies ExportedHandler<Env>;
