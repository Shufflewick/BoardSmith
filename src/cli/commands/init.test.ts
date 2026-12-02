import { describe, it, expect, afterEach, beforeEach, vi, type MockInstance } from 'vitest';
import { appendFileSync, chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { generateGameTs, generateTestTs, initCommand, type InitOptions } from './init.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { ingestHookAdvice } from '../lib/ingest-hook.js';
import { rejectionMessage } from '../../testing/rejection.test-helper.js';
import { createTestGame, simulateRandomGames } from '../../testing/index.js';
import { _clearShownWarnings } from '../../utils/dev.js';

async function scaffoldProject(
  prefix: string,
  name: string,
  options: InitOptions,
): Promise<{ parentDir: string; projectPath: string }> {
  const parentDir = tempTree(prefix);
  process.chdir(parentDir);
  await initCommand(name, options);
  return { parentDir, projectPath: join(parentDir, name) };
}

// Owns the chdir back: a suite that skips it leaves later test files in a deleted directory.
function scaffoldSuite(prefix: string, defaultName: string, defaultOptions: InitOptions) {
  const originalCwd = process.cwd();
  const project = { path: '' };
  let parentDir = '';

  afterEach(() => {
    process.chdir(originalCwd);
  });

  async function scaffold(name = defaultName, options = defaultOptions): Promise<string> {
    ({ parentDir, projectPath: project.path } = await scaffoldProject(prefix, name, options));
    return project.path;
  }

  const read = (relative: string): string => readFileSync(join(project.path, relative), 'utf-8');
  const has = (relative: string): boolean => existsSync(join(project.path, relative));

  return { scaffold, read, has };
}
import { WORLD_SCAFFOLD_SEATS } from '../lib/world-scaffold.js';
import { validateAssetPaths } from './validate.js';
import { ASSET_PATH_KEYS } from '../lib/config-schema.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

describe('generateGameTs — scaffolded game template', () => {
  const src = generateGameTs('Demo');

  it('creates player hands in the game body after registerElements (not in the Player constructor)', () => {
    const registerIdx = src.indexOf('this.registerElements([Card, Hand, Deck]);');
    const handCreateIdx = src.indexOf('this.create(Hand, `hand-${player.seat}`)');
    expect(registerIdx).toBeGreaterThan(-1);
    expect(handCreateIdx).toBeGreaterThan(-1);
    expect(handCreateIdx).toBeGreaterThan(registerIdx);
  });

  it('does NOT create the player hand inside the Player constructor', () => {
    const playerClassIdx = src.indexOf('export class DemoPlayer extends Player');
    expect(playerClassIdx).toBeGreaterThan(-1);
    const playerBody = src.slice(playerClassIdx);
    expect(playerBody).not.toContain('game.create(Hand');
  });

  it('assigns each player.hand so downstream code keeps a typed reference', () => {
    expect(src).toContain('player.hand = hand;');
  });
});

describe('generateTestTs — scaffolded game test template', () => {
  const test = generateTestTs('Demo');

  it('iterates players via game.players (not all(Player), which excludes unregistered players)', () => {
    expect(test).toContain('game.players');
    expect(test).not.toContain('game.all(DemoPlayer)');
  });

  it('asserts the deck count consistent with the constructor dealing 5 cards per player', () => {
    expect(test).toContain('game.deck.all(Card).length).toBe(52 - game.players.length * 5)');
    expect(test).not.toContain('game.deck.all().length).toBe(52)');
  });

  it('does not call setup() — the scaffold game does all setup in its constructor', () => {
    expect(test).not.toContain('game.setup()');
  });
});

describe('initCommand --additional-source (#305)', () => {
  const originalCwd = process.cwd();

  afterEach(() => {
    vi.restoreAllMocks();
    process.chdir(originalCwd);
  });

  it('archives the rulebook and each additional source, recording both in rulebook/INDEX.md', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const sourcesDir = tempTree('bs-init-305-sources-');
    const rules = join(sourcesDir, 'REQUIREMENTS.md');
    const reference = join(sourcesDir, 'REFERENCE.md');
    writeFileSync(rules, '# Requirements\n\nBattles follow the reference.\n');
    writeFileSync(reference, '# Reference\n\nUnit stats.\n');

    const { projectPath } = await scaffoldProject('bs-init-305-', 'windup', {
      rulebook: rules,
      additionalSource: [reference],
    });

    const index = readFileSync(join(projectPath, 'design', 'rulebook', 'INDEX.md'), 'utf-8');
    expect(index).toMatch(/^Source: rulebook\/source\/REQUIREMENTS\.md$/m);
    expect(index).toMatch(/^\| rulebook\/source\/REFERENCE\.md \| [0-9a-f]{64} \|$/m);
    expect(existsSync(join(projectPath, 'design', 'rulebook', 'source', 'REFERENCE.md'))).toBe(true);
  });
});

