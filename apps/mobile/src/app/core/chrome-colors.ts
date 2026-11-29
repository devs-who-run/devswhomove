/**
 * Colours for native chrome that CSS cannot reach: the header and tab bars, which take plain
 * values at provider time. Copied from libs/shared/design-tokens/src/tokens.css;
 * `chrome-colors.test.ts` fails if they drift.
 */
export const CHROME_COLORS = {
  light: { page: '#f6f7f3', surface: '#fff', text: '#1f2d27', brand: '#234d3c', muted: '#5f6b62' },
  dark: {
    page: '#0e1814',
    surface: '#16231d',
    text: '#edf3ee',
    brand: '#c9e88f',
    muted: '#b3c2b8',
  },
} as const;
