import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { lintCommand, lintFile } from './lint.js';
import { runTool } from '../lib/run-tool.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { stubHome } from '../../testing/home.test-helper.js';

vi.mock('../lib/run-tool.js', () => ({ runTool: vi.fn(async () => 0) }));

// Real path: Stylelint compares HOME with the real cwd, and macOS's temp folder is a symlink.
function isolateHome(): string {
  const home = realpathSync(tempTree('boardsmith-lint-home-'));
  stubHome(home);
  vi.stubEnv('XDG_CONFIG_HOME', join(home, '.config'));
  vi.stubEnv('APPDATA', join(home, 'AppData', 'Roaming'));
  return home;
}

const stylelintGlobalDir = (home: string): string => (process.platform === 'darwin'
  ? join(home, 'Library', 'Preferences', 'stylelint')
  : process.platform === 'win32'
    ? join(home, 'AppData', 'Roaming', 'stylelint', 'Config')
    : join(home, '.config', 'stylelint'));

let fakeHome: string;
beforeEach(() => { fakeHome = isolateHome(); });
afterEach(() => { vi.unstubAllEnvs(); });

const rulesFor = (code: string): string[] =>
  lintFile('game.ts', code, []).map((issue) => issue.rule);

describe('element identity comparison is left to the AST rule (#34)', () => {
  it.each([
    'const same = c.id === card.id;',
    'const same = p.pieceId === pieceId;',
    'const same = a.id === piece.id;',
    'const found = hands.find((h) => h.id === hand.id);',
  ])('does not flag the .id comparison it recommends: %s', (code) => {
    expect(rulesFor(code)).not.toContain('element-equality');
  });

  it('leaves no element-equality rule behind to false-positive with', () => {
    expect(rulesFor('const same = cardA === cardB;')).not.toContain('element-equality');
  });
});

describe('element-indexof stays narrow', () => {
  it('flags indexOf on what is plainly an element', () => {
    expect(rulesFor('const i = hand.indexOf(card);')).toContain('element-indexof');
  });

  it('does not flag indexOf on an id, which is a value comparison', () => {
    expect(rulesFor('const i = ids.indexOf(cardId);')).not.toContain('element-indexof');
    expect(rulesFor('const i = ids.indexOf(pieceId);')).not.toContain('element-indexof');
  });
});

describe('the rules that were never the problem still fire', () => {
  it('still flags .includes() on a collection of elements', () => {
    expect(rulesFor('const has = hand.includes(card);')).toContain('element-includes');
  });

  it('leaves ordinary game code alone', () => {
    expect(rulesFor('const total = game.all(Card).length + 1;')).toEqual([]);
  });
});

describe('lint reads a Stylelint config from package.json (#1014)', () => {
  const originalCwd = process.cwd();
  afterEach(() => {
    vi.restoreAllMocks();
    process.chdir(originalCwd);
  });

  it('lint accepts a stylelint key in package.json, which Stylelint reads as its config (#1014)', async () => {
    const dir = tempTree('boardsmith-lint-pkg-stylelint-');
    writeFileSync(join(dir, 'boardsmith.json'), '{}');
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ stylelint: { customSyntax: 'postcss-html' } }));
    process.chdir(dir);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(process, 'exit').mockImplementation((code) => { throw new Error(`exit ${code}`); });

    await lintCommand({});
    expect(vi.mocked(runTool)).toHaveBeenCalledWith('stylelint', ['src/**/*.vue'], { cwd: process.cwd() });
  });

  it.each([
    ['malformed', '{"name": "game" "stylelint": {}}'],
    ['not an object', 'null'],
  ])('lint stops with a readable message naming package.json when it is %s (#1014)', async (_label, text) => {
    const dir = tempTree('boardsmith-lint-bad-pkg-');
    writeFileSync(join(dir, 'boardsmith.json'), '{}');
    writeFileSync(join(dir, 'package.json'), text);
    process.chdir(dir);
    vi.spyOn(console, 'log').mockImplementation(() => {});

    const run = lintCommand({});
    await expect(run).rejects.toThrow(join(process.cwd(), 'package.json'));
    await expect(run).rejects.toThrow(/to find a Stylelint config.*Fix the JSON/s);
  });
});