describe('initCommand — git init on scaffold (Phase 149 Finding 1)', () => {
  const originalCwd = process.cwd();
  let parentDir: string;

  afterEach(() => {
    process.chdir(originalCwd);
  });

  it('initializes a git repository in the scaffolded project directory', async () => {
    parentDir = tempTree('bs-init-git-');
    process.chdir(parentDir);
    await initCommand('git-init-test-game', { withoutRulebook: true });
    const projectPath = join(parentDir, 'git-init-test-game');
    expect(existsSync(join(projectPath, '.git'))).toBe(true);
  });

  it('commits the scaffold on main with the agent-policy config the merges read (#1675)', async () => {
    parentDir = tempTree('bs-init-main-');
    process.chdir(parentDir);
    const prev = { ...process.env };
    Object.assign(process.env, { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'init.defaultBranch', GIT_CONFIG_VALUE_0: 'master' });
    try {
      await initCommand('git-main-test-game', { withoutRulebook: true });
    } finally {
      process.env = prev;
    }
    const projectPath = join(parentDir, 'git-main-test-game');
    const git = (args: string) => execSync(`git ${args}`, { cwd: projectPath, encoding: 'utf-8' }).trim();
    expect(git('symbolic-ref --short HEAD')).toBe('main');
    expect(JSON.parse(git('show HEAD:.agent-policy.json'))).toEqual({ preset: 'boardsmith-game' });
  });

  it('is non-fatal to scaffolding when the commit fails (no git identity)', async () => {
    // No git identity makes the commit fail while git init and add succeed, forcing the failure path.
    parentDir = tempTree('bs-init-git-noid-');
    process.chdir(parentDir);
    const prev = { ...process.env };
    process.env.GIT_CONFIG_GLOBAL = '/dev/null';
    process.env.GIT_CONFIG_SYSTEM = '/dev/null';
    process.env.GIT_AUTHOR_NAME = '';
    process.env.GIT_AUTHOR_EMAIL = '';
    process.env.GIT_COMMITTER_NAME = '';
    process.env.GIT_COMMITTER_EMAIL = '';
    try {
      await expect(initCommand('git-init-noid-game', { withoutRulebook: true })).resolves.toBeUndefined();
      const projectPath = join(parentDir, 'git-init-noid-game');
      expect(existsSync(join(projectPath, 'package.json'))).toBe(true);
      expect(existsSync(join(projectPath, '.git'))).toBe(true);
    } finally {
      process.env = prev;
    }
  });
});


