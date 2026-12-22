/**
 * The Action Panel parity doctrine must stay stated, and the vocabulary for it
 * must stay unified.
 *
 * A game port (SotF, BUG-011) built a custom compass board, read the panel's
 * copy of the same eight directions as a defect, and filed a request for a way
 * to suppress it — reasonably, because `.suppressFromDock()` read from its name
 * as the supported answer and nothing in the docs said the panel is meant to be
 * there. It is: the panel is the keyboard/screen-reader path, and a board
 * control is in addition to it, never instead of it. That was never written
 * down, so every custom-board game rediscovers it as a bug.
 *
 * Two things are asserted here rather than trusted to review:
 *
 *   1. The doctrine is present where a designer will actually hit it — the
 *      actions reference, the custom-UI guide (read BEFORE building a board),
 *      and the bs-build skill an agent follows.
 *   2. "dock" is not reintroduced as a synonym. The surface had two names, so
 *      the docs said "dock" while the API said `ActionPanel`; a reader could not
 *      tell whether they were the same thing. "Action Panel" is the only name.
 *
 * These are prose assertions on purpose: the failure message tells the next
 * editor why the sentence they just removed mattered.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, sep } from 'node:path';

// Links the files this check reads, so `vitest run --changed` runs it when only one changes; nothing loads (#1504).
import.meta.glob(['/src/**/*{ActionPanel,action-panel}*', '/src/ui/components/PlayShell.vue']);

const DOCS = dirname(fileURLToPath(import.meta.url));
const REPO = dirname(DOCS);

/** The Markdown read below, keyed by path from the repo root with a leading `/`. */
const MARKDOWN = import.meta.glob<string>(
  ['/docs/ui.md', '/src/cli/slash-command/bs/build/build.md'],
  { eager: true, query: '?raw', import: 'default' },
);
const read = (p: string): string => (p.endsWith('.md') ? MARKDOWN[`/${p}`] : readFileSync(join(REPO, p), 'utf8'));

/**
 * Read a doc as one flowed line with markdown/JSDoc decoration removed, so a
 * sentence assertion survives rewrapping, `*emphasis*`, blockquote `>` and
 * JSDoc ` * ` gutters. Without this the tests fail on reflow, and a test that
 * fails on reflow gets deleted rather than fixed.
 */
