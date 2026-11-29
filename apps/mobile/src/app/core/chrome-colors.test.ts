import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { CHROME_COLORS } from './chrome-colors.ts';

const css = readFileSync(
  fileURLToPath(
    new URL('../../../../../libs/shared/design-tokens/src/tokens.css', import.meta.url),
  ),
  'utf8',
);
const [light, dark] = css.split(/html:root\[data-theme='dark'\],\s*\.dark\s*\{/);

function token(block: string, name: string): string {
  const match = new RegExp(`--${name}:\\s*([^;]+);`).exec(block);
  if (!match) throw new Error(`--${name} not found`);
  return match[1]!.trim();
}

test.each(['light', 'dark'] as const)('%s chrome colours match the shared tokens', (scheme) => {
  const block = scheme === 'light' ? light! : dark!;
  for (const [name, value] of Object.entries(CHROME_COLORS[scheme]))
    expect(value, `--${name}`).toBe(token(block, name));
});