describe('initCommand — a scaffolded project is portable and has no dangling assets (issue 142)', () => {
  const { scaffold, read } = scaffoldSuite('bs-init-scaffold-', 'scaffold-defects-game', {
    withoutRulebook: true,
  });

  it('writes a relative boardsmith dependency path, never an absolute one', async () => {
    const projectPath = await scaffold();
    const link: string = JSON.parse(read('package.json')).dependencies.boardsmith;

    expect(link.startsWith('file:')).toBe(true);
    expect(link.startsWith('file:/')).toBe(false);
    expect(existsSync(join(projectPath, link.replace(/^file:/, ''), 'src', 'engine'))).toBe(true);
  });

  it("writes the in-browser smoke test, listing the table's two actions (#453)", async () => {
    await scaffold();
    const spec = read('tests/browser/smoke.spec.ts');
    expect(spec).toContain("import { defineSmokeTest } from 'boardsmith/testing/browser';");
    expect(spec).toContain("actions: ['draw', 'play'],");
    expect(spec).toMatch(/also named in `unreachable`, with a sentence saying why/);
    expect(spec).toContain("unreachable: { claimDraw: '");
    expect(spec).toMatch(/deals every game from a seed, "smoke" unless `seed` names another/);
    expect(spec).toMatch(/choosing a seed whose deal offers it/);
    expect(spec).toContain("seed: ['smoke', '17'],");
    expect(spec).toMatch(/`unreachable` is for an action no walk from a fresh game reaches whatever the deal/);
    expect(spec).toMatch(/The walk types "smoke test" in a text field/);
    expect(spec).toContain("inputs: { attackPlayer: { target: async ({ texts }) => (await texts('.nearby li'))[0] } },");
    expect(spec).toMatch(/A value the game refuses still fails the walk/);
  });

  it('declares no manifest asset it did not create', async () => {
    await scaffold();
    const config = JSON.parse(read('boardsmith.json'));
    for (const key of ASSET_PATH_KEYS) {
      expect(config).not.toHaveProperty(key);
    }
  });

  it('passes the Asset Paths gate that now opens boardsmith.json', async () => {
    const projectPath = await scaffold();
    const result = await validateAssetPaths(projectPath, JSON.parse(read('boardsmith.json')));
    expect(result.passed).toBe(true);
  });

  it('and that gate fails the moment a dangling asset path is added back', async () => {
    const projectPath = await scaffold();
    const configPath = join(projectPath, 'boardsmith.json');
    const config = JSON.parse(read('boardsmith.json'));
    config.thumbnail = './public/thumbnail.png';
    writeFileSync(configPath, JSON.stringify(config, null, 2));

    const result = await validateAssetPaths(projectPath, config);
    expect(result.passed).toBe(false);
    expect((result.details ?? []).join('\n')).toContain('thumbnail');
  });
});


