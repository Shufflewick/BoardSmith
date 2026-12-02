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

function writeTableFixture(parent: string, files: TableFiles): string {
  const init = spawnSync(process.execPath, [join(REPO_ROOT, 'bin', 'boardsmith.js'), 'init', 'table-fixture', '--without-rulebook'], {
    cwd: parent,
    encoding: 'utf8',
    timeout: INIT_WITHIN_MS,
  });
  if (init.status !== 0) {
    const why = init.error ? init.error.message : `it exited with code ${init.status}`;
    throw new Error(`boardsmith init could not scaffold the table fixture (${why}):\n${init.stdout}${init.stderr}`);
  }
  const dir = join(parent, 'table-fixture');
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  linkGameModules(dir);
  return dir;
}

export async function withFixtureTable<T>(body: (served: ServedTable) => Promise<T>, files: TableFiles = {}): Promise<T> {
  // On macOS the temp root is a symlink, and Vite resolves the project by its real path.
  const parent = realpathSync(mkdtempSync(join(tmpdir(), 'bs-table-fixture-')));
  const started = new Started();
  try {
    const fixture = writeTableFixture(parent, files);
    const hostUrl = await startDev(started, fixture);
    if (typeof hostUrl !== 'string') throw new Error(`${hostUrl.summary}\n${hostUrl.next}`);
    const interrupted = started.interrupted.then((signal) => {
      throw new Error(`The table fixture was interrupted (${signal}).`);
    });
    // A signal after the body has settled must not crash the cleanup as an unhandled rejection.
    interrupted.catch(() => {});
    return await Promise.race([body({ hostUrl: `${hostUrl}/`, fixture }), interrupted]);
  } finally {
    await started.finish(async () => rmSync(parent, { recursive: true, force: true }));
  }
}