const flowed = (p: string): string =>
  read(p)
    .replace(/^[ \t]*(\*|>)[ \t]?/gm, ' ')
    .replace(/[*`_]/g, '')
    .replace(/\s+/g, ' ');

/** Everywhere a designer or agent decides what to do about the panel. */
const PARITY_SURFACES = ['docs/ui.md', 'src/cli/slash-command/bs/build/build.md'] as const;

describe('Action Panel parity doctrine', () => {
  it.each(PARITY_SURFACES)('%s states that BoardSmith holds the panel open while the board cannot make a move', (path) => {
    const text = flowed(path);
    expect(
      text,
      `${path} must say the panel is held open while the board cannot make a move the seat has. ` +
        `Without it, a board author takes the closed panel as a licence to leave moves off the board.`,
    ).toMatch(/holds it open while the board cannot make a move/i);
    expect(text, `${path} must name src/ui/coverage.ts, where a board declares the moves it makes whole.`).toMatch(/src\/ui\/coverage\.ts/);
  });

  it.each(PARITY_SURFACES)('%s states that a board control is IN ADDITION to the panel', (path) => {
    expect(
      flowed(path),
      `${path} must say a custom board control is in addition to the Action Panel, never ` +
        `instead of it — that is the sentence that answers "can I turn the panel off?".`,
    ).toMatch(/in addition to the panel, never instead of it/i);
  });

  it.each(PARITY_SURFACES)('%s states the one-way rule: the panel is complete, the board offers some of it or none', (path) => {
    const text = flowed(path);
    for (const sentence of [
      /every move a player can make is in the Action Panel/i,
      /the board may show only state, or offer some of those moves/i,
      /whatever the board offers must also be in the panel/i,
      /the board and the panel never show different states/i,
    ]) {
      expect(
        text,
        `${path} must state the parity rule one way: the panel holds every move, and the ` +
          `board may hold some or none, since a game gains its own board in stages.`,
      ).toMatch(sentence);
    }
  });

  it.each(PARITY_SURFACES)('%s no longer says the board must offer everything the panel offers', (path) => {
    expect(
      flowed(path),
      `${path} still states the retired two-way rule. The board may offer only some moves; ` +
        `only "whatever the board offers is in the panel" holds.`,
    ).not.toMatch(
      /offers exactly what the board offers|the board must offer|runs both ways|never offers less than the board|always agrees with the board/i,
    );
  });

  it.each(PARITY_SURFACES)('%s offers no way to hide an action from the panel (#1643)', (path) => {
    expect(read(path), `${path} names .suppressFromActionPanel(), which is gone: every action is in the panel.`).not.toMatch(
      /suppressFromActionPanel/,
    );
  });

  it('names the panel as the accessibility path, not just as a convention', () => {
    for (const path of ['docs/ui.md']) {
      expect(read(path), `${path} must give the REASON (keyboard / screen reader)`).toMatch(
        /keyboard/i,
      );
      expect(read(path)).toMatch(/screen[- ]reader/i);
    }
  });

  it('rules out CSS-hiding the panel, the workaround that looks like a compromise', () => {
    // Hiding an operable control while leaving it in the tab order and the
    // accessibility tree is strictly worse than showing it, so it has to be
    // named — a reader told only "do not suppress it" reaches for CSS next.
    for (const path of ['docs/ui.md', 'src/cli/slash-command/bs/build/build.md']) {
      expect(read(path), `${path} must rule out CSS-hiding the panel`).toMatch(/CSS[- ]hid|hiding the panel in CSS/i);
    }
  });
});

/**
 * Every file NAMED for the surface, found rather than listed (#233).
 *
 * A hand-written list is the wrong shape for this gate, and #233 is the proof:
 * `ActionPanel.focus.test.ts` kept the retired noun in three comments for as
 * long as it did because nobody remembered to add it, and a retirement gate
 * that does not cover the file where the word survives is not a gate. It finds
 * every file under `src/` whose name mentions the surface, with no edit here.
 *
 * `docs/action-panel-parity.test.ts` matches the pattern and is excluded: this
 * file has to spell the retired noun to retire it.
 */
const surfaceOwnFiles = (): readonly string[] =>
  (readdirSync(join(REPO, 'src'), { recursive: true }) as string[])
    .map((entry) => join('src', entry).split(sep).join('/'))
    .filter((path) => /(^|\/)[^/]*(ActionPanel|action-panel)[^/]*$/.test(path))
    .filter((path) => statSync(join(REPO, path)).isFile())
    .sort();

describe('one name for the surface: "Action Panel"', () => {
  /**
   * The prose surfaces: files that discuss the panel without being named for
   * it, so no derivation can find them. The shell is here because the
   * surface's own container is exactly where "dock" creeps back in -- the
   * issue that asked #230 for a collapse control called it one. The bar is
   * `.actionbar`; the panel is the Action Panel.
   */
  const PROSE_SURFACES = [
    'docs/ui.md',
    'src/cli/slash-command/bs/build/build.md',
    'src/ui/components/PlayShell.vue',
  ] as const;

  const NAMED_SURFACES = [...surfaceOwnFiles(), ...PROSE_SURFACES];

  it('covers every file named for the surface, so none is covered by memory', () => {
    // A hand-written list missed a sibling test, which is how three comments in it survived (#233).
    expect(surfaceOwnFiles()).toContain('src/stepped/ui/ActionPanel.vue');
    expect(surfaceOwnFiles()).toContain('src/stepped/ui/ActionPanel.test.ts');
  });

  it.each(NAMED_SURFACES)('%s does not call it a "dock"', (path) => {
    const offenders = read(path)
      .split('\n')
      .map((line, i) => [i + 1, line] as const)
      // "docked"/"docking" describe layout position (a docked hand strip), a
      // different and legitimate use — only the noun is retired.
      .filter(([, line]) => /\bdocks?\b/i.test(line));
    expect(
      offenders.map(([n, l]) => `${path}:${n}: ${l.trim()}`).join('\n'),
      `"dock" is retired as a name for the Action Panel — one surface, one name. ` +
        `The API says ActionPanel; the prose must not say something else.`,
    ).toBe('');
  });
});