describe('initCommand --world — a persistent world project (#168)', () => {
  const { scaffold: scaffoldWorld, read, has } = scaffoldSuite('bs-init-world-', 'tiny-world', {
    withoutRulebook: true,
    world: true,
  });

  it('declares the world BACKEND in boardsmith.json, which is how a game says it is one', async () => {
    await scaffoldWorld();
    const config = JSON.parse(read('boardsmith.json'));
    expect(config.backend).toBe('world');
    expect(config.world).toBeUndefined();
    expect(config.playerCount).toBeUndefined();
  });

  it('declares the seat count once, in the compiled rules the runtime enforces', async () => {
    await scaffoldWorld();
    expect(read('src/rules/world.ts')).toContain(
      `export const WORLD_SEATS = ${WORLD_SCAFFOLD_SEATS};`,
    );
  });

  it('writes the four files a world project is', async () => {
    await scaffoldWorld();
    for (const file of [
      'src/rules/world.ts',
      'world.html',
      'tests/world.test.ts',
      'src/ui/components/WorldBoard.vue',
    ]) {
      expect(has(file), `${file} is missing`).toBe(true);
    }
  });

  it("writes the in-browser smoke test, listing the world's one player verb (#453)", async () => {
    await scaffoldWorld();
    const spec = read('tests/browser/smoke.spec.ts');
    expect(spec).toContain("import { defineSmokeTest } from 'boardsmith/testing/browser';");
    expect(spec).toContain("actions: ['tend'],");
    expect(spec).toMatch(/add an action here in[\s/]*the same change that adds it to the rules/);
    expect(spec).toMatch(/In a world the walk plays one seat/);
    expect(spec).toContain('seats: [1, 4],');
    expect(spec).toMatch(/`otherSeats`/);
  });

  it('writes no table half — a world has no turn order, flow or action table', async () => {
    await scaffoldWorld();
    for (const file of [
      'src/rules/actions.ts',
      'src/rules/flow.ts',
      'src/ui/App.vue',
      'index.html',
      'src/main.ts',
      'tests/game.test.ts',
    ]) {
      expect(has(file), `${file} should not be scaffolded`).toBe(false);
    }
  });

  it('DOES write src/ui/uis.ts — a world declares its boards like a table (#170)', async () => {
    await scaffoldWorld();
    const uis = read('src/ui/uis.ts');
    expect(uis).toContain('defineGameUIs');
    expect(uis).toContain('defaultUI(WorldBoard)');
    expect(uis).toContain("devUI(() => import('boardsmith/ui/auto-ui'))");
  });

  it("mounts WorldShell over that registry, not over a hand-rolled prop bag", async () => {
    await scaffoldWorld();
    const main = read('src/world-main.ts');
    expect(main).toContain('WorldShell');
    expect(main).toContain("./ui/uis.js");
  });

  it("scaffolds a BOARD, not a second action panel", async () => {
    await scaffoldWorld();
    const board = read('src/ui/components/WorldBoard.vue');
    expect(board).not.toContain('validElements');
    expect(board).not.toContain("emit('act'");
    expect(board).toContain('gameView');
  });

  it('IMPORTS the contract from boardsmith/world and re-declares none of it', async () => {
    await scaffoldWorld();
    const world = read('src/rules/world.ts');
    expect(world).toContain("from 'boardsmith/world'");
    expect(world).toContain("import { worldAction, worldClockAction } from 'boardsmith/world'");
    for (const copied of [
      'interface WorldCommandHandler',
      'interface WorldCommandContext',
      'type WorldCommandArgument',
      'interface WorldEvent',
    ]) {
      expect(world, `${copied} is hand-copied instead of imported`).not.toContain(copied);
    }
  });

  it('registers the world block on gameDefinition, typed by GameDefinition', async () => {
    await scaffoldWorld();
    const index = read('src/rules/index.ts');
    expect(index).toContain(
      "world: { maxPlayers: WORLD_SEATS, actions: worldActions, genesis: worldGenesis, view: worldView, vacate: 'leave' }",
    );
    expect(index).toContain('GameDefinition');
  });

  it('scaffolds a test that DRIVES the library, not a hand-rolled runner', async () => {
    await scaffoldWorld();
    const test = read('tests/world.test.ts');
    expect(test).toContain("from 'boardsmith/world'");
    expect(test).toContain('createWorld(');
    expect(test).toContain('mintWorldElementIdKey()');
    expect(test).toContain('elementIdKey: ELEMENT_ID_KEY');
    expect(test).toContain('runner.genesis()');
    expect(test).toContain('runner.declare(');
    expect(test).toContain('runner.apply(');
    expect(test).toContain('runner.serialize(');
    expect(test).toContain('runner.viewsFor(');
    expect(test).toContain('walkDeclaration(');
    expect(test).toContain('settleDeclaration(');
    expect(test).not.toContain('worldActions[');
  });

  it("serves the world's own surface from world.html, not the table's index.html", async () => {
    await scaffoldWorld();
    expect(read('world.html')).toContain('/src/world-main.ts');
    expect(read('src/world-main.ts')).toContain('WorldShell');
    expect(has('src/ui/WorldApp.vue')).toBe(false);
  });

  it('tells the author, in the project itself, how to run the world (#167)', async () => {
    await scaffoldWorld();
    const readme = read('README.md');
    expect(readme).toContain('boardsmith dev');
    expect(readme).toContain('boardsmith dev --reset');
    expect(readme).toContain('boardsmith test');
    expect(readme.toLowerCase()).not.toContain('does not work yet');
  });

  it('leaves an ordinary game project untouched', async () => {
    await scaffoldWorld('table-game', { withoutRulebook: true });
    expect(JSON.parse(read('boardsmith.json')).world).toBeUndefined();
    expect(has('src/rules/world.ts')).toBe(false);
    expect(has('index.html')).toBe(true);
  });
});