describe('lint finds a config wherever the linter itself would (#1094)', () => {
  const originalCwd = process.cwd();
  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(runTool).mockClear();
    process.chdir(originalCwd);
  });

  function gameIn(root: string): string {
    const game = join(root, 'game');
    mkdirSync(game);
    writeFileSync(join(game, 'boardsmith.json'), '{}');
    process.chdir(game);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(process, 'exit').mockImplementation((code) => { throw new Error(`exit ${code}`); });
    return game;
  }

  it.each(['eslint.config.mts', 'eslint.config.cts'])('lint runs ESLint with a %s, which ESLint 10 reads', async (name) => {
    const game = gameIn(tempTree('boardsmith-lint-ts-eslint-'));
    writeFileSync(join(game, name), 'export default [];');

    await lintCommand({});
    expect(vi.mocked(runTool)).toHaveBeenCalledWith('eslint', ['src/'], { cwd: process.cwd() });
  });

  it('lint runs ESLint when the config is in a parent folder, as in a monorepo', async () => {
    const root = tempTree('boardsmith-lint-parent-eslint-');
    writeFileSync(join(root, 'eslint.config.mjs'), 'export default [];');
    gameIn(root);

    await lintCommand({});
    expect(vi.mocked(runTool)).toHaveBeenCalledWith('eslint', ['src/'], { cwd: process.cwd() });
  });

  it.each([
    ['a .stylelintrc.json in a parent folder', '.stylelintrc.json'],
    ['a stylelint key in a parent folder\'s package.json', 'package.json'],
  ])('lint runs Stylelint with %s', async (_label, name) => {
    const root = tempTree('boardsmith-lint-parent-stylelint-');
    const config = { customSyntax: 'postcss-html' };
    writeFileSync(join(root, name), JSON.stringify(name === 'package.json' ? { stylelint: config } : config));
    gameIn(root);

    await lintCommand({});
    expect(vi.mocked(runTool)).toHaveBeenCalledWith('stylelint', ['src/**/*.vue'], { cwd: process.cwd() });
  });

  it('lint runs Stylelint with a config in the project\'s .config folder', async () => {
    const game = gameIn(tempTree('boardsmith-lint-dotconfig-stylelint-'));
    mkdirSync(join(game, '.config'));
    writeFileSync(join(game, '.config', 'stylelintrc.json'), '{}');

    await lintCommand({});
    expect(vi.mocked(runTool)).toHaveBeenCalledWith('stylelint', ['src/**/*.vue'], { cwd: process.cwd() });
  });

  it('lint ignores an empty config file, as Stylelint does', async () => {
    const game = gameIn(tempTree('boardsmith-lint-empty-stylelint-'));
    writeFileSync(join(game, '.stylelintrc.json'), '  \n');

    await lintCommand({});
    expect(vi.mocked(runTool).mock.calls.map(([tool]) => tool)).not.toContain('stylelint');
  });

  it('lint does not look above the home folder, where Stylelint stops', async () => {
    const root = tempTree('boardsmith-lint-home-stylelint-');
    writeFileSync(join(root, '.stylelintrc.json'), '{}');
    const home = join(root, 'home');
    mkdirSync(home);
    // os.homedir() reads this, so it moves Stylelint's stopping point into the temp tree.
    stubHome(realpathSync(home));
    gameIn(home);

    await lintCommand({});
    expect(vi.mocked(runTool).mock.calls.map(([tool]) => tool)).not.toContain('stylelint');
  });

  it('lint runs Stylelint with a config in its global config folder', async () => {
    mkdirSync(stylelintGlobalDir(fakeHome), { recursive: true });
    writeFileSync(join(stylelintGlobalDir(fakeHome), 'config.json'), '{}');
    gameIn(fakeHome);

    await lintCommand({});
    expect(vi.mocked(runTool)).toHaveBeenCalledWith('stylelint', ['src/**/*.vue'], { cwd: process.cwd() });
  });

  it('a test cannot see the global Stylelint config of the home folder it started in', async () => {
    const devHome = realpathSync(tempTree('boardsmith-lint-dev-home-'));
    stubHome(devHome);
    mkdirSync(stylelintGlobalDir(devHome), { recursive: true });
    writeFileSync(join(stylelintGlobalDir(devHome), 'config.json'), '{}');
    isolateHome();
    gameIn(tempTree('boardsmith-lint-isolated-'));

    await lintCommand({});
    expect(vi.mocked(runTool).mock.calls.map(([tool]) => tool)).not.toContain('stylelint');
  });

  it('lint runs ESLint for a project with only an .eslintrc.json, so ESLint explains how to migrate (#624)', async () => {
    const game = gameIn(tempTree('boardsmith-lint-eslintrc-'));
    writeFileSync(join(game, '.eslintrc.json'), '{}');

    await lintCommand({});
    expect(vi.mocked(runTool)).toHaveBeenCalledWith('eslint', ['src/'], { cwd: process.cwd() });
  });
});

