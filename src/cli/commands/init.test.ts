import { describe, it, expect, afterEach, beforeEach, vi, type MockInstance } from 'vitest';
import { appendFileSync, chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { dirname, join, sep } from 'node:path';
import { initCommand, type InitOptions } from './init.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { ingestHookAdvice } from '../lib/ingest-hook.js';
import { rejectionMessage } from '../../testing/rejection.test-helper.js';
import { stubHome } from '../../testing/home.test-helper.js';
import { installSkillsCommand } from './skills-command.js';
import { agentCommand } from './agent.js';
import { hashSkillsTree, SKILLS_TREE_ABSENT } from '../lib/skills-tree-hash.js';

// Links the pages init builds AGENTS.md from, so --changed runs this test when one alone changes.
import.meta.glob('../new-game/*.md', { query: '?raw' });

// An install writes 145 files, which on a busy machine takes longer than the default limit.
vi.setConfig({ testTimeout: 60_000 });

async function scaffoldProject(
  prefix: string,
  name: string,
  options: InitOptions,
): Promise<{ parentDir: string; projectPath: string }> {
  const parentDir = tempTree(prefix);
  await initCommand(name, parentDir, options);
  return { parentDir, projectPath: join(parentDir, name) };
}

function scaffoldSuite(prefix: string, defaultName: string, defaultOptions: InitOptions) {
  const project = { path: '' };

  async function scaffold(name = defaultName, options = defaultOptions): Promise<string> {
    ({ projectPath: project.path } = await scaffoldProject(prefix, name, options));
    return project.path;
  }

  const read = (relative: string): string => readFileSync(join(project.path, relative), 'utf-8');
  const has = (relative: string): boolean => existsSync(join(project.path, relative));

  return { scaffold, read, has };
}
import { validateAssetPaths } from './validate.js';
import { ASSET_PATH_KEYS } from '../lib/config-schema.js';

describe('initCommand --additional-source (#305)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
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
  let parentDir: string;

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('initializes a git repository in the scaffolded project directory', async () => {
    parentDir = tempTree('bs-init-git-');
    await initCommand('git-init-test-game', parentDir);
    const projectPath = join(parentDir, 'git-init-test-game');
    expect(existsSync(join(projectPath, '.git'))).toBe(true);
  });

  it('commits the scaffold on main with the agent-policy config the merges read (#1675)', async () => {
    parentDir = tempTree('bs-init-main-');
    vi.stubEnv('GIT_CONFIG_COUNT', '1');
    vi.stubEnv('GIT_CONFIG_KEY_0', 'init.defaultBranch');
    vi.stubEnv('GIT_CONFIG_VALUE_0', 'master');
    await initCommand('git-main-test-game', parentDir);
    const projectPath = join(parentDir, 'git-main-test-game');
    const git = (args: string) => execSync(`git ${args}`, { cwd: projectPath, encoding: 'utf-8' }).trim();
    expect(git('symbolic-ref --short HEAD')).toBe('main');
    expect(JSON.parse(git('show HEAD:.agent-policy.json'))).toEqual({ preset: 'boardsmith-game' });
  });

  it("commits the game's agent instructions: hard rules in AGENTS.md, which CLAUDE.md imports (#2123)", async () => {
    parentDir = tempTree('bs-init-agents-');
    await initCommand('agents-test-game', parentDir);
    const git = (args: string) => execSync(`git ${args}`, { cwd: join(parentDir, 'agents-test-game'), encoding: 'utf-8' });
    expect(git('show HEAD:CLAUDE.md')).toBe('@AGENTS.md\n');
    expect(git('show HEAD:AGENTS.md')).toMatch(/^## Hard rules$/m);
  });

  it('commits the archived rulebook with the scaffold, leaving nothing untracked', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const rules = join(tempTree('bs-init-rulebook-commit-'), 'rules.md');
    writeFileSync(rules, '# Rules\n\nRoll a die.\n');
    const { projectPath } = await scaffoldProject('bs-init-rulebook-git-', 'committed-rulebook-game', { rulebook: rules });
    const git = (args: string) => execSync(`git ${args}`, { cwd: projectPath, encoding: 'utf-8' }).trim();
    expect(git('status --porcelain')).toBe('');
    expect(git('show HEAD:design/rulebook/INDEX.md')).toMatch(/^Source: rulebook\/source\/rules\.md$/m);
  });

  it('is non-fatal to scaffolding when the commit fails (no git identity)', async () => {
    // No git identity makes the commit fail while git init and add succeed, forcing the failure path.
    parentDir = tempTree('bs-init-git-noid-');
    for (const variable of ['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM']) vi.stubEnv(variable, '/dev/null');
    for (const variable of ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL']) vi.stubEnv(variable, '');
    await expect(initCommand('git-init-noid-game', parentDir)).resolves.toBeUndefined();
    const projectPath = join(parentDir, 'git-init-noid-game');
    expect(existsSync(join(projectPath, 'package.json'))).toBe(true);
    expect(existsSync(join(projectPath, '.git'))).toBe(true);
  });
});


describe('initCommand — a scaffolded project is portable and has no dangling assets (issue 142)', () => {
  const { scaffold, read } = scaffoldSuite('bs-init-scaffold-', 'scaffold-defects-game', {});

  it('writes a relative boardsmith dependency path, never an absolute one', async () => {
    const projectPath = await scaffold();
    const link: string = JSON.parse(read('package.json')).dependencies['@boardsmith/engine'];

    expect(link.startsWith('file:')).toBe(true);
    expect(link.startsWith('file:/')).toBe(false);
    expect(existsSync(join(projectPath, link.replace(/^file:/, ''), 'src', 'stepped'))).toBe(true);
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


describe('init command — <name> is a name, and a failure is one clean line (#240)', () => {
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
  });

  it('refuses a path-shaped name and creates nothing', async () => {
    const parentDir = tempTree('bs-init-240-path-');

    await expect(initCommand('/private/tmp/scratch/mygame', parentDir))
      .rejects.toThrow(/path, not a name/);

    expect(existsSync(join(parentDir, 'private'))).toBe(false);
    expect(readdirSync(parentDir)).toEqual([]);
    expect(exitSpy).not.toHaveBeenCalled();
  });

  it('refuses a name that would scaffold TypeScript that cannot parse', async () => {
    const parentDir = tempTree('bs-init-240-invalid-');

    await expect(initCommand('My Game', parentDir)).rejects.toThrow(/kebab-case/);
    expect(readdirSync(parentDir)).toEqual([]);
  });

  // Windows chmod sets only the read-only flag, which a folder ignores, so it cannot make one unwritable.
  it.skipIf(process.platform === 'win32')('reports a failure as a thrown message, never as a printed Error object', async () => {
    const parentDir = tempTree('bs-init-240-unwritable-');
    chmodSync(parentDir, 0o500);

    try {
      const message = await rejectionMessage(initCommand('mygame', parentDir));

      expect(message).toContain('mygame');
      expect(message).not.toMatch(/\n\s+at /);
      expect(message).not.toMatch(/\.ts:\d+/);
      expect(message).not.toContain('node_modules');
      expect(message).not.toContain(process.cwd());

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
    mkdirSync(join(parentDir, 'mygame'));

    await expect(initCommand('mygame', parentDir)).rejects.toThrow(/already exists/);
    expect(exitSpy).not.toHaveBeenCalled();
  });

  it.each<[string, InitOptions]>([
    ['--additional-source', { additionalSource: ['ref.md'] }],
    ['--edition', { edition: 'Second' }],
  ])('refuses %s without --rulebook, before anything is created (#305, #2234)', async (flag, options) => {
    const parentDir = tempTree('bs-init-305-no-primary-');

    const message = await rejectionMessage(initCommand('mygame', parentDir, options));
    expect(message).toContain(`${flag} needs --rulebook`);
    expect(readdirSync(parentDir)).toEqual([]);
  });

});

describe('initCommand — a failed init leaves nothing behind (#242)', () => {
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
  });

  it('removes the project directory it created when a later step fails', async () => {
    const parentDir = tempTree('bs-init-242-cleanup-');

    await expect(
      initCommand('mygame', parentDir, { rulebook: join(parentDir, 'nonexistent', 'rules.pdf') }),
    ).rejects.toThrow(/Rulebook not found/);

    expect(existsSync(join(parentDir, 'mygame'))).toBe(false);
    expect(readdirSync(parentDir)).toEqual([]);
  });

  it('never claims success before a step that can still fail', async () => {
    const parentDir = tempTree('bs-init-242-ordering-');

    await expect(
      initCommand('mygame', parentDir, { rulebook: join(parentDir, 'nonexistent', 'rules.pdf') }),
    ).rejects.toThrow(/Rulebook not found/);

    expect(written.join('')).not.toContain('successfully');
  });

  it('keeps a directory that was already there, because that one is the user\'s', async () => {
    const parentDir = tempTree('bs-init-242-preexisting-');
    mkdirSync(join(parentDir, 'mygame'));
    writeFileSync(join(parentDir, 'mygame', 'the-users-file.txt'), 'not ours to delete');

    await expect(
      initCommand('mygame', parentDir, { rulebook: join(parentDir, 'nonexistent', 'rules.pdf') }),
    ).rejects.toThrow(/already exists/);

    expect(existsSync(join(parentDir, 'mygame', 'the-users-file.txt'))).toBe(true);
  });
});

describe('initCommand --into-existing — scaffold into the repository you are in (#304)', () => {
  const GIT = '-c user.name=Test -c user.email=test@example.com';

  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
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
      // With /, the way the test names files on every platform.
      const rel = full.slice(root.length + 1).split(sep).join('/');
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
    await initCommand('sample-game', parent, { rulebook: source, edition: 'First' });
    const fresh = join(parent, 'sample-game');

    const repo = researchRepo('bs-init-304-into-');
    const history = head(repo);
    await initCommand('sample-game', repo, { rulebook: source, edition: 'First', intoExisting: true });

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

    const message = await rejectionMessage(
      initCommand('sample-game', repo, { rulebook: rulebook(), intoExisting: true }),
    );

    expect(message).toContain('.gitignore');
    expect(message).toContain('tsconfig.json');
    expect(message).toContain(join('design', 'rulebook', 'INDEX.md'));
    expect(message).not.toContain('package.json');
    expect(snapshot(repo)).toEqual(before);
  });

  it("keeps the repository's own AGENTS.md and CLAUDE.md (#2123)", async () => {
    const repo = researchRepo('bs-init-2123-instructions-');
    writeFileSync(join(repo, 'AGENTS.md'), '# Research\n\n## Hard rules\n\n- Never publish the notes.\n');
    writeFileSync(join(repo, 'CLAUDE.md'), '@AGENTS.md\n\nRead notes.md first.\n');

    await initCommand('sample-game', repo, { rulebook: rulebook(), intoExisting: true });

    expect(readFileSync(join(repo, 'AGENTS.md'), 'utf-8')).toBe('# Research\n\n## Hard rules\n\n- Never publish the notes.\n');
    expect(readFileSync(join(repo, 'CLAUDE.md'), 'utf-8')).toBe('@AGENTS.md\n\nRead notes.md first.\n');
  });

  it("adds the AGENTS.md import to the repository's own CLAUDE.md, keeping what it says (#2123)", async () => {
    const repo = researchRepo('bs-init-2123-import-');
    writeFileSync(join(repo, 'CLAUDE.md'), 'Read notes.md first.\n');

    await initCommand('sample-game', repo, { rulebook: rulebook(), intoExisting: true });

    expect(readFileSync(join(repo, 'CLAUDE.md'), 'utf-8')).toBe('Read notes.md first.\n\n@AGENTS.md\n');
    expect(readFileSync(join(repo, 'AGENTS.md'), 'utf-8')).toMatch(/^## Hard rules$/m);
  });

  it('treats an additional source already archived in the repository as a conflict, changing nothing (#305)', async () => {
    const repo = researchRepo('bs-init-305-conflict-');
    mkdirSync(join(repo, 'design', 'rulebook', 'source'), { recursive: true });
    writeFileSync(join(repo, 'design', 'rulebook', 'source', 'reference.txt'), 'copied by hand\n');
    const before = snapshot(repo);
    const reference = join(tempTree('bs-init-305-reference-'), 'reference.txt');
    writeFileSync(reference, 'Battles follow this reference.\n');

    const message = await rejectionMessage(
      initCommand('sample-game', repo, { rulebook: rulebook(), additionalSource: [reference], intoExisting: true }),
    );

    expect(message).toContain(join('design', 'rulebook', 'source', 'reference.txt'));
    expect(snapshot(repo)).toEqual(before);
  });

  it('refuses a directory that is not the top of a git repository, and creates nothing', async () => {
    const plain = tempTree('bs-init-304-plain-');
    await expect(
      initCommand('sample-game', plain, { intoExisting: true }),
    ).rejects.toThrow(/not the top folder of a git repository/);
    expect(readdirSync(plain)).toEqual([]);

    const repo = researchRepo('bs-init-304-nested-');
    const nested = join(repo, 'game');
    mkdirSync(nested);
    const before = snapshot(repo);
    await expect(
      initCommand('sample-game', nested, { intoExisting: true }),
    ).rejects.toThrow(/not the top folder of a git repository/);
    expect(snapshot(repo)).toEqual(before);
  });

  it('scaffolds into a linked worktree, whose .git is a file, and installs the hook git runs there (#1321)', async () => {
    const repo = researchRepo('bs-init-1321-worktree-');
    const worktree = join(dirname(repo), 'wt');
    execSync(`git worktree add -q "${worktree}"`, { cwd: repo });

    await initCommand('sample-game', worktree, { intoExisting: true });

    expect(existsSync(join(worktree, 'boardsmith.json'))).toBe(true);
    expect(readFileSync(join(repo, '.git', 'hooks', 'pre-commit'), 'utf-8')).toContain('BoardSmith ingest synthesis');
  });

  it('leaves the repository exactly as it was when a later step fails', async () => {
    const repo = researchRepo('bs-init-304-failure-');
    const before = snapshot(repo);

    await expect(
      initCommand('sample-game', repo, { rulebook: join(repo, 'missing', 'rules.pdf'), intoExisting: true }),
    ).rejects.toThrow(/Rulebook not found/);

    expect(snapshot(repo)).toEqual(before);
    expect(readdirSync(repo).sort()).toEqual(['.git', 'notes.md']);
  });

  it.each([
    ['save-exact=true', 'save-exact=true\n@boardsmith:registry=https://boardsmith.dev\n'],
    ['@boardsmith:registry=https://npm.example.com/\n', '@boardsmith:registry=https://npm.example.com/\n'],
  ])("keeps the repository's own .npmrc, adding BoardSmith's registry when it names none: %j (#2234)", async (own, kept) => {
    const repo = researchRepo('bs-init-2234-npmrc-');
    writeFileSync(join(repo, '.npmrc'), own);

    await initCommand('sample-game', repo, { intoExisting: true });

    expect(readFileSync(join(repo, '.npmrc'), 'utf-8')).toBe(kept);
  });

  it("keeps a pre-commit hook the designer already has, as a fresh init does", async () => {
    const repo = researchRepo('bs-init-304-hook-');
    const own = '#!/bin/sh\necho mine\n';
    writeFileSync(join(repo, '.git', 'hooks', 'pre-commit'), own);

    await initCommand('sample-game', repo, { intoExisting: true });

    expect(readFileSync(join(repo, '.git', 'hooks', 'pre-commit'), 'utf-8')).toBe(own);
    expect(existsSync(join(repo, 'boardsmith.json'))).toBe(true);
  });

  // Windows chmod sets only the read-only flag, so it cannot make a file unreadable.
  it.skipIf(process.platform === 'win32')('says a pre-commit hook it cannot read was left alone because it could not be read (#1110)', async () => {
    const repo = researchRepo('bs-init-304-hook-');
    const hook = join(repo, '.git', 'hooks', 'pre-commit');
    writeFileSync(hook, '#!/bin/sh\necho mine\n');
    chmodSync(hook, 0o200);
    const log = vi.mocked(console.log);
    try {
      await initCommand('sample-game', repo, { intoExisting: true });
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

    await initCommand('sample-game', repo, { intoExisting: true });

    expect(vi.mocked(console.log).mock.calls.flat().join('\n')).toContain('installed the ingest pre-commit hook at githooks/pre-commit');
    expect(existsSync(join(repo, 'githooks', 'pre-commit'))).toBe(true);
  });

  it('writes nothing into a hooks folder the repository tracks, and says why (#1301)', async () => {
    const repo = researchRepo('bs-init-1301-hook-');
    execSync('git config core.hooksPath .husky', { cwd: repo });

    await initCommand('sample-game', repo, { intoExisting: true });

    const path = '.husky/pre-commit';
    expect(vi.mocked(console.log).mock.calls.flat().join('\n')).toContain(ingestHookAdvice({ state: 'in-project', path, absolute: join(repo, '.husky', 'pre-commit') }));
    expect(existsSync(join(repo, '.husky', 'pre-commit'))).toBe(false);
  });

  it('writes nothing into a hooks folder outside the repository, and names it (#1186)', async () => {
    const repo = researchRepo('bs-init-1186-hook-');
    const shared = join(dirname(repo), 'shared-hooks');
    mkdirSync(shared);
    execSync(`git config core.hooksPath "${shared}"`, { cwd: repo });

    await initCommand('sample-game', repo, { intoExisting: true });

    expect(vi.mocked(console.log).mock.calls.flat().join('\n')).toContain(`Left ${join(realpathSync(shared), 'pre-commit')} alone`);
    expect(readdirSync(shared)).toEqual([]);
  });
});



describe('initCommand — a game made where the skills are installed locally gets its own copy (#2125)', () => {
  let home: string;
  let parent: string;

  beforeEach(async () => {
    const tree = tempTree('bs-init-2125-');
    home = join(tree, 'home');
    parent = join(tree, 'parent');
    mkdirSync(home);
    mkdirSync(parent);
    stubHome(home);
    // The test's home has no .gitconfig, so the scaffold commit needs an identity of its own.
    for (const variable of ['GIT_AUTHOR_NAME', 'GIT_COMMITTER_NAME']) vi.stubEnv(variable, 'Test');
    for (const variable of ['GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_EMAIL']) vi.stubEnv(variable, 'test@example.com');
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  async function initUnder(dir: string): Promise<string> {
    await installSkillsCommand({ kind: 'project', dir }, { skipLink: true });
    await initCommand('pebble-race', dir);
    return join(dir, 'pebble-race');
  }

  it('lets every role agent and the skills tree be found inside the game, and keeps them out of git', async () => {
    const game = await initUnder(parent);

    for (const harness of ['claude', 'codex', 'antigravity']) {
      vi.mocked(console.log).mockClear();
      await agentCommand('mechanical', { project: game, harness });
      expect(vi.mocked(console.log).mock.calls.flat()).toEqual(['mechanical: bs-mechanical']);
    }
    expect(await hashSkillsTree(game)).toBe(await hashSkillsTree(parent));
    expect(await hashSkillsTree(game)).not.toBe(SKILLS_TREE_ABSENT);
    expect(execSync('git status --porcelain', { cwd: game, encoding: 'utf-8' })).toBe('');

    mkdirSync(join(game, '.claude', 'skills', 'bs-house-rules'));
    writeFileSync(join(game, '.claude', 'skills', 'bs-house-rules', 'SKILL.md'), '# House rules\n');
    expect(execSync('git status --porcelain --untracked-files=all', { cwd: game, encoding: 'utf-8' })).toBe('?? .claude/skills/bs-house-rules/SKILL.md\n');
  });

  it('scaffolds a game when the home folder does not exist', async () => {
    stubHome(join(parent, 'no-such-home'));

    await initCommand('pebble-race', parent);

    expect(existsSync(join(parent, 'pebble-race', 'package.json'))).toBe(true);
  });

  it('copies nothing when init runs in the home folder, whose install every session already loads', async () => {
    const game = await initUnder(home);

    expect(existsSync(join(game, '.claude'))).toBe(false);
    expect(existsSync(join(game, '.agents'))).toBe(false);
    expect(existsSync(join(game, '.codex'))).toBe(false);
  });
});

describe('initCommand: each kind of game it starts (#2234)', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    ['table', {}, 'a table game', "rules.game({"],
    ['world', { world: true }, 'a persistent world', "rules.world({"],
    ['realtime', { realtime: true }, 'a real-time game', 'export const realtimeGame'],
  ] as const)('writes a %s and an AGENTS.md about it, and says to run dev through npx', async (backend, options, kind, rules) => {
    const { projectPath } = await scaffoldProject('bs-init-2234-', 'night-market', options);
    const read = (path: string): string => readFileSync(join(projectPath, path), 'utf-8');

    expect(JSON.parse(read('boardsmith.json')).backend).toBe(backend);
    expect(read('src/rules/index.ts')).toContain(rules);

    const agents = read('AGENTS.md');
    expect(agents).toMatch(/^# Night Market\n/);
    expect(agents).toContain(kind);
    expect(agents.match(/^## .*$/gm)).toEqual(['## Hard rules', '## Commands', '## The files', '## The API', '## A small example', '## The docs']);
    expect(agents).toContain('node_modules/@boardsmith/engine/docs/');
    expect(agents).not.toContain('<!-- typecheck');

    expect(vi.mocked(console.log).mock.calls.flat().join('\n')).toMatch(/cd night-market\n {2}npm install\n {2}npx boardsmith dev\n/);
  });
});