describe('init command — <name> is a name, and a failure is one clean line (#240)', () => {
  const originalCwd = process.cwd();
  let exitSpy: MockInstance<typeof process.exit>;
  let errorSpy: MockInstance<typeof console.error>;

  beforeEach(() => {
    // process.exit would end the test runner, so the spy throws instead and records the call.
    exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`process.exit(${code ?? 0}) was called instead of throwing`);
    }) as never);
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.chdir(originalCwd);
  });

  it('refuses a path-shaped name and creates nothing', async () => {
    const parentDir = tempTree('bs-init-240-path-');
    process.chdir(parentDir);

    await expect(initCommand('/private/tmp/scratch/mygame', { withoutRulebook: true }))
      .rejects.toThrow(/path, not a name/);

    expect(existsSync(join(parentDir, 'private'))).toBe(false);
    expect(readdirSync(parentDir)).toEqual([]);
    expect(exitSpy).not.toHaveBeenCalled();
  });

  it('refuses a name that would scaffold TypeScript that cannot parse', async () => {
    const parentDir = tempTree('bs-init-240-invalid-');
    process.chdir(parentDir);

    await expect(initCommand('My Game', { withoutRulebook: true })).rejects.toThrow(/kebab-case/);
    expect(readdirSync(parentDir)).toEqual([]);
  });

  it('reports a failure as a thrown message, never as a printed Error object', async () => {
    const parentDir = tempTree('bs-init-240-unwritable-');
    process.chdir(parentDir);
    chmodSync(parentDir, 0o500);

    try {
      const message = await rejectionMessage(initCommand('mygame', { withoutRulebook: true }));

      expect(message).toContain('mygame');
      expect(message).not.toMatch(/\n\s+at /);
      expect(message).not.toMatch(/\.ts:\d+/);
      expect(message).not.toContain('node_modules');
      expect(message).not.toContain(originalCwd);

      expect(exitSpy).not.toHaveBeenCalled();
      for (const call of errorSpy.mock.calls) {
        expect(call.some((arg) => arg instanceof Error)).toBe(false);
      }
    } finally {
      chmodSync(parentDir, 0o700);
    }
  });

  it('refuses an already-existing directory by throwing, like every other failure', async () => {
    const parentDir = tempTree('bs-init-240-exists-');
    process.chdir(parentDir);
    mkdirSync(join(parentDir, 'mygame'));

    await expect(initCommand('mygame', { withoutRulebook: true })).rejects.toThrow(/already exists/);
    expect(exitSpy).not.toHaveBeenCalled();
  });

  it('refuses --additional-source without --rulebook, before anything is created (#305)', async () => {
    const parentDir = tempTree('bs-init-305-no-primary-');
    process.chdir(parentDir);

    const message = await rejectionMessage(
      initCommand('mygame', { withoutRulebook: true, additionalSource: [join(parentDir, 'ref.md')] }),
    );
    expect(message).toMatch(/--additional-source needs --rulebook/);
    expect(readdirSync(parentDir)).toEqual([]);
  });

  it('refuses a missing rulebook decision by throwing, so the message survives to the terminal', async () => {
    const parentDir = tempTree('bs-init-240-rulebook-');
    process.chdir(parentDir);

    await expect(initCommand('mygame', {})).rejects.toThrow(/--without-rulebook/);
    expect(readdirSync(parentDir)).toEqual([]);
    expect(exitSpy).not.toHaveBeenCalled();
  });
});

describe('initCommand — a failed init leaves nothing behind (#242)', () => {
  const originalCwd = process.cwd();
  let written: string[];

  beforeEach(() => {
    // ora writes the spinner to stderr and the scaffold logs to stdout, so both are captured in order.
    written = [];
    const capture = (chunk: unknown): boolean => {
      written.push(String(chunk));
      return true;
    };
    vi.spyOn(process.stdout, 'write').mockImplementation(capture as never);
    vi.spyOn(process.stderr, 'write').mockImplementation(capture as never);
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => capture(args.join(' ')));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.chdir(originalCwd);
  });

  it('removes the project directory it created when a later step fails', async () => {
    const parentDir = tempTree('bs-init-242-cleanup-');
    process.chdir(parentDir);

    await expect(
      initCommand('mygame', { rulebook: join(parentDir, 'nonexistent', 'rules.pdf') }),
    ).rejects.toThrow(/Rulebook not found/);

    expect(existsSync(join(parentDir, 'mygame'))).toBe(false);
    expect(readdirSync(parentDir)).toEqual([]);
  });

  it('never claims success before a step that can still fail', async () => {
    const parentDir = tempTree('bs-init-242-ordering-');
    process.chdir(parentDir);

    await expect(
      initCommand('mygame', { rulebook: join(parentDir, 'nonexistent', 'rules.pdf') }),
    ).rejects.toThrow(/Rulebook not found/);

    expect(written.join('')).not.toContain('successfully');
  });

  it('keeps a directory that was already there, because that one is the user\'s', async () => {
    const parentDir = tempTree('bs-init-242-preexisting-');
    process.chdir(parentDir);
    mkdirSync(join(parentDir, 'mygame'));
    writeFileSync(join(parentDir, 'mygame', 'the-users-file.txt'), 'not ours to delete');

    await expect(
      initCommand('mygame', { rulebook: join(parentDir, 'nonexistent', 'rules.pdf') }),
    ).rejects.toThrow(/already exists/);

    expect(existsSync(join(parentDir, 'mygame', 'the-users-file.txt'))).toBe(true);
  });
});