describe('lint finds a config the linter reads from a linted file\'s own folder (#1136)', () => {
  const originalCwd = process.cwd();
  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(runTool).mockClear();
    process.chdir(originalCwd);
  });

  function gameWith(files: Record<string, string>): string {
    const game = tempTree('boardsmith-lint-src-config-');
    writeFileSync(join(game, 'boardsmith.json'), '{}');
    for (const [rel, text] of Object.entries(files)) {
      mkdirSync(join(game, dirname(rel)), { recursive: true });
      writeFileSync(join(game, rel), text);
    }
    process.chdir(game);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(process, 'exit').mockImplementation((code) => { throw new Error(`exit ${code}`); });
    return game;
  }

  it.each(['src', 'src/ui', 'src/.generated'])('lint runs ESLint with a config only in %s', async (folder) => {
    gameWith({ [`${folder}/eslint.config.mjs`]: 'export default [];', [`${folder}/a.ts`]: 'export {};' });

    await lintCommand({});
    expect(vi.mocked(runTool)).toHaveBeenCalledWith('eslint', ['src/'], { cwd: process.cwd() });
  });

  it.each(['src', 'src/ui'])('lint runs Stylelint with a config only in %s', async (folder) => {
    gameWith({ [`${folder}/.stylelintrc.json`]: '{}', 'src/ui/Board.vue': '<template><div /></template>' });

    await lintCommand({});
    expect(vi.mocked(runTool)).toHaveBeenCalledWith('stylelint', ['src/**/*.vue'], { cwd: process.cwd() });
  });

  it('lint ignores a config in a folder holding no .vue file, which Stylelint never reads', async () => {
    gameWith({ 'src/server/.stylelintrc.json': '{}', 'src/server/a.ts': 'export {};', 'src/ui/Board.vue': '<template><div /></template>' });

    await lintCommand({});
    expect(vi.mocked(runTool).mock.calls.map(([tool]) => tool)).not.toContain('stylelint');
  });
});

describe('lint refuses a Stylelint install whose config search it does not copy (#1136)', () => {
  const originalCwd = process.cwd();
  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(runTool).mockClear();
    process.chdir(originalCwd);
  });

  function gameWithStylelintManifest(manifest: string | undefined): string {
    const game = tempTree('boardsmith-lint-stylelint-major-');
    writeFileSync(join(game, 'boardsmith.json'), '{}');
    writeFileSync(join(game, '.stylelintrc.json'), '{}');
    const path = join(game, 'node_modules', 'stylelint', 'package.json');
    mkdirSync(manifest === undefined ? path : dirname(path), { recursive: true });
    if (manifest !== undefined) writeFileSync(path, manifest);
    process.chdir(game);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    return path;
  }

  const gameOnStylelint = (version: string): string =>
    gameWithStylelintManifest(JSON.stringify({ name: 'stylelint', version }));

  it.each([
    ['a folder', undefined, /Could not read .*EISDIR/],
    ['malformed JSON', '{"version": ', /not a JSON object with a "version".*npm install -D stylelint@17/s],
    ['a manifest with no version', '{"name": "stylelint"}', /not a JSON object with a "version".*npm install -D stylelint@17/s],
  ])('stops with a message naming the Stylelint manifest when it is %s', async (_label, manifest, message) => {
    const path = gameWithStylelintManifest(manifest);

    const run = lintCommand({});
    // lint names the file from the real cwd, and macOS's temp folder is a symlink.
    await expect(run).rejects.toThrow(join(realpathSync(dirname(path)), 'package.json'));
    await expect(run).rejects.toThrow(message);
    expect(vi.mocked(runTool)).not.toHaveBeenCalled();
  });

  it('stops on Stylelint 16 and says how to install 17', async () => {
    gameOnStylelint('16.9.0');

    const run = lintCommand({});
    await expect(run).rejects.toThrow(/Stylelint 16\.9\.0.*written for Stylelint 17/s);
    await expect(run).rejects.toThrow('npm install -D stylelint@17');
    expect(vi.mocked(runTool)).not.toHaveBeenCalled();
  });

  it('runs on Stylelint 17', async () => {
    gameOnStylelint('17.13.0');

    await lintCommand({});
    expect(vi.mocked(runTool)).toHaveBeenCalledWith('stylelint', ['src/**/*.vue'], { cwd: process.cwd() });
  });
});

