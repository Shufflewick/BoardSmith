import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Links the files this check reads, so `vitest run --changed` runs it when only one changes; nothing loads (#1504).
import.meta.glob(['/src/ui/components/{GameShell,PlayShell}.vue', '/src/ui/world/WorldShell.vue']);

const HERE = dirname(fileURLToPath(import.meta.url));

const SHELLS = [
  join(HERE, 'GameShell.vue'),
  join(HERE, 'PlayShell.vue'),
  join(HERE, '..', 'world', 'WorldShell.vue'),
];

function template(path: string): string {
  const source = readFileSync(path, 'utf8');
  const start = source.indexOf('<template>');
  const end = source.lastIndexOf('</template>');
  expect(start, `${path} has no <template>`).toBeGreaterThan(-1);
  return source.slice(start, end);
}

describe.each(SHELLS)('%s', (path) => {
  it('opens and closes every comment it contains', () => {
    const tpl = template(path);
    let depth = 0;
    for (const match of tpl.matchAll(/<!--|-->/g)) {
      depth += match[0] === '<!--' ? 1 : -1;
      expect(
        depth,
        `an unopened "-->" near template line ${tpl.slice(0, match.index).split('\n').length}: ` +
        'the comment above it lost its opener, so its prose renders as text on the page',
      ).toBeGreaterThanOrEqual(0);
    }
    expect(depth, 'a comment was opened and never closed').toBe(0);
  });
});
