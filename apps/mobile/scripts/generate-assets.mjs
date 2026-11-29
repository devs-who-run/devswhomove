// Render the app icon, Android adaptive/monochrome icons and the splash image from the web
// app's brand icon, so the phone app and the site share one mark.
//
//   node apps/mobile/scripts/generate-assets.mjs
//
// Reads apps/web/public/brand/icon.svg and writes PNGs to apps/mobile/assets/.
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { initWasm, Resvg } from '@resvg/resvg-wasm';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../..');
const out = resolve(here, '../assets');
const source = readFileSync(resolve(root, 'apps/web/public/brand/icon.svg'), 'utf8');

await initWasm(readFileSync(resolve(root, 'node_modules/@resvg/resvg-wasm/index_bg.wasm')));

// The brand icon is a rounded green tile with the mark (three rings and a chevron) on it.
const tile = /<rect width="512" height="512" rx="112" fill="(#[0-9a-f]{6})"\/>/i.exec(source);
const mark = /<g transform="[^"]*">([\s\S]*)<\/g><\/svg>/.exec(source);
if (!tile || !mark) throw new Error('apps/web/public/brand/icon.svg no longer has the expected tile and mark');
const brand = tile[1];
const glyph = mark[1];

/** The mark scaled about the centre of a 512 canvas: 1 fills it as the brand icon does. */
const scaled = (scale, body = glyph) =>
  `<g transform="translate(256 256) scale(${scale}) translate(-256 -256)">${body}</g>`;

const svg = (body, background = '') =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">${background}${body}</svg>`;

function png(name, markup, size) {
  const image = new Resvg(markup, { fitTo: { mode: 'width', value: size } }).render().asPng();
  writeFileSync(resolve(out, name), image);
  console.log(`wrote assets/${name} (${size}x${size})`);
}

mkdirSync(out, { recursive: true });

// iOS and store listing: full-bleed square, no transparency. The platform rounds the corners.
png('icon.png', svg(scaled(1), `<rect width="512" height="512" fill="${brand}"/>`), 1024);

// Android adaptive icon: the mark alone, inside the 66% safe zone, on the brand colour that
// app.json gives as backgroundColor. The launcher masks it to a circle, squircle or square.
png('adaptive-icon.png', svg(scaled(0.62)), 1024);

// Android 13+ themed icon: one colour on transparent; the launcher tints it.
png('monochrome-icon.png', svg(scaled(0.62, glyph.replace(/stroke="#[0-9a-f]{6}"/gi, 'stroke="#ffffff"'))), 1024);

// Splash: the mark on the brand colour, which app.json gives as the splash background.
png('splash-icon.png', svg(scaled(0.9)), 1024);

// Google Play feature graphic (1024x500): the horizontal lockup and a line of copy on brand green.
const lockup = readFileSync(resolve(root, 'apps/web/public/brand/lockup_horizontal_dark.svg'), 'utf8');
const fonts = ['DMSans-Regular.ttf', 'DMSans-SemiBold.ttf'].map(
  (name) => new Uint8Array(readFileSync(resolve(root, 'libs/shared/design-tokens/fonts', name))),
);
const lockupBody = lockup.replace(/^<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '');
const feature = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 500" width="1024" height="500">
  <rect width="1024" height="500" fill="${brand}"/>
  <svg x="140" y="110" width="744" height="180" viewBox="0 0 786 190">${lockupBody}</svg>
  <text x="512" y="352" text-anchor="middle" font-family="DM Sans" font-size="34" fill="#cfe0d5">Log runs, rides and walks. Move with other developers.</text>
</svg>`;
const storeOut = resolve(here, '../store');
mkdirSync(storeOut, { recursive: true });
writeFileSync(
  resolve(storeOut, 'feature-graphic.png'),
  new Resvg(feature, { fitTo: { mode: 'width', value: 1024 }, font: { fontBuffers: fonts, defaultFontFamily: 'DM Sans', loadSystemFonts: false } })
    .render()
    .asPng(),
);
console.log('wrote store/feature-graphic.png (1024x500)');
