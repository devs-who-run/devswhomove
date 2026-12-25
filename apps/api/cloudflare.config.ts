import { bindings, defineConfig, triggers } from 'cf/config';

// Secrets (GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET, ATPROTO_OAUTH_PRIVATE_KEY,
// ATPROTO_SESSION_KEY) live in `.dev.vars` locally and as Worker secrets in production.
export default defineConfig({
  worker: {
    name: 'devs-who-move',
    compatibilityDate: '2026-11-03',
    entrypoint: 'src/index.ts',
    observability: {
      enabled: true,
    },
    assets: {
      notFoundHandling: 'single-page-application',
      runWorkerFirst: true,
    },
    triggers: [triggers.scheduled({ schedule: '*/15 * * * *' })],
    env: {
      APP_URL: bindings.text('https://devswhorun.dev/'),
      // D1 migrations live in ./migrations, the default for `cf d1 migrations`.
      DB: bindings.d1({
        name: 'devs-who-move',
        id: 'dbf6f9e3-dd68-413e-8cf0-979319d9d2cc',
      }),
      // Create once with `pnpm cf r2 buckets create devs-who-move-photos`.
      PHOTOS: bindings.r2({ name: 'devs-who-move-photos' }),
      ASSETS: bindings.assets(),
    },
  },
});
