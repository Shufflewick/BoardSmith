// preserveSymlinks makes TypeScript resolve from where a file sits, not up into this checkout's node_modules.
import { mkdirSync, readFileSync, symlinkSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { tempTree } from '../testing/temp-tree.test-helper.js';
import { INSTALLED_MODULES } from '../testing/installed-modules.test-helper.js';
import { REPO_ROOT } from '../cli/spawn-cli.test-helper.js';
import { gameTsConfig } from '../cli/lib/game-tsconfig.test-helper.js';

// Links the files this check reads, so `vitest run --changed` runs it when only one changes (#1504).
import.meta.glob('/package-lock.json');

const SUPPLIED_BY_THE_CONSUMER = ['typescript', 'vue', 'vue-tsc'] as const;

interface LockPackage {
  readonly dev?: boolean;
  readonly dependencies?: Record<string, string>;
  readonly peerDependencies?: Record<string, string>;
}

const PREFIX = 'node_modules/';

function lockPackages(): Record<string, LockPackage> {
  const lock = JSON.parse(readFileSync(join(REPO_ROOT, 'package-lock.json'), 'utf8')) as {
    packages: Record<string, LockPackage>;
  };
  return lock.packages;
}

function productionClosure(): string[] {
  return Object.entries(lockPackages())
    .filter(([path, entry]) => path.startsWith(PREFIX) && !entry.dev)
    .map(([path]) => path.slice(PREFIX.length))
    .filter((name) => !name.includes(PREFIX));
}

// A package needs its own dependencies reachable; vue alone fails with a misleading 'no exported member'.
function transitiveClosure(names: readonly string[]): string[] {
  const lock = lockPackages();
  const found = new Set<string>();
  const queue = [...names];

  while (queue.length > 0) {
    const name = queue.shift() as string;
    if (found.has(name)) continue;
    found.add(name);

    const entry = lock[`${PREFIX}${name}`];
    if (!entry) continue;
    for (const dep of Object.keys({ ...entry.dependencies, ...entry.peerDependencies })) {
      if (lock[`${PREFIX}${name}${PREFIX}${dep}`]) continue;
      queue.push(dep);
    }
  }

  return [...found];
}

export function declaredPeers(): string[] {
  const manifest = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')) as {
    peerDependencies?: Record<string, string>;
  };
  return Object.keys(manifest.peerDependencies ?? {});
}

interface ConsumerInstall {
  readonly entryPoints: readonly string[];
  readonly alsoInstalled?: readonly string[];
}

export function consumerInstall({ entryPoints, alsoInstalled = [] }: ConsumerInstall): string {
  const root = tempTree('bs-consumer-install-');
  const modules = join(root, 'node_modules');

  const present = new Set([
    ...productionClosure(),
    ...transitiveClosure([...SUPPLIED_BY_THE_CONSUMER, ...alsoInstalled]),
  ]);
  for (const name of present) {
    const from = join(INSTALLED_MODULES, name);
    if (!existsSync(from)) continue;
    const to = join(modules, name);
    mkdirSync(dirname(to), { recursive: true });
    symlinkSync(from, to);
  }

  const installed = join(modules, '@boardsmith/engine');
  mkdirSync(installed, { recursive: true });
  symlinkSync(join(REPO_ROOT, 'src'), join(installed, 'src'));
  symlinkSync(join(REPO_ROOT, 'package.json'), join(installed, 'package.json'));

  writeFileSync(
    join(root, 'tsconfig.json'),
    JSON.stringify(
      {
        ...JSON.parse(gameTsConfig([])),
        // `files`, not `include`: the scaffold's `exclude` skips `node_modules`, where these entry points sit.
        files: entryPoints.map((entry) => `node_modules/@boardsmith/engine/${entry}`),
      },
      null,
      2,
    ),
  );

  return root;
}
