import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import { vi } from 'vitest';
import { tempTree } from './temp-tree.test-helper.js';

interface FixtureSandbox {
  root: string;
  env: NodeJS.ProcessEnv;
}

const WINDOWS = process.platform === 'win32';

// The variables a sandbox points into its tree: Windows reads its home and temp folders from its own names.
const REDIRECTED = WINDOWS ? ['HOME', 'USERPROFILE', 'TMPDIR', 'TEMP', 'TMP', 'PATH'] : ['HOME', 'TMPDIR', 'PATH'];

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

function missingTool(tool: string): Error {
  return new Error(`${tool} is not on PATH, and this fixture runs it. Install ${tool}, then run the test again.`);
}

function resolveTool(tool: string): string {
  const found = spawnSync('sh', ['-c', 'command -v "$1"', 'sh', tool], { encoding: 'utf8' });
  const path = found.stdout.trim();
  if (found.status !== 0 || !path.startsWith('/')) throw missingTool(tool);
  return path;
}

// Windows has no sh to ask, so the tool is looked up the way cmd.exe does: each PATH folder, each PATHEXT ending.
function resolveWindowsTool(tool: string): string {
  const endings = (process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean);
  for (const dir of (process.env.PATH ?? '').split(delimiter).filter((d) => isAbsolute(d))) {
    for (const ending of endings) {
      const candidate = join(dir, tool + ending.toLowerCase());
      if (existsSync(candidate)) return candidate;
    }
  }
  throw missingTool(tool);
}

const allowed = (flag: string, also = ''): string => (process.allowedNodeEnvironmentFlags.has(flag) ? ` ${flag}${also}` : '');

// What a fixture running vitest adds: workers, and on Node 25+ the network (vite looks up localhost) and the inspector its coverage uses; --allow-net warns it is experimental, and fixtures assert their stderr.
export const VITEST_PERMISSIONS = ` --allow-child-process --allow-worker --allow-addons${allowed('--allow-inspector')}${allowed('--allow-net', ' --disable-warning=ExperimentalWarning')}`;

function nodeOptions(root: string): string {
  // Node 26 warns on stderr whenever a fixture adds --allow-child-process, and fixtures assert their stderr.
  return `--permission --allow-fs-read=* --allow-fs-write=${root} --disable-warning=SecurityWarning`;
}

function windowsSandbox(root: string, bin: string, home: string, tmp: string, tools: string[]): NodeJS.ProcessEnv {
  // spawn finds only .exe and .com on PATH, so a script wrapper in bin would never run: the tools' own folders go on PATH instead.
  const dirs = [bin, dirname(process.execPath), ...tools.map((tool) => dirname(resolveWindowsTool(tool)))];
  const system = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
  return withEnv(process.env, {
    HOME: home,
    USERPROFILE: home,
    TMPDIR: tmp,
    TEMP: tmp,
    TMP: tmp,
    PATH: [...new Set([...dirs, system])].join(delimiter),
    NODE_OPTIONS: nodeOptions(root),
  });
}

// Windows names are case-blind and a child sees the upper-case spelling of a duplicate, so an override first drops every spelling of its name.
export function withEnv(base: NodeJS.ProcessEnv, overrides: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const names = new Set(Object.keys(overrides).map((name) => (WINDOWS ? name.toUpperCase() : name)));
  const kept = Object.entries(base).filter(([name]) => !names.has(WINDOWS ? name.toUpperCase() : name));
  return { ...Object.fromEntries(kept), ...overrides };
}

export function fixtureSandbox(prefix: string, options: { tools?: string[] } = {}): FixtureSandbox {
  // The permission model compares resolved paths, and the macOS temp root is a symlink (/var -> /private/var).
  const root = realpathSync.native(tempTree(prefix));
  const bin = join(root, 'bin');
  const home = join(root, 'home');
  const tmp = join(root, 'tmp');
  for (const dir of [bin, home, tmp]) mkdirSync(dir);

  if (WINDOWS) return { root, env: windowsSandbox(root, bin, home, tmp, options.tools ?? []) };

  const targets: Record<string, string> = { node: process.execPath };
  for (const tool of options.tools ?? []) targets[tool] = resolveTool(tool);
  for (const [tool, target] of Object.entries(targets)) {
    writeFileSync(join(bin, tool), `#!/bin/sh\nexec ${shellQuote(target)} "$@"\n`, { mode: 0o755 });
  }

  return {
    root,
    env: {
      ...process.env,
      HOME: home,
      TMPDIR: tmp,
      PATH: `${bin}:/usr/bin:/bin`,
      NODE_OPTIONS: nodeOptions(root),
    },
  };
}

// For a fixture run in this process rather than spawned with sandbox.env; vi.unstubAllEnvs() restores them.
export function stubSandboxEnv(sandbox: FixtureSandbox): void {
  for (const key of REDIRECTED) vi.stubEnv(key, sandbox.env[key]);
}
