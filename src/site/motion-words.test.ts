import { describe, expect, it } from 'vitest';
import { loadFilms } from '../../docs/motion/films.js';
import { boardsmithPackageRoot } from '../cli/lib/boardsmith-version.js';

// Links the pages that tell the stories, so `--changed` runs this when one alone changes.
import.meta.glob(['/docs/**/*.md', './home.html'], { query: '?raw' });

const raw = (files: Record<string, unknown>) => files as Record<string, string>;
const films = raw(import.meta.glob('/docs/motion/*.js', { query: '?raw', import: 'default', eager: true }));
const product = Object.values(raw(import.meta.glob(['/src/stepped/*.ts', '/src/stepped/ui/*.vue', '!/src/**/*.test.ts', '/docs/rules.md'], { query: '?raw', import: 'default', eager: true }))).join('\n');

// A message is quoted whole, or as its whole first sentence.
const says = (words: string) => [`'${words}'`, `\`${words.replace(/^Seat 1 /, 'Seat ${seat} ')}${words.endsWith('.') ? ' ' : '`'}`].some((message) => product.includes(message));

describe('the words in the motion graphics', () => {
  it('quotes a message only as the engine, or the example game in docs/rules.md, says it', () => {
    const quotes = [...Object.entries(films), ...loadFilms(boardsmithPackageRoot()).films.map(({ name, words }) => [`the story of ${name}`, words] as const)].flatMap(([file, source]) => [...source.replaceAll('\\u00a0', ' ').matchAll(/“([^”]+ [^”]+)”/g)].map(([, words]) => ({ file, words: words! })));
    expect(quotes.length).toBeGreaterThan(0);
    expect(quotes.filter(({ words }) => !says(words))).toEqual([]);
  });

  it('labels the table BoardSmith draws as the page does', () => {
    const film = films['/docs/motion/playable-before-its-pretty.js']!;
    for (const words of ['choose a ringed piece', 'Your hand', 'See all']) {
      expect(product).toContain(words);
      expect(film).toContain(words);
    }
  });
});
