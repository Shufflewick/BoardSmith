import { it, expect } from 'vitest';

const sources = import.meta.glob<string>(
  ['/src/ui/**/*.{ts,vue}', '/src/stepped/ui/**/*.{ts,vue}', '/src/cli/dev-host/**/*.{ts,vue}', '!**/*.test.ts', '!**/*.test-helper.ts'],
  { query: '?raw', import: 'default', eager: true },
);

// A game listening page-wide skips a handled Escape, so every Escape BoardSmith acts on goes through handleEscape (#1524).
it('no UI, stepped UI or dev host source reads the Escape key except through handleEscape', () => {
  const readers = Object.entries(sources)
    .filter(([path, text]) => !path.endsWith('/src/ui/utils/escape.ts') && /['"]Escape['"]|@key(?:down|up)\.esc/.test(text))
    .map(([path]) => path);
  expect(Object.keys(sources).length).toBeGreaterThan(40);
  expect(readers).toEqual([]);
});
