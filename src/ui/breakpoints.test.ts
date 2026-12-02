import { describe, it, expect } from 'vitest';
import { BREAKPOINTS } from './theme.js';

const sources = import.meta.glob<string>(['../**/*.vue'], { query: '?raw', import: 'default', eager: true });

const TIERS = [
  `(width < ${BREAKPOINTS.compact}px)`,
  `(${BREAKPOINTS.compact}px <= width < ${BREAKPOINTS.medium}px)`,
  `(width >= ${BREAKPOINTS.medium}px)`,
];

describe('width media queries (#1621)', () => {
  it('reads the shells and dev host', () => {
    expect(Object.keys(sources)).toEqual(expect.arrayContaining(['./components/PlayShell.vue', '../cli/dev-host/DevHost.vue']));
  });

  it('use only the tier ranges, so a fractional width lands in exactly one tier', () => {
    const strays = Object.entries(sources).flatMap(([file, source]) =>
      Array.from(source.matchAll(/@media([^{]*)\{/g))
        .flatMap(([, prelude]) => prelude.match(/\([^()]*width[^()]*\)/g) ?? [])
        .filter((feature) => !TIERS.includes(feature))
        .map((feature) => `${file}: ${feature}`));
    expect(strays).toEqual([]);
  });
});
