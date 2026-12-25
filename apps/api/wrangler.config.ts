import { defineWranglerConfig } from 'wrangler/experimental-config';

// Settings cf's config doesn't cover yet; cf passes them to the Wrangler dev server and build.
export default defineWranglerConfig({
  // Share-card fonts and logo are bundled as modules; the resvg WASM uses the default CompiledWasm rule.
  rules: [
    { type: 'Data', globs: ['**/*.ttf'], fallthrough: true },
    { type: 'Text', globs: ['**/*.svg?raw'], fallthrough: true },
  ],
  assetsDirectory: '../../dist/apps/web/browser',
});
