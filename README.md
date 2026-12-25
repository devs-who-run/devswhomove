# Devs Who Move

An Angular 22 application served by a Cloudflare Worker, with D1 persistence. Scaffolded with `create-cloudflare`. The repository is an [Nx](https://nx.dev) workspace:

| Path | Nx project | Contents |
| --- | --- | --- |
| `apps/web` | `web` | Angular application and its static assets (`apps/web/public`) |
| `apps/api` | `api` | Cloudflare Worker, `cloudflare.config.ts` and D1 migrations |
| `apps/vscode-extension` | `vscode-extension` | VS Code movement-nudge extension |
| `libs/shared/models` | `shared-models` | Types and helpers shared by the app and Worker, imported as `@devs-who-move/shared-models` |

The `pnpm` scripts below call Nx, so `pnpm nx <target> <project>` (for example `pnpm nx test api`) works too. Nx caches build, typecheck and test results; `pnpm run affected` runs them only for projects changed since `main`.

## Run locally

Use Node 24+ (see `.nvmrc`) and pnpm 12.16.1, pinned in `package.json`.

```sh
npm install --global pnpm@12.16.1
pnpm install --frozen-lockfile
pnpm run db:local
pnpm start
```

Commit dependency changes with `pnpm-lock.yaml`. Native dependency build scripts are explicitly allowed in `pnpm-workspace.yaml`; review new build-script requests before approving them with `pnpm approve-builds`.

Open http://127.0.0.1:8787. `pnpm start` configures `APP_URL` for this loopback origin. An empty anonymous community shows **explicitly labelled sample content**, never inserted into the database. After sign-in, the app uses only persisted data. API failures display errors rather than falling back to samples.

All asset requests pass through the Worker so every HTML response receives a fresh CSP nonce. Cloudflare JavaScript Detections reads the nonce from the response header and applies it to its injected bot-protection scripts; fixed script hashes cannot work because those scripts vary per request. HTML responses use `Cache-Control: no-store` to prevent nonce reuse. Non-HTML asset bodies and caching remain unchanged. The Worker owns the Content Security Policy; do not add a second CSP to `apps/web/public/_headers` or enable `unsafe-inline` for scripts.

For frontend hot reload, run `pnpm run dev:api` and `pnpm run dev:ui` in separate terminals. `dev:api` configures `APP_URL` as `http://127.0.0.1:4200` for the proxy; open http://127.0.0.1:4200. Use the same `127.0.0.1` host for the app and OAuth callback so the state cookie is sent on the loopback redirect.

## GitHub sign-in

Create a **GitHub OAuth App** (not a GitHub App) with:

- Homepage URL: `http://127.0.0.1:8787`
- Authorization callback URL: `http://127.0.0.1:8787/auth/github/callback`

Copy `.dev.vars.example` to `.dev.vars`, and fill in the client ID and secret. Restart the dev server. Never commit `.dev.vars`.

The Worker does not specify OAuth scopes. For new authorizations, GitHub grants access to public information only. GitHub may reuse previously granted scopes when none are specified; to remove an existing `read:user` grant, revoke the app under GitHub **Settings > Applications > Authorized OAuth Apps** before signing in again. GitHub access tokens are used only during sign-in and not stored. Browser sessions use hashed opaque tokens and HTTP-only, SameSite cookies (Secure on HTTPS), expire in 30 days, and are invalidated on logout. OAuth state is random, cookie-bound and expires in 10 minutes.

For GitHub accounts, new profiles and website-created activities are **private by default**. Activities created using agent API tokens or MCP are **public**. Edit your profile to choose sports, bio, approximate location and public/private visibility. Publishing an individual activity does not override a private profile. Hosting an event is explicitly public even with a private profile. AT Protocol accounts are public-only; see the privacy notes below.

## AT Protocol sign-in and public data

AT Protocol sign-in uses OAuth with PKCE and DPoP. Set `ATPROTO_OAUTH_PRIVATE_KEY` to a base64-encoded PKCS#8 P-256 private key PEM, and `ATPROTO_SESSION_KEY` to a base64-encoded, random 32-byte AES key. Generate local development values with:

```sh
openssl ecparam -name prime256v1 -genkey -noout \
  | openssl pkcs8 -topk8 -nocrypt -outform PEM \
  | base64 | tr -d '\n'
openssl rand -base64 32 | tr -d '\n'
```

Put each result in `apps/api/.dev.vars`, beside `apps/api/cloudflare.config.ts`; never commit either key. A raw PKCS#8 PEM (`BEGIN PRIVATE KEY`) is also accepted for the signing key, but SEC1 keys (`BEGIN EC PRIVATE KEY`) must be converted with `openssl pkcs8 -topk8 -nocrypt`. If a key is malformed, sign-in returns a 503 naming the misconfigured secret. Use separate keys in production and configure them as Worker secrets. The signing key is published only through the OAuth JWKS endpoint; the private key and encrypted OAuth sessions are never published.

An AT Protocol personal data server (PDS) is public storage. Profiles, activities, and hosted events for AT Protocol accounts are public records; a public record can be copied, indexed, or cached by others and deleting it cannot guarantee those copies disappear. Do not publish precise home/work locations, live location or routes, private contact details, health or other sensitive notes, attendance identities, or information you would not want permanently public. The app warns users and requires confirmation before public writes. Photos are not supported for these accounts. RSVP identities and agent tokens remain in Cloudflare and are not written to the PDS.

The PDS is canonical for AT Protocol profiles, activities, and hosted events. Cloudflare D1 holds a validated, bounded read projection for the community feed; synchronization is throttled to once every five minutes and capped at 1,000 records per collection per sync. OAuth state and refresh sessions are encrypted in D1. Never put OAuth signing keys, session-encryption keys, agent tokens, or credentials in PDS records.

## Mobile app sign-in

The mobile app cannot use the browser's `dwm_session` cookie, so it signs in with a PKCE-style handoff that ends in a bearer session. No extra OAuth configuration is needed: GitHub and AT Protocol still call back to the Worker.

1. The app makes a random `verifier` (43–128 characters of `A-Z a-z 0-9 . _ ~ -`) and opens `/auth/github?mobile_challenge=<C>` or `/auth/atproto?handle=<h>&mobile_challenge=<C>` in a browser session, where `C` is base64url(SHA-256(verifier)) without padding. The Worker keeps `C` in a 10-minute HttpOnly `dwm_mobile_challenge` cookie.
2. After the provider callback, the Worker does not set `dwm_session`. It redirects to `devswhomove://auth?code=<code>`, a one-time code that expires in 5 minutes, or to `devswhomove://auth?error=<message>` if sign-in fails.
3. The app sends `POST /api/mobile/session` with `{ "code": "...", "verifier": "..." }` (no Origin header needed). The response is `{ "token": "dws_...", "viewer": { ... } }`, where `viewer` has the same shape as `/api/bootstrap`. Any failure returns 400 `{ "error": "Sign-in expired. Please try again." }`, and a code works only once.
4. The app sends `Authorization: Bearer dws_...` on later requests. These are full sessions, like the browser cookie (unlike `dwm_` agent tokens), expire in 30 days, are stored only as hashes, and end with `POST /api/logout`.

## Included in this slice

- Responsive community feed with sport filters and personal activity view.
- Light, dark, and system themes, with a saved browser preference and live OS-theme updates in system mode.
- Activity logging, distance/time/pace, privacy changes, deletion and agent attribution.
- One optional photo per activity, stored in Cloudflare R2. The browser resizes photos to at most 2048px and re-encodes them as JPEG. The Worker also strips EXIF/GPS, XMP and text metadata from JPEG, PNG and WebP uploads. Photos are only served to people who can see the activity.
- Profiles with sports, editable bio, visibility controls, summaries and a GitHub-style daily contribution calendar, defaulting to the last 12 months with a calendar-year filter.
- Profile tabs separate Activity, Progress, and Account. Progress shows the calendar first; badges, weekly insights, monthly digests/Wrapped, and the code/movement challenge expand on demand. Private sections remain available only on your own signed-in profile.
- Clean Angular routes: `/feed`, `/events`, `/profile`, and `/agents`. `/profile` shows your account or a sign-in prompt, never a sample identity.
- Public profiles have a **Copy profile link** button. GitHub links use `/profile/GITHUB_USERNAME` and AT Protocol links use the account DID. Private profiles return 404 to other users. Cloudflare's SPA fallback supports direct links and refreshes.
- Profile statistics include all visible indexed activities. The activity filter applies to both the list and calendar; the month filter applies only to the list, independently of the calendar's year filter. Rest days remain visible in the calendar, with daily summaries and session-intensity colors. The community feed remains limited to recent activities.
- Public events with local-time display, capacity, host RSVP, joining/leaving, host editing and host cancellation. Hosts cannot lower capacity below the number of people already going. Capacity is enforced in one database statement.
- Optional conference names and HTTPS links on events, including conference runs. These details are public, and AT Protocol events publish them to the host's PDS.
- Private developer insights on your own profile: a last-completed-week training recap and, for GitHub accounts, a public commit/push comparison with kilometres. Both use Monday-to-Monday UTC windows, not a rolling seven days.
- Private **Commit streaks with movement** challenge beside your profile calendar. On demand it checks the last 30 UTC days (including today): any logged activity and a public authored commit on the same day earn a confirmed square. It includes your private activities, independent of calendar filters; the existing activity calendar still uses local days. GitHub search covers public commits on default branches only, can omit unindexed results, and is capped at 300 results. An unconfirmed day is not evidence that you did not commit. The displayed consecutive streak is a confirmed lower bound within this window, ending today or yesterday; refresh after logging. No extra GitHub permissions are requested. AT Protocol accounts cannot use the GitHub challenge.
- **Advent calendar** (`/advent`) offers a daily movement prompt from December 1–25. Each door unlocks on its date in the browser's local time and remains open for the rest of the year. Any logged activity on that day counts toward progress. On recovery days, signed-in users can instead record a recovery check-in; these check-ins are stored only in that browser and do not sync across devices. GitHub users can attach an optional photo when logging an activity; photos are not available for AT Protocol accounts. Each open door has an optional narrated version of its prompt; see [Advent audio](#advent-audio).
- Private **monthly digests** and a yearly **Wrapped** on your own profile, with downloadable 1200×630 share cards (public commits, kilometres, sessions, active days and longest streak). Monthly digests cover any of the last 12 completed UTC calendar months. Wrapped appears automatically every year from December 25 through January 31 (UTC): in December it shows the year to date, and in January the completed previous year; outside that window the API returns 404. Totals include your private activities, so cards are generated only for you (`Cache-Control: private, no-store`) and nothing is posted unless you share them. Native Share is enabled only after the card and summary are prepared; click Share to open your device's share sheet. December commit counts stop at the current time. Commit counts use GitHub's public commit search (default branches of public repositories; may be incomplete) and are unavailable for AT Protocol accounts or when GitHub fails; activity totals still load.
- GitHub OAuth sign-in, D1-backed sessions and origin checks for cookie-authenticated mutations.
- AT Protocol OAuth sign-in with PDS-backed public profiles, activities and hosted events; private RSVP identities and agent tokens remain in Cloudflare.
- Scoped, hashed, expiring and revocable agent bearer tokens, with idempotent private uploads.
- Social features on public content: kudos and comments on public activities, following people with a **Following** feed tab, and open clubs (`/clubs`) with their own feed, member list and club events. See [Social features](#social-features).
- Shareable OpenGraph image cards for public activities, with share links for X, Bluesky, LinkedIn, Mastodon, Facebook and Threads. See [Sharing](#sharing).

Activity lists and summaries currently cover the latest 100 visible sessions. Events show the next 100 upcoming sessions. Event details and host names are public; attendee identities are not exposed.

## Advent audio

Each open door on `/advent` has an audio player that reads its prompt aloud. The clips are static files, `apps/web/public/advent/audio/day-01.mp3` to `day-25.mp3`, generated once with [ElevenLabs](https://elevenlabs.io) text-to-speech and committed. Visitors only download those files, so no visitor data reaches ElevenLabs and playback has no per-visitor cost. Only the fixed prompt text in `apps/web/src/app/advent-challenges.ts` is sent, when you run the script. If a clip is missing or fails to load, the door shows a short note instead of the player; the written prompt is unchanged.

To generate the clips, pick a voice in ElevenLabs and run:

```sh
ELEVENLABS_API_KEY=... ELEVENLABS_VOICE_ID=... pnpm run advent:audio
```

Existing clips are skipped. Add `--force` to regenerate all of them, or `--day 7` for a single day. `ELEVENLABS_MODEL_ID` overrides the default `eleven_multilingual_v2` model. The narration is built from the same title, prompt and gentle option the door shows, so regenerate the affected clips whenever you edit a prompt. Create a restricted ElevenLabs API key for this: give **Text to Speech** access and set every other permission to **No access**. The script calls only the text-to-speech endpoint with the voice ID you pass, so it does not need voice, history, or account access. Set a credit limit on the key; one full run of all 25 prompts is about 3,100 characters. Keep the key out of the repository and delete or rotate it after generating; it is not needed by the Worker or the web app.

## Agent API

Sign in, open **Your agents**, choose permissions and create a token. Copy it once into the agent's secret manager. Tokens expire in 90 days; at most 10 unexpired tokens per account. Token management, changing existing activity visibility, profile privacy and event mutations require a browser session.

Supported scopes: `activities:read`, `activities:write`, `events:read`.
AT Protocol agent tokens can publish public activity records to the account's PDS while its authorization remains valid.

An HTTP-capable agent can upload a session:

```sh
curl "$DWM_URL/api/activities" \
  -H "Authorization: Bearer $DWM_TOKEN" \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: training-session-2026-11-04' \
  --data '{
    "title": "Before standup",
    "sport": "Running",
    "occurredAt": "2026-11-04T07:30:00Z",
    "duration": 31,
    "distance": 5,
    "notes": "Easy effort. Felt good."
  }'
```

To attach a photo, send the raw image bytes (JPEG, PNG or WebP, at most 5 MB). Location and other embedded metadata are removed before storage:

```sh
curl -X PUT "$DWM_URL/api/activities/$ACTIVITY_ID/photo" \
  -H "Authorization: Bearer $DWM_TOKEN" \
  -H 'Content-Type: image/jpeg' \
  --data-binary @session.jpg
```

`duration` is minutes; `distance` is optional and measured in kilometres. Times are ISO 8601, stored in UTC. Sports: `Running`, `Cycling`, `Tennis`, `Walking`, `Swimming`, `Strength`, `Other`. Agent uploads are always public, even if an older client sends `"visibility": "private"`. A private GitHub profile still hides its activities from other people. Existing activities are not changed.

For GitHub accounts, reusing an idempotency key with the same validated payload returns the original ID; a different payload returns 409. Agents should supply a stable key per session to avoid duplicate imports. Idempotency keys are not supported for AT Protocol activities and are rejected rather than silently ignored.

To import up to 100 activities in one request (maximum JSON body: 1 MiB), use `POST /api/activities/bulk`:

```sh
curl "$DWM_URL/api/activities/bulk" \
  -H "Authorization: Bearer $DWM_TOKEN" \
  -H 'Content-Type: application/json' \
  --data '{
    "activities": [
      {
        "title": "Morning run",
        "sport": "Running",
        "occurredAt": "2026-11-04T07:30:00Z",
        "duration": 31,
        "distance": 5,
        "idempotencyKey": "training-session-2026-11-04"
      }
    ]
  }'
```

Bulk requests return HTTP 200 with ordered, zero-based per-item results, for example
`{"results":[{"index":0,"status":201,"id":"..."},{"index":1,"status":400,"error":"..."}]}`.
Valid activities are saved even when other items fail validation or conflict with an
idempotency key. A replay has item status 200; an idempotency conflict has item
status 409. Use each item's `idempotencyKey`, not an `Idempotency-Key` header for
the whole batch. Authentication, scope, malformed body and batch-size failures
reject the request before any activities are saved.

| Endpoint                                             | Permission                                                                  |
| ---------------------------------------------------- | --------------------------------------------------------------------------- |
| `GET /api/activities`                                | `activities:read` — own recent sessions only                                |
| `POST /api/activities`                               | `activities:write` — public sessions                                        |
| `POST /api/activities/bulk`                          | `activities:write` — 1–100 public sessions                                  |
| `PUT /api/activities/:id/photo`                      | `activities:write` — own sessions (GitHub only)                             |
| `DELETE /api/activities/:id/photo`                   | `activities:write` — own sessions (GitHub only)                             |
| `GET /api/events`                                    | `events:read` — upcoming public events                                      |
| `GET /api/insights/weekly`                           | `activities:read` — own weekly aggregate totals                             |
| `GET /api/insights/github`                           | GitHub browser session — public GitHub comparison                           |
| `GET /api/insights/code-movement`                    | GitHub browser session — private challenge dates                            |
| `GET /api/insights/recap?type=monthly&month=YYYY-MM` | Browser session — private monthly digest (defaults to last completed month) |
| `GET /api/insights/recap?type=wrapped`               | Browser session — private Wrapped, December 25–January 31 only              |
| `GET /api/insights/recap/card.png?type=…`            | Browser session — private share-card PNG for the same recap                 |

## Social features

- **Kudos and comments** appear on public activities from public profiles. Comments are up to 500 characters; the author or the activity owner can delete them. Kudos and comments are removed with the activity.
- **Follow** people from their public profile. The **Following** feed tab shows recent public activities from people you follow.
- **Clubs** are open: anyone with a public profile can create or join one, and the creator can delete it. A club page shows its members' recent public activities, its upcoming events and its members. Members can attach their own events to the club.

Giving kudos, commenting, following and joining or creating clubs require a **public profile**. If your profile becomes private, your past kudos, comments, follows and memberships are hidden but kept. Private activities never show social controls, counts or comments. Agent tokens cannot use the social endpoints.

| Endpoint                                   | Purpose                                                 |
| ------------------------------------------ | ------------------------------------------------------- |
| `GET /api/feed?scope=following`            | Recent public activities from people you follow         |
| `POST /api/activities/:id/kudos`           | `{ "kudos": true \| false }`                            |
| `GET`/`POST /api/activities/:id/comments`  | List comments or add `{ "body": "..." }`                |
| `DELETE /api/activities/:id/comments/:cid` | Comment author or activity owner                        |
| `POST /api/follows`                        | `{ "userId": "...", "follow": true \| false }`          |
| `GET`/`POST /api/clubs`                    | List clubs or create `{ name, description, sport }`     |
| `GET`/`DELETE /api/clubs/:slug`            | Club detail (feed, events, members) or delete (creator) |
| `POST /api/clubs/:slug/membership`         | `{ "join": true \| false }`                             |

Social features require migration `0006_social.sql`. Photo cleanup queues replaced or deleted objects for removal from R2, retries failures on a schedule, and defers removal while an account export is active. Account deletion recovery, its credential-free failure audit, and recoverable AT Protocol event edits require migrations `0010_account_deletion_recovery.sql`, `0011_account_deletion_failure_audit.sql`, and `0012_atproto_event_edit_tokens.sql`. Run `pnpm run db:local` locally and `pnpm run db:remote` before deploying.

## Sharing

Every public activity on a public profile has a **Share** button next to kudos and comments. It previews the card and offers:

- Share links for X, Bluesky, LinkedIn, Facebook (Meta) and Threads (Meta).
- Mastodon: enter your server (for example `mastodon.social`). It is saved in this browser only.
- **Copy link**, **Download image**, and the device share sheet where the browser supports it.

The home and app pages, including shared profiles, use the default branded social image. The shared activity link is `/activities/:id`. The Worker adds OpenGraph and `summary_large_image` Twitter tags to that page so networks show a large preview. The image comes from `GET /api/activities/:id/card.png`, a 1200×630 PNG rendered in the Worker. It is drawn as SVG using the site logo in `apps/web/public/brand/icon.svg` and rasterised with `@resvg/resvg-wasm`. DM Sans and Manrope are bundled in `apps/api/src/fonts` under the SIL Open Font License.

An agent-readable site guide is available at `/llms.txt`; `/llm.txt` redirects to it.

Cards only exist for public activities on public profiles. Private activities, and public activities on private profiles, return 404 and their pages get no preview tags. Cards show the name, handle, title, sport, date and metrics. They never include notes or photos. Cards are cached for 10 minutes and the cache key changes when the card's content, design version, or logo changes. Bump `SHARE_CARD_DESIGN_VERSION` when changing the card design or logo to refresh browser previews. Networks keep their own copy, so a preview that was already posted may stay visible after the activity is made private.

## Developer insights

The weekly recap compares the last completed UTC week with the preceding week.
It includes session counts, minutes, kilometres, active days and per-sport totals,
including your private activities. It is not limited to the recent community
feed. AT Protocol totals reflect the validated records indexed in Cloudflare,
and retain the PDS synchronization limits described above.

The GitHub card uses your signed-in username to read public GitHub push events
and search for commits authored during the week. Commit search covers only
default branches of public repositories and may miss unindexed results; pushes
are a separate measure with a limited event history. Neither is a complete
count of GitHub contributions. The app does not retain OAuth tokens, request
additional permissions, or include private repositories. GitHub's event and
search APIs have separate rate limits; failures are shown in the card.

The in-app recap is a factual summary, not AI-generated coaching. To get an
AI-written recap, explicitly ask your connected MCP agent to call
`get_weekly_recap` with an `activities:read` token and summarize the returned
totals, dates and coverage limits. That supplies aggregate training data to the
agent you chose; no model provider or API key is configured in this app. The
tool does not return activity notes, titles or locations.

## MCP server

The app also exposes a stateless MCP server at `POST /mcp`, using the
2026-07-28 Streamable HTTP protocol. Configure an MCP client with the app URL
and an existing scoped agent token:

```json
{
  "mcpServers": {
    "devs-who-move": {
      "url": "https://devswhorun.dev/mcp",
      "headers": {
        "Authorization": "Bearer dwm_YOUR_TOKEN"
      }
    }
  }
}
```

The server implements `server/discover`, `tools/list` and `tools/call`.
Clients that still open with the `initialize` handshake (protocol versions
2025-03-26, 2025-06-18 and 2025-11-25, used by Claude Code and other current
clients) are also served: requests without 2026-07-28 `_meta` get `initialize`,
`ping`, `tools/list` and `tools/call` without the `Mcp-Method` / `Mcp-Name`
header checks, and the same token scopes apply. It
exposes `list_activities` / `get_weekly_recap` (`activities:read`), `create_activity` / `create_activities`
(`activities:write`) and `list_upcoming_events` (`events:read`) according to
the token's scopes. `create_activities` accepts the same `activities` array as
the bulk API and returns the same per-item results. Agent-created activities are public; activity
validation, idempotency and token revocation use the same API and storage as
other agents. MCP connections use the existing bearer tokens; MCP OAuth
authorization is not implemented.

### Garmin import skill

The repository ships a shareable agent skill at
[`.claude/skills/garmin-import/SKILL.md`](.claude/skills/garmin-import/SKILL.md).
It is a plain Markdown file with `name` / `description` front matter, so it is
not tied to one agent.

Each run imports **yesterday's local calendar day** from Garmin Connect through
the `create_activities` MCP tool, using `garmin-<activityId>` as the
idempotency key so re-runs report items as already present instead of
duplicating them. It does not backfill missed days, and can be run on demand
or scheduled daily.

Requirements:

- The MCP server above, configured with an agent token that has
  `activities:write`, for a **GitHub account** (AT Protocol activities reject
  idempotency keys).
- Node 18 or later.
- A Garmin Personal API key, supplied through the environment's secret manager
  as `GARMIN_API_KEY`, or a 1Password secret reference in
  `GARMIN_OP_REFERENCE` (for example `op://<vault>/<item>/credential`, read
  with the `op` CLI). `GARMIN_API_KEY` takes precedence.
- The agent's local timezone set to the user's timezone.

Imported activities are public, so only run it, especially unattended, once
the user has authorized public uploads. The skill only creates activities: it
never edits or deletes existing ones, and sends no notes, routes or other
health data.

#### Use it with any agent

The agent needs three things: the DevsWhoRun MCP server, a shell that can run
`node`, and the Garmin secret in its environment.

1. **Connect the MCP server.** Add the `devs-who-move` server from
   [MCP server](#mcp-server) to your agent's MCP configuration, with an agent
   token created in **Your agents** with the `activities:write` scope. The
   JSON shape above works for most clients; agents that only support local
   (stdio) servers need an HTTP-to-stdio bridge.
2. **Provide the secret.** Set `GARMIN_API_KEY` (or `GARMIN_OP_REFERENCE`) in
   the environment the agent's shell runs in, using its secret or
   environment-variable settings. Do not paste the key into a prompt, chat or
   file.
3. **Load the instructions.**
   - **Claude Code** loads the skill automatically in this repo; run
     `/garmin-import`. To use it in other projects, copy the `garmin-import`
     folder into `~/.claude/skills/`.
   - **Agents that support skills (`SKILL.md` folders)**: copy the
     `garmin-import` folder into that agent's skills directory, then ask it to
     run the `garmin-import` skill.
   - **Any other agent**: point it at the file or paste its contents as the
     task, for example: *"Follow the instructions in
     `.claude/skills/garmin-import/SKILL.md` to import yesterday's Garmin
     activities, and report the counts."* Add the file to the agent's project
     instructions (such as `AGENTS.md`) if it should always know about it.
4. **Schedule it (optional).** Use the agent's scheduled or recurring task
   feature, or a cron job that starts the agent non-interactively with the
   prompt above, once a day after midnight in your timezone. Confirm the user
   has authorized unattended public uploads first. Missed days are not
   backfilled.

Check the agent's report after each run: it lists the date and how many
activities were imported, already present, or failed.

## VS Code movement nudges

The local extension in `apps/vscode-extension/` suggests a walk after sustained editing in a focused VS Code window. It counts time between edits to visible documents, resets after five minutes without edits or when the window loses focus, and starts a fresh session after each reminder. It does not monitor terminal activity or record code, filenames, or timing data remotely. Each window tracks its own session. Adjust or disable reminders in VS Code settings (`devsWhoMove.reminderMinutes`, `devsWhoMove.idleMinutes`, and `devsWhoMove.enabled`).

To try it, open `apps/vscode-extension/` in VS Code and press **F5** to launch an Extension Development Host. Alternatively, package it with `npx @vscode/vsce package` from that directory and install the resulting VSIX using **Extensions: Install from VSIX**. In the extension host, create an agent token with `activities:write` in **Your agents**, then run **Devs Who Move: Set Agent Token** from the Command Palette. The token is stored in VS Code secret storage; use **Devs Who Move: Remove Agent Token** to remove it. `devsWhoMove.serverUrl` defaults to the production server; use an HTTPS origin, or HTTP localhost for local development.

A reminder never logs exercise by itself. After completing a walk, choose **Log a completed walk** on the reminder or run **Devs Who Move: Log a Completed Walk**, enter its duration, and explicitly confirm the public upload. The start time is estimated from the confirmation time and duration. Uploads use the existing agent API and bearer token, so the activity is also available through MCP with an appropriately scoped token. Agent-created activities are public; a private GitHub profile still hides its activities from others, and AT Protocol records are public. No location, notes, or distance are sent. If an upload times out or the server returns an error, check your activities before retrying to avoid duplicates; AT Protocol does not support idempotency keys.

## Importing activities

Signed-in GitHub accounts can import workouts on the **Profile → Account** tab. Every import is **private**, keeps only the sport, start time, duration and distance, and is de-duplicated: the same workout from a watch, the phone and Strava is stored once (same sport, starting within two minutes). Imported activities are labelled with their source. AT Protocol accounts cannot import, because their activities are public PDS records.

**Garmin and Apple Health files** are read in the browser; GPS routes, heart rate and other health samples never leave the device. Accepted uploads are `.fit`, `.gpx` and `.tcx` files (optionally `.gz`), Apple Health's `export.zip` or `export.xml`, and ZIP archives of workout files such as a Garmin Connect or Strava account export. Summaries are sent to `POST /api/imports` in batches of up to 200. Garmin's [Personal API](https://developer.garmin.com/gc-developer-program/personal/personal-api/) is for an individual's own data and is not intended for multi-user apps; live Garmin sync would need approval for the Garmin Connect Developer Program. Apple Health has no web API.

**Strava** uses OAuth with the `activity:read_all` scope. Connecting imports your history in pages of 200 (the browser continues until it is complete), and a webhook imports new activities and removes ones you delete on Strava. Strava's API agreement only allows showing an athlete's Strava data to that athlete while they stay connected, so Strava imports cannot be made public and are not kept indefinitely: every Strava import records when Strava last returned it (`fetched_at`), the cron trigger re-fetches each athlete's history every four days (ten athletes and two pages each per run), and imports not re-confirmed are deleted with their kudos, comments and photos before they are seven days old (the purge starts at six and a half days, up to 5,000 rows per cron run). This also removes activities deleted on Strava. Disconnecting or deleting your account deletes every Strava import here immediately and asks Strava to revoke the app's access; that revocation is best effort, and local deletion does not depend on it. When Strava confirms that access was revoked (a webhook verified against Strava, or a rejected refresh token), the imports are deleted too, and reconnecting a different Strava athlete deletes the previous athlete's imports. A Strava import you delete here is not brought back by the re-fetch; disconnecting and reconnecting Strava clears that list and re-imports it. Refresh tokens are AES-GCM encrypted in D1 with `STRAVA_TOKEN_KEY`, and the data export includes the connection without tokens.

To enable Strava, create an API application at https://www.strava.com/settings/api with the authorization callback domain of `APP_URL` (`127.0.0.1` locally), then add to `.dev.vars` or as Worker secrets:

```sh
STRAVA_CLIENT_ID=...
STRAVA_CLIENT_SECRET=...
STRAVA_TOKEN_KEY=$(openssl rand -base64 32)
STRAVA_WEBHOOK_VERIFY_TOKEN=$(openssl rand -hex 16)
```

Register the webhook once per deployment. It must be reachable from Strava over HTTPS:

```sh
curl -X POST https://www.strava.com/api/v3/push_subscriptions \
  -F client_id=$STRAVA_CLIENT_ID -F client_secret=$STRAVA_CLIENT_SECRET \
  -F callback_url=https://YOUR_ORIGIN/webhooks/strava -F verify_token=$STRAVA_WEBHOOK_VERIFY_TOKEN
```

Strava does not sign webhook events, so the Worker treats them as hints and checks them with the athlete's own token: new activities are re-read from Strava, an imported activity is deleted only once Strava no longer returns it, and a connection is dropped only once Strava rejects the token. Events for connected athletes are stored in D1 before they are acknowledged and retried with backoff from the existing cron trigger, so a transient failure does not drop a deletion. Optionally set `STRAVA_SUBSCRIPTION_ID` to the returned subscription ID to reject events for any other subscription. Apply all pending D1 migrations before deploying (`pnpm run db:remote`); Strava needs `0013_activity_imports.sql` through `0016_strava_tombstones_and_retry.sql`.

For local testing without a Strava app, set `STRAVA_API_ORIGIN` to a mock server that implements `/oauth/authorize`, `/oauth/token`, `/oauth/deauthorize`, `/api/v3/athlete/activities` and `/api/v3/activities/:id`. Leave it unset in production.

## Deploy

Run the [Cloudflare CLI](https://github.com/cloudflare/cf) (`cf`) through Nx with `pnpm cf <command>` (short for `pnpm nx run api:cf -- <command>`). Nx runs it from `apps/api`, so it always uses `apps/api/cloudflare.config.ts`, `apps/api/.dev.vars` and the local state in `apps/api/.cloudflare`, wherever you start it. `cf dev` and `cf deploy` still use Wrangler underneath, and `apps/api/wrangler.config.ts` holds the settings cf's config doesn't cover yet (module rules and the assets directory). D1 commands take the database ID rather than its name, for example `pnpm cf d1 query dbf6f9e3-dd68-413e-8cf0-979319d9d2cc --sql "SELECT 1"`. cf has no live-tail command yet, so use `pnpm --filter api exec wrangler tail devs-who-move` for that (it needs the Worker name, since the Wrangler config no longer has it).

```sh
pnpm cf auth login
pnpm cf d1 create --name devs-who-move
pnpm cf r2 buckets create --name devs-who-move-photos
```

Set the returned database ID as `DB`'s `id` in `apps/api/cloudflare.config.ts` and in the `db-local`/`db-remote` targets in `apps/api/project.json` and `.github/workflows/d1-migrations.yml`. Set `APP_URL` there to the final **HTTPS** origin. Create a separate production GitHub OAuth App with that origin and `/auth/github/callback`.

Each `secrets update` command asks for the value, so it stays out of your shell history:

```sh
pnpm cf workers secrets update GITHUB_CLIENT_ID --worker devs-who-move --type secret_text
pnpm cf workers secrets update GITHUB_CLIENT_SECRET --worker devs-who-move --type secret_text
pnpm cf workers secrets update ATPROTO_OAUTH_PRIVATE_KEY --worker devs-who-move --type secret_text
pnpm cf workers secrets update ATPROTO_SESSION_KEY --worker devs-who-move --type secret_text
pnpm run db:remote   # also run after pulling new migrations
pnpm run deploy
```

If Cloudflare deploys this repository from Git (Workers Builds), set its deploy command to `pnpm run deploy`, which builds `web` and then deploys `api`.

Do not deploy with the placeholder database ID or localhost `APP_URL`. No deployment or remote database changes are performed by local setup.

## Checks

```sh
pnpm run build
pnpm run typecheck
pnpm test
pnpm run test:worker
pnpm run test:shared
pnpm run test:extension
```

Worker integration tests run in an isolated Miniflare runtime with real D1 SQL, not mocked database responses. They do not use your local or production database. Live GitHub sign-in requires OAuth credentials and is not exercised against GitHub by the automated suite.

## Abuse and rate controls

Worker API routes use fixed-window limits stored in D1. Authenticated requests
are limited per account and, when Cloudflare supplies `CF-Connecting-IP`, per
client IP. OAuth starts and callbacks are limited by client IP. The Worker stores
SHA-256 bucket identifiers rather than raw account IDs or IP addresses, and
reuses each bucket row across windows. A rejected request returns HTTP 429 with
`Retry-After` seconds.

| Request class                                       | Per account | Per client IP | Window     |
| --------------------------------------------------- | ----------- | ------------- | ---------- |
| OAuth start and callback (GitHub, AT Proto, Strava) | —           | 10            | 10 minutes |
| Activity writes, profile edits, visibility changes  | 60          | 120           | 1 hour     |
| Bulk activity imports                               | 10          | 30            | 1 hour     |
| File imports and Strava sync (200 per request)      | 120         | 240           | 1 hour     |
| Photo uploads and deletes                           | 10          | 30            | 1 hour     |
| Comments                                            | 30          | 120           | 1 hour     |
| Other social actions                                | 120         | 300           | 1 hour     |
| Event and RSVP mutations                            | 60          | 180           | 1 hour     |
| Other API mutations, including token management     | 120         | 300           | 1 hour     |
| API reads                                           | 600         | 1,200         | 1 hour     |
| MCP requests                                        | —           | 1,200         | 1 hour     |

The account limit also applies to agent-token writes and MCP tool calls that
create or update records. Bulk import requests count once toward the limit;
the API's existing 100-item batch cap still applies. Limits are shared across
all sessions and agents for one account. These controls provide basic abuse
friction; they are not a substitute for monitoring, account moderation, or
operational retention policies.

The limits use fixed windows, so short bursts can cross a window boundary. Apply
migration `0008_rate_limits.sql` locally and remotely with the normal D1 migration
commands before running or deploying the updated Worker.

## Deliberately not yet included

Follow approvals, private clubs, notifications, multiple photos or video, GPS/routes, live Garmin sync, event waitlists/recurrence, configurable goals, and agent OAuth. Public/private means **everyone or only you**, not followers-only. Before a public launch, add account deletion/export and operational retention policies.

Cloudflare C3's Angular template currently assumes SSR during its final configuration. This app deliberately uses static Angular assets and a dedicated API Worker; its entry point and assets directory are set explicitly in `apps/api/cloudflare.config.ts` and `apps/api/wrangler.config.ts`.
