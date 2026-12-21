// jsdom's matchMedia knows one fixed screen; this answers only the queries the shells ask, such as `(width < Npx)`, for a size the test sets.
type Size = { width: number; height: number };
type Listener = (event: { matches: boolean; media: string }) => void;

interface FakeQuery {
  media: string;
  matches: boolean;
  listeners: Set<Listener>;
}

function answer(media: string, { width, height }: Size): boolean {
  const below = /^\(width < (\d+)px\)$/.exec(media);
  if (below) return width < Number(below[1]);
  if (media === '(orientation: portrait)') return height >= width;
  if (media === '(orientation: landscape) and (height <= 600px) and (pointer: coarse)') return false;
  if (media === '(prefers-reduced-motion: reduce)') return false;
  if (media === '(prefers-color-scheme: light)') return false;
  throw new Error(`The fake viewport cannot answer the media query ${media}; teach fake-viewport.test-helper.ts it.`);
}

export function fakeViewport(size: Size) {
  const previous = Object.getOwnPropertyDescriptor(window, 'matchMedia');
  let current = size;
  const queries: FakeQuery[] = [];
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (media: string) => {
      const query: FakeQuery = { media, matches: answer(media, current), listeners: new Set() };
      queries.push(query);
      return {
        media,
        get matches() { return query.matches; },
        addEventListener: (_type: 'change', listener: Listener) => query.listeners.add(listener),
        removeEventListener: (_type: 'change', listener: Listener) => query.listeners.delete(listener),
      };
    },
  });
  return {
    resize(next: Size): void {
      current = next;
      for (const query of queries) {
        const matches = answer(query.media, next);
        if (matches === query.matches) continue;
        query.matches = matches;
        for (const listener of query.listeners) listener({ matches, media: query.media });
      }
    },
    listening: () => queries.reduce((sum, query) => sum + query.listeners.size, 0),
    restore(): void {
      if (previous) Object.defineProperty(window, 'matchMedia', previous);
      else delete (window as { matchMedia?: unknown }).matchMedia;
    },
  };
}
