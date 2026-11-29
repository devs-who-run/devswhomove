# shared-design-tokens

The colour and type tokens for DevsWhoMove, as CSS custom properties.

- `apps/web` imports `src/tokens.css` from `apps/web/src/styles.css`.
- `apps/mobile` (ng-native) loads the same file.

Add or change a token here, never in an app, so web and mobile stay in sync.
Keep this file to custom properties only: ng-native's CSS engine has no DOM,
so element styles belong in each app.

## Fonts

`fonts/` holds the DM Sans and Manrope files (SIL OFL, licences beside them). The Worker
embeds them in share cards (`apps/api/src/share-render.ts`) and the mobile app registers them
from `apps/mobile/src/global.css`. The web app loads the same families from Google Fonts.