describe('the pitfall hints read every game source file the sandbox scan reads (#1005)', () => {
  const originalCwd = process.cwd();
  afterEach(() => {
    vi.restoreAllMocks();
    process.chdir(originalCwd);
  });

  it('fires in .tsx and .mts files, and skips node_modules and dot folders', async () => {
    const dir = tempTree('boardsmith-lint-sources-');
    writeFileSync(join(dir, 'boardsmith.json'), '{}');
    const game = 'export class G extends Game {\n}\n';
    for (const rel of ['src/rules/a.tsx', 'src/rules/b.mts', 'src/node_modules/c.ts', 'src/.cache/d.ts']) {
      mkdirSync(join(dir, dirname(rel)), { recursive: true });
      writeFileSync(join(dir, rel), game);
    }
    process.chdir(dir);
    const out: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...args) => { out.push(args.join(' ')); });

    await lintCommand({});

    const text = out.join('\n');
    expect(text).toContain(join('src', 'rules', 'a.tsx'));
    expect(text).toContain(join('src', 'rules', 'b.mts'));
    expect(text).not.toContain('c.ts');
    expect(text).not.toContain('d.ts');
  });
});

describe('element-indexof and player-element-ref know the game\'s own element classes (#1617)', () => {
  const originalCwd = process.cwd();
  afterEach(() => {
    vi.restoreAllMocks();
    process.chdir(originalCwd);
  });

  async function pitfallsFor(files: Record<string, string>): Promise<string> {
    const dir = tempTree('boardsmith-lint-classes-');
    writeFileSync(join(dir, 'boardsmith.json'), '{}');
    for (const [rel, code] of Object.entries(files)) {
      mkdirSync(join(dir, dirname(rel)), { recursive: true });
      writeFileSync(join(dir, rel), code);
    }
    process.chdir(dir);
    const out: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...args) => { out.push(args.join(' ')); });
    await lintCommand({});
    return out.join('\n');
  }

  const elements = 'export class Sector extends Space<MyGame> {}\nexport class HomeSector<G extends MyGame = MyGame> extends Sector {}\n';

  it('flags indexOf on an element of a class the game declares in another file', async () => {
    const text = await pitfallsFor({
      'src/rules/elements.ts': elements,
      'src/rules/moves.ts': 'const i = sectors.indexOf(sector);\nconst j = homes.indexOf(homeSector);\n',
    });
    expect(text.match(/\(element-indexof\)/g)).toHaveLength(2);
  });

  it('flags a Player field typed as a class the game declares, through a subclass', async () => {
    const text = await pitfallsFor({
      'src/rules/elements.ts': elements,
      'src/rules/player.ts': 'export class FooPlayer extends Player {\n  home: HomeSector;\n}\n',
    });
    expect(text).toContain('(player-element-ref)');
  });

  it('leaves an id of a game element class alone', async () => {
    const text = await pitfallsFor({
      'src/rules/elements.ts': elements,
      'src/rules/moves.ts': 'const i = ids.indexOf(sectorId);\n',
    });
    expect(text).not.toContain('(element-indexof)');
  });

  it('flags a name ending in the class, not one that only starts with it', async () => {
    const text = await pitfallsFor({
      'src/rules/elements.ts': 'export class Location extends Space {}\n',
      'src/rules/moves.ts': 'const i = names.indexOf(locationName);\nconst j = places.indexOf(startLocation);\n',
    });
    expect(text.match(/\(element-indexof\)/g)).toHaveLength(1);
    expect(text).toMatch(/moves\.ts\n\s+2:/);
  });

  it('follows a parent named through a namespace import', async () => {
    const text = await pitfallsFor({
      'src/rules/elements.ts': 'export class Sector extends bs.Space {}\n',
      'src/rules/moves.ts': 'const i = sectors.indexOf(sector);\n',
    });
    expect(text).toContain('(element-indexof)');
  });

  it('counts a class as an element when any file declares it as one, whatever order the files are read in', async () => {
    for (const [first, second] of [['a', 'b'], ['b', 'a']]) {
      const text = await pitfallsFor({
        [`src/${first}.ts`]: 'export class Marker extends Piece {}\n',
        [`src/${second}.ts`]: 'export class Marker extends Base {}\nconst i = markers.indexOf(marker);\n',
      });
      expect(text).toContain('(element-indexof)');
    }
  });

  it('suggests registering every element class the game declares, and only those', async () => {
    const text = await pitfallsFor({
      'src/rules/sector.ts': 'export class Sector extends Space {}\n',
      'src/rules/game.ts': [
        'export class HomeSector<G extends MyGame = MyGame> extends Sector {}',
        'export class MoveHandler extends HandlerBase {}',
        'export class MyGame extends Game {',
        '}',
      ].join('\n'),
    });
    expect(text).toContain('Add: this.registerElements([HomeSector])');
  });
});

