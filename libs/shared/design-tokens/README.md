# shared-design-tokens

The colour and type tokens for DevsWhoMove, as CSS custom properties.

- `apps/web` imports `src/tokens.css` from `apps/web/src/styles.css`.
- `apps/mobile` (ng-native) loads the same file.

Add or change a token here, never in an app, so web and mobile stay in sync.
Keep this file to custom properties only: ng-native's CSS engine has no DOM,
so element styles belong in each app.
