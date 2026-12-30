import { describe, expect, it } from 'vitest';

import { SKILL_FILES, flat, skillMarkdown } from '../skill-markdown.test-helper.js';
import { realtimeScaffoldFiles } from '../../lib/realtime-scaffold.js';
import { createProgram } from '../../cli.js';

const read = (path: string) => skillMarkdown(`bs/${path}`);

const ROUTE = read('realtime.md');
const HEADINGS = [...ROUTE.matchAll(/^## (.+)$/gm)].map((match) => match[1]);

// Every place the ticket found assuming a table game, and the words its real-time branch must carry.
const BRANCHES: ReadonlyArray<readonly [string, string]> = [
  ['ingest-rules.md', '"Choosing the Backend"'],
  ['ingest/scaffold.md', 'adds `--realtime`'],
  ['ingest/design-session.md', '"The Page and Its Controls"'],
  ['build/build.md', '"The Page and Its Controls"'],
  ['build/spec.md', '"Tests"'],
  ['build/test.md', 'bounded input-log playthrough'],
  ['build/test.md', 'npx boardsmith smoke'],
  ['build/investigate.md', '"Choosing the Backend"'],
  ['build/audit.md', '"Visibility"'],
  ['build/audit.md', '"Undo"'],
  ['build/design-review.md', '"Running the Game"'],
  ['build/final-acceptance.md', '"Running the Game"'],
  ['build/playtest.md', '"Running the Game"'],
  ['build/playtest.md', '"Visibility"'],
  ['build-game.md', '"Bot"'],
  ['build-bot.md', '"Bot"'],
];

describe('the real-time route through the bs- skills (#1922)', () => {
  it.each(BRANCHES)('%s carries the real-time branch (%s)', (path, words) => {
    const text = flat(read(path));
    expect(text).toContain('realtime.md');
    expect(text).toContain(words);
  });

  it('gives a real-time game the Action Panel, through defineUi, in every step that branches (#1928)', () => {
    for (const path of ['realtime.md', ...new Set(BRANCHES.map(([file]) => file))]) {
      expect(flat(read(path)), path).not.toMatch(/no Action ?Panel/i);
    }
    expect(flat(ROUTE)).toContain('`defineUi<typeof realtimeGame>`');
  });

  it('cites only sections realtime.md has', () => {
    const cited = SKILL_FILES.flatMap((path) => [...flat(skillMarkdown(path)).matchAll(/realtime\.md` "([^"]+)"/g)].map((match) => [path, match[1]]));
    expect(cited.length).toBeGreaterThan(BRANCHES.length);
    for (const [path, name] of cited) expect(HEADINGS.some((heading) => heading.startsWith(name)), `${path} cites "${name}"`).toBe(true);
  });

  it('reads the route from boardsmith.json `backend`, the one record', () => {
    expect(flat(ROUTE)).toContain('`boardsmith.json` `backend` is the one record: `"realtime"` takes this route');
  });

  it('gives an init line the CLI takes, adding --realtime', () => {
    const init = createProgram().commands.find((command) => command.name() === 'init')!;
    expect(init.options.map((option) => option.long)).toEqual(expect.arrayContaining(['--realtime']));
    expect(ROUTE).toContain('npx --@boardsmith:registry=https://boardsmith.dev -p @boardsmith/engine boardsmith init <name> --realtime --rulebook <absolute-rulebookPath>');
    expect(flat(ROUTE)).toContain('Real-time adds `--realtime` to the `init` command line');
  });

  it('names the smoke call the scaffold writes', () => {
    const spec = realtimeScaffoldFiles().find((file) => file.path === 'tests/browser/smoke.spec.ts')!.content;
    expect(spec).toContain('defineRealtimeSmokeTest({');
    expect(ROUTE).toContain('`defineRealtimeSmokeTest({ game: realtimeGame, controls })`');
  });
});
