import { describe, it, expect, vi } from 'vitest';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { fixtureSandbox } from '../../testing/fixture-sandbox.test-helper.js';
import { skillMarkdown } from '../slash-command/skill-markdown.test-helper.js';

// Each test starts node to run the installer, which on a busy machine takes longer than the default limit.
vi.setConfig({ testTimeout: 60_000 });

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

// Bundled the way dist/cli.js is, so the installer runs from one file under dist/.
const bundle = await build({
  entryPoints: [join(REPO_ROOT, 'src', 'cli', 'commands', 'skills-command.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
});
const bundleText = bundle.outputFiles[0].text;

function installedLayout(prefix: string, options: { shipsSource: boolean; checkout?: boolean; link?: boolean }) {
  const sandbox = fixtureSandbox(prefix);
  const game = join(sandbox.root, 'my-game');
  const pkg = options.checkout ? join(sandbox.root, 'BoardSmith') : join(game, 'node_modules', '@boardsmith/engine');
  mkdirSync(join(pkg, 'dist'), { recursive: true });
  if (options.checkout) mkdirSync(join(pkg, '.git'));
  mkdirSync(game, { recursive: true });
  writeFileSync(join(game, 'package.json'), JSON.stringify({ name: 'my-boardsmith-game' }));
  const npmCalls = join(sandbox.root, 'npm-calls');
  writeFileSync(join(sandbox.root, 'bin', 'npm'), `#!/bin/sh\necho "$*" >> '${npmCalls}'\n`, { mode: 0o755 });
  // The installer's shell is cmd.exe on Windows, which runs the .cmd stub, not the sh one.
  writeFileSync(
    join(sandbox.root, 'bin', 'npm.cmd'),
    `@node -e "require('fs').appendFileSync(process.argv[1], process.argv.slice(2).join(' ') + '\\n')" "${npmCalls}" %*\r\n`,
  );
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: '@boardsmith/engine', version: '0.0.0' }));
  writeFileSync(join(pkg, 'dist', 'cli.js'), bundleText);
  if (options.shipsSource) symlinkSync(join(REPO_ROOT, 'src'), join(pkg, 'src'));

  const staleSkill = join(sandbox.env.HOME!, '.claude', 'skills', 'bs-create-game', 'SKILL.md');
  mkdirSync(dirname(staleSkill), { recursive: true });
  writeFileSync(staleSkill, 'stale');

  const run = () =>
    spawnSync(
      'node',
      [
        '--input-type=module',
        '-e',
        'const m = await import(process.argv[1]); await m.installSkillsCommand({ kind: "home", dir: process.argv[3], codexHome: process.argv[4] }, { force: true, skipLink: process.argv[2] !== "link" });',
        pathToFileURL(join(pkg, 'dist', 'cli.js')).href,
        options.link ? 'link' : 'no-link',
        sandbox.env.HOME!,
        join(sandbox.env.HOME!, '.codex'),
      ],
      {
        cwd: game,
        // The link step runs the npm stub, so the permission model must let node start a process.
        env: options.link ? { ...sandbox.env, NODE_OPTIONS: `${sandbox.env.NODE_OPTIONS} --allow-child-process` } : sandbox.env,
        encoding: 'utf8',
      },
    );
  return { run, staleSkill, npmCalls };
}

describe('skills install from an installed copy (#723)', () => {
  it('reads the skills from the boardsmith package, not the game that installed it', () => {
    const { run, staleSkill } = installedLayout('bs-723-installed-', { shipsSource: true });

    const result = run();

    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(readFileSync(staleSkill, 'utf8')).toBe(
      skillMarkdown('bs/create-game.md').replaceAll('${CLAUDE_SKILL_DIR}/../', `${dirname(dirname(staleSkill))}/`),
    );
  });

  it('with --force, leaves the installed skills alone when the package has no skill sources', () => {
    const { run, staleSkill } = installedLayout('bs-723-no-source-', { shipsSource: false });

    const result = run();

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('skill sources');
    expect(readFileSync(staleSkill, 'utf8')).toBe('stale');
  });
});

describe('the global link from boardsmith skills install (#942)', () => {
  it('is skipped from an installed copy, saying why and what to do instead', () => {
    const { run, npmCalls } = installedLayout('bs-942-installed-', { shipsSource: true, link: true });

    const result = run();

    expect(result.status).toBe(0);
    expect(existsSync(npmCalls)).toBe(false);
    expect(result.stdout).toContain('Skipped linking BoardSmith globally');
    expect(result.stdout).toContain('npm link');
  });

  it('is made from a source checkout', () => {
    const { run, npmCalls } = installedLayout('bs-942-checkout-', { shipsSource: true, checkout: true, link: true });

    const result = run();

    expect(result.status).toBe(0);
    expect(readFileSync(npmCalls, 'utf8')).toBe('link --force\n');
  });
});
