import { spawnSync } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempTree } from './temp-tree.test-helper.js';

interface FixtureSandbox {
  root: string;
  env: NodeJS.ProcessEnv;
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

function resolveTool(tool: string): string {
  const found = spawnSync('sh', ['-c', 'command -v "$1"', 'sh', tool], { encoding: 'utf8' });
  const path = found.stdout.trim();
  if (found.status !== 0 || !path.startsWith('/')) {
    throw new Error(`${tool} is not on PATH, and this fixture runs it. Install ${tool}, then run the test again.`);
  }
  return path;
}

export function fixtureSandbox(prefix: string, options: { tools?: string[] } = {}): FixtureSandbox {
  // The permission model compares resolved paths, and the macOS temp root is a symlink (/var -> /private/var).
  const root = realpathSync(tempTree(prefix));
  const bin = join(root, 'bin');
  const home = join(root, 'home');
  const tmp = join(root, 'tmp');
  for (const dir of [bin, home, tmp]) mkdirSync(dir);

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
      // Node 26 warns on stderr whenever a fixture adds --allow-child-process, and fixtures assert their stderr.
      NODE_OPTIONS: `--permission --allow-fs-read=* --allow-fs-write=${root} --disable-warning=SecurityWarning`,
    },
  };
}
