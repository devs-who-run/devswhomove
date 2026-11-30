import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';

const appDir = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const require = createRequire(join(appDir, 'package.json'));

/** Every source file the app ships, tests left out. */
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'testing' ? [] : sources(path);
    return /\.ts$/.test(entry.name) && !/\.(test|device)\.ts$/.test(entry.name) ? [path] : [];
  });
}

describe('native modules', () => {
  // Expo autolinks only the packages in apps/mobile/package.json. One installed at the workspace
  // root but missing here still type-checks and bundles, then fails at runtime in a store build.
  test('every Expo package an @ng-native/expo entry needs is a dependency of the app', () => {
    const { dependencies } = JSON.parse(readFileSync(join(appDir, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>;
    };
    const entries = new Set(
      sources(join(appDir, 'src')).flatMap((file) =>
        [...readFileSync(file, 'utf8').matchAll(/['"]@ng-native\/expo\/([a-z-]+)['"]/g)].map(
          (match) => match[1],
        ),
      ),
    );
    expect(entries.size).toBeGreaterThan(0);

    const expoDist = dirname(require.resolve('@ng-native/expo/browser'));
    const missing: string[] = [];
    for (const entry of entries) {
      const code = readFileSync(join(expoDist, `${entry}.js`), 'utf8');
      for (const [, name] of code.matchAll(/require\(['"](expo-[a-z-]+)['"]/g)) {
        if (!dependencies[name]) missing.push(`${name} (for @ng-native/expo/${entry})`);
      }
    }
    expect(missing).toEqual([]);
  });
});