describe('initCommand --into-existing — scaffold into the repository you are in (#304)', () => {
  const originalCwd = process.cwd();
  const GIT = '-c user.name=Test -c user.email=test@example.com';

  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.chdir(originalCwd);
  });

  function researchRepo(prefix: string): string {
    const repo = join(tempTree(prefix), 'research');
    mkdirSync(repo);
    writeFileSync(join(repo, 'notes.md'), '# Design notes\n');
    execSync(`git init -q && git add -A && git ${GIT} commit -q -m research`, { cwd: repo });
    return repo;
  }

  function rulebook(): string {
    const path = join(tempTree('bs-init-304-rulebook-'), 'rules.txt');
    writeFileSync(path, 'Each player draws five cards.\n');
    return path;
  }

  function snapshot(root: string, skipGit = false): Map<string, string> {
    const files = new Map<string, string>();
    for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const full = join(entry.parentPath, entry.name);
      const rel = full.slice(root.length + 1);
      if (skipGit && rel.split('/')[0] === '.git') continue;
      files.set(rel, readFileSync(full, 'base64'));
    }
    return files;
  }

  const head = (repo: string): string =>
    execSync('git rev-list --all', { cwd: repo, encoding: 'utf-8' }).trim();

  it('produces the same tree and hook as a fresh init, and leaves history alone', async () => {
    const source = rulebook();

    const parent = tempTree('bs-init-304-fresh-');
    process.chdir(parent);
    await initCommand('sample-game', { rulebook: source, edition: 'First' });
    const fresh = join(parent, 'sample-game');

    const repo = researchRepo('bs-init-304-into-');
    const history = head(repo);
    process.chdir(repo);
    await initCommand('sample-game', { rulebook: source, edition: 'First', intoExisting: true });

    const scaffolded = snapshot(repo, true);
    expect(scaffolded.get('notes.md')).toBe(Buffer.from('# Design notes\n').toString('base64'));
    scaffolded.delete('notes.md');
    const freshTree = snapshot(fresh, true);
    expect(freshTree.has('.agent-policy.json')).toBe(true);
    freshTree.delete('.agent-policy.json');
    expect(scaffolded).toEqual(freshTree);

    const hook = (root: string) => readFileSync(join(root, '.git', 'hooks', 'pre-commit'), 'utf-8');
    expect(hook(repo)).toBe(hook(fresh));
    expect(hook(repo)).toContain('BoardSmith ingest synthesis');

    expect(head(repo)).toBe(history);
    const untracked = execSync('git status --porcelain', { cwd: repo, encoding: 'utf-8' });
    expect(untracked).toContain('?? package.json');
  });

  it('changes nothing and names every conflicting path when a scaffold file already exists', async () => {
    const repo = researchRepo('bs-init-304-conflict-');
    writeFileSync(join(repo, '.gitignore'), 'secrets/\n');
    writeFileSync(join(repo, 'tsconfig.json'), '{}\n');
    mkdirSync(join(repo, 'design', 'rulebook'), { recursive: true });
    writeFileSync(join(repo, 'design', 'rulebook', 'INDEX.md'), '# mine\n');
    const before = snapshot(repo);
    process.chdir(repo);

    const message = await rejectionMessage(
      initCommand('sample-game', { rulebook: rulebook(), intoExisting: true }),
    );

    expect(message).toContain('.gitignore');
    expect(message).toContain('tsconfig.json');
    expect(message).toContain(join('design', 'rulebook', 'INDEX.md'));
    expect(message).not.toContain('package.json');
    expect(snapshot(repo)).toEqual(before);
  });

  it('treats an additional source already archived in the repository as a conflict, changing nothing (#305)', async () => {
    const repo = researchRepo('bs-init-305-conflict-');
    mkdirSync(join(repo, 'design', 'rulebook', 'source'), { recursive: true });
    writeFileSync(join(repo, 'design', 'rulebook', 'source', 'reference.txt'), 'copied by hand\n');
    const before = snapshot(repo);
    const reference = join(tempTree('bs-init-305-reference-'), 'reference.txt');
    writeFileSync(reference, 'Battles follow this reference.\n');
    process.chdir(repo);

    const message = await rejectionMessage(
      initCommand('sample-game', { rulebook: rulebook(), additionalSource: [reference], intoExisting: true }),
    );

    expect(message).toContain(join('design', 'rulebook', 'source', 'reference.txt'));
    expect(snapshot(repo)).toEqual(before);
  });

  it('refuses a directory that is not the top of a git repository, and creates nothing', async () => {
    const plain = tempTree('bs-init-304-plain-');
    process.chdir(plain);
    await expect(
      initCommand('sample-game', { withoutRulebook: true, intoExisting: true }),
    ).rejects.toThrow(/not the top folder of a git repository/);
    expect(readdirSync(plain)).toEqual([]);

    const repo = researchRepo('bs-init-304-nested-');
    const nested = join(repo, 'game');
    mkdirSync(nested);
    const before = snapshot(repo);
    process.chdir(nested);
    await expect(
      initCommand('sample-game', { withoutRulebook: true, intoExisting: true }),
    ).rejects.toThrow(/not the top folder of a git repository/);
    expect(snapshot(repo)).toEqual(before);
  });

  it('scaffolds into a linked worktree, whose .git is a file, and installs the hook git runs there (#1321)', async () => {
    const repo = researchRepo('bs-init-1321-worktree-');
    const worktree = join(dirname(repo), 'wt');
    execSync(`git worktree add -q "${worktree}"`, { cwd: repo });
    process.chdir(worktree);

    await initCommand('sample-game', { withoutRulebook: true, intoExisting: true });

    expect(existsSync(join(worktree, 'boardsmith.json'))).toBe(true);
    expect(readFileSync(join(repo, '.git', 'hooks', 'pre-commit'), 'utf-8')).toContain('BoardSmith ingest synthesis');
  });

  it('leaves the repository exactly as it was when a later step fails', async () => {
    const repo = researchRepo('bs-init-304-failure-');
    const before = snapshot(repo);
    process.chdir(repo);

    await expect(
      initCommand('sample-game', { rulebook: join(repo, 'missing', 'rules.pdf'), intoExisting: true }),
    ).rejects.toThrow(/Rulebook not found/);

    expect(snapshot(repo)).toEqual(before);
    expect(readdirSync(repo).sort()).toEqual(['.git', 'notes.md']);
  });

  it("keeps a pre-commit hook the designer already has, as a fresh init does", async () => {
    const repo = researchRepo('bs-init-304-hook-');
    const own = '#!/bin/sh\necho mine\n';
    writeFileSync(join(repo, '.git', 'hooks', 'pre-commit'), own);
    process.chdir(repo);

    await initCommand('sample-game', { withoutRulebook: true, intoExisting: true });

    expect(readFileSync(join(repo, '.git', 'hooks', 'pre-commit'), 'utf-8')).toBe(own);
    expect(existsSync(join(repo, 'boardsmith.json'))).toBe(true);
  });

  it('says a pre-commit hook it cannot read was left alone because it could not be read (#1110)', async () => {
    const repo = researchRepo('bs-init-304-hook-');
    const hook = join(repo, '.git', 'hooks', 'pre-commit');
    writeFileSync(hook, '#!/bin/sh\necho mine\n');
    chmodSync(hook, 0o200);
    process.chdir(repo);
    const log = vi.mocked(console.log);
    try {
      await initCommand('sample-game', { withoutRulebook: true, intoExisting: true });
    } finally {
      chmodSync(hook, 0o755);
    }
    expect(log.mock.calls.flat().join('\n')).toContain('Left .git/hooks/pre-commit alone: could not read it');
    expect(readFileSync(hook, 'utf-8')).toBe('#!/bin/sh\necho mine\n');
  });

  it('names where it installed the hook, which is where core.hooksPath points (#1186)', async () => {
    const repo = researchRepo('bs-init-1186-hook-');
    execSync('git config core.hooksPath githooks', { cwd: repo });
    appendFileSync(join(repo, '.git', 'info', 'exclude'), 'githooks/\n');
    process.chdir(repo);

    await initCommand('sample-game', { withoutRulebook: true, intoExisting: true });

    expect(vi.mocked(console.log).mock.calls.flat().join('\n')).toContain(`installed the ingest pre-commit hook at ${join('githooks', 'pre-commit')}`);
    expect(existsSync(join(repo, 'githooks', 'pre-commit'))).toBe(true);
  });

  it('writes nothing into a hooks folder the repository tracks, and says why (#1301)', async () => {
    const repo = researchRepo('bs-init-1301-hook-');
    execSync('git config core.hooksPath .husky', { cwd: repo });
    process.chdir(repo);

    await initCommand('sample-game', { withoutRulebook: true, intoExisting: true });

    const path = join('.husky', 'pre-commit');
    expect(vi.mocked(console.log).mock.calls.flat().join('\n')).toContain(ingestHookAdvice({ state: 'in-project', path, absolute: join(repo, path) }));
    expect(existsSync(join(repo, '.husky', 'pre-commit'))).toBe(false);
  });

  it('writes nothing into a hooks folder outside the repository, and names it (#1186)', async () => {
    const repo = researchRepo('bs-init-1186-hook-');
    const shared = join(dirname(repo), 'shared-hooks');
    mkdirSync(shared);
    execSync(`git config core.hooksPath "${shared}"`, { cwd: repo });
    process.chdir(repo);

    await initCommand('sample-game', { withoutRulebook: true, intoExisting: true });

    expect(vi.mocked(console.log).mock.calls.flat().join('\n')).toContain(`Left ${join(realpathSync(shared), 'pre-commit')} alone`);
    expect(readdirSync(shared)).toEqual([]);
  });
});

