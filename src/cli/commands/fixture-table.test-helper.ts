import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { linkGameModules } from '../../testing/installed-modules.test-helper.js';
import { Started, startDev } from '../lib/started-processes.js';
import { REPO_ROOT } from '../spawn-cli.test-helper.js';

const INIT_WITHIN_MS = 120_000;

interface ServedTable {
  readonly hostUrl: string;
  readonly fixture: string;
}

type TableFiles = Readonly<Record<string, string>>;

function writeFixture(parent: string, name: string, flags: readonly string[], files: TableFiles): string {
  const init = spawnSync(process.execPath, [join(REPO_ROOT, 'bin', 'boardsmith.js'), 'init', name, '--without-rulebook', ...flags], {
    cwd: parent,
    encoding: 'utf8',
    timeout: INIT_WITHIN_MS,
  });
  if (init.status !== 0) {
    const why = init.error ? init.error.message : `it exited with code ${init.status}`;
    throw new Error(`boardsmith init could not scaffold the ${name} (${why}):\n${init.stdout}${init.stderr}`);
  }
  const dir = join(parent, name);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  linkGameModules(dir);
  return dir;
}

export function withFixtureTable<T>(
  body: (served: ServedTable) => Promise<T>,
  files: TableFiles = {},
  devFlags: readonly string[] = [],
): Promise<T> {
  return withFixtureProject('table-fixture', [], files, body, devFlags);
}

export function withFixtureRealtime<T>(body: (served: ServedTable) => Promise<T>, devFlags: readonly string[] = [], files: TableFiles = {}): Promise<T> {
  return withFixtureProject('realtime-fixture', ['--realtime'], files, body, devFlags);
}

async function withFixtureProject<T>(
  name: string,
  flags: readonly string[],
  files: TableFiles,
  body: (served: ServedTable) => Promise<T>,
  devFlags: readonly string[],
): Promise<T> {
  // On macOS the temp root is a symlink, and Vite resolves the project by its real path.
  const parent = realpathSync(mkdtempSync(join(tmpdir(), `bs-${name}-`)));
  const started = new Started();
  try {
    const fixture = writeFixture(parent, name, flags, files);
    const hostUrl = await startDev(started, fixture, devFlags);
    if (typeof hostUrl !== 'string') throw new Error(`${hostUrl.summary}\n${hostUrl.next}`);
    const interrupted = started.interrupted.then((signal) => {
      throw new Error(`The ${name} was interrupted (${signal}).`);
    });
    // A signal after the body has settled must not crash the cleanup as an unhandled rejection.
    interrupted.catch(() => {});
    return await Promise.race([body({ hostUrl: `${hostUrl}/`, fixture }), interrupted]);
  } finally {
    await started.finish(async () => rmSync(parent, { recursive: true, force: true }));
  }
}