describe('lint checks a real-time game\'s math whatever ESLint config the game has (#1911)', () => {
  const originalCwd = process.cwd();
  afterEach(() => {
    vi.restoreAllMocks();
    process.chdir(originalCwd);
  });

  async function lintFails(backend: string | undefined, rel: string): Promise<boolean> {
    const dir = tempTree('boardsmith-lint-realtime-');
    writeFileSync(join(dir, 'boardsmith.json'), JSON.stringify(backend ? { backend } : {}));
    mkdirSync(join(dir, dirname(rel)), { recursive: true });
    writeFileSync(join(dir, rel), 'export const y = Math.sin(1);\n');
    process.chdir(dir);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    await lintCommand({});
    return exit.mock.calls.some(([code]) => code === 1);
  }

  it('fails Math.sin in a real-time game\'s rules with no ESLint config', async () => {
    expect(await lintFails('realtime', 'src/rules/game.ts')).toBe(true);
  });

  it('passes Math.sin in a table game\'s rules', async () => {
    expect(await lintFails(undefined, 'src/rules/game.ts')).toBe(false);
  });

  it('passes Math.sin in a real-time game\'s UI', async () => {
    expect(await lintFails('realtime', 'src/ui/draw.ts')).toBe(false);
  });
});

describe('lint runs every check it can, and scans every game source (#1911)', () => {
  const originalCwd = process.cwd();
  afterEach(() => {
    vi.restoreAllMocks();
    process.chdir(originalCwd);
  });

  it('runs ESLint before refusing a boardsmith.json that is not valid JSON', async () => {
    const dir = tempTree('boardsmith-lint-bad-config-');
    writeFileSync(join(dir, 'boardsmith.json'), '{ "name": "x", }');
    writeFileSync(join(dir, 'eslint.config.mjs'), 'export default [];\n');
    process.chdir(dir);
    vi.spyOn(console, 'log').mockImplementation(() => {});

    await expect(lintCommand({})).rejects.toThrow('boardsmith.json');
    expect(vi.mocked(runTool)).toHaveBeenCalledWith('eslint', ['src/'], { cwd: process.cwd() });
  });

  it('scans a game whose only source is .vue files', async () => {
    const dir = tempTree('boardsmith-lint-vue-only-');
    writeFileSync(join(dir, 'boardsmith.json'), '{}');
    mkdirSync(join(dir, 'src', 'ui'), { recursive: true });
    writeFileSync(join(dir, 'src', 'ui', 'App.vue'), '<script setup lang="ts">\nfetch(\'/x\');\n</script>\n');
    process.chdir(dir);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);

    await lintCommand({});
    expect(exit).toHaveBeenCalledWith(1);
  });
});