// Loaded at collection, where no test timeout applies: the first import transforms the engine (#428).
async function loadScaffoldedRules() {
  const originalCwd = process.cwd();
  const shown = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const { projectPath } = await scaffoldProject('bs-init-309-', 'warning-free-game', { withoutRulebook: true });
    mkdirSync(join(projectPath, 'node_modules'));
    symlinkSync(join(__dirname, '..', '..', '..'), join(projectPath, 'node_modules', 'boardsmith'), 'dir');
    // Dynamic import: the rules module is the one this scaffold just wrote.
    const rules = await import(join(projectPath, 'src', 'rules', 'index.ts'));
    return { gameClass: rules.gameDefinition.gameClass, loadWarnings: shown.mock.calls.map((call) => String(call[0])) };
  } finally {
    shown.mockRestore();
    process.chdir(originalCwd);
  }
}

const scaffolded309 = await loadScaffoldedRules();

describe('initCommand — a scaffolded game plays with no warnings (#309)', () => {
  let warn: MockInstance<typeof console.warn>;

  beforeEach(() => {
    // Warnings show once per key per process, so clear them or an earlier test may use this one up.
    _clearShownWarnings();
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    warn.mockRestore();
  });

  const newGame = () =>
    createTestGame(scaffolded309.gameClass, { playerCount: 2, seed: 'issue-309' });

  const warnings = () => [...scaffolded309.loadWarnings, ...warn.mock.calls.map((call) => String(call[0]))];

  it("plays the first turn, draw then play, without a warning", () => {
    const game = newGame();

    game.doAction(1, 'draw');
    const [card] = game.action('play', 1).getChoices('card');
    game.action('play', 1).select('card', card).execute();

    expect(warnings()).toEqual([]);
  });

  it('plays to the end without a warning', async () => {
    const results = await simulateRandomGames(scaffolded309.gameClass, {
      count: 1,
      playerCounts: [2],
      seed: 'issue-309',
    });

    expect(results.games.map((g) => g.error)).toEqual([undefined]);
    expect(results.completed).toBe(1);
    expect(warnings()).toEqual([]);
  });
});
