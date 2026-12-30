import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { buildSite, SITE, START_COMMANDS } from '../../site/pages.js';
import { BUCKET } from '../../site/r2.js';
import { manifestKey, tarballKey } from '../../site/registry.js';
import { siteServer } from '../../site/serve.js';
import { askOwner, requireOwner, type Ask } from '../lib/ask-owner.js';
import { withCleanupAfter } from '../lib/command-build-dir.js';
import { resolveUserPath } from '../lib/user-path.js';
import { validateRepoRoot } from './pack.js';
import { requireMerged } from './release.js';

const HOST = new URL(SITE).host;

export const builtSite = (root: string): string => join(root, '.boardsmith', 'site');

export async function serveSiteCommand(options: { port: string; releases: string }): Promise<void> {
  const root = process.cwd();
  validateRepoRoot(root);
  await buildSite(root, builtSite(root));
  const server = siteServer(builtSite(root), resolveUserPath(root, options.releases));
  server.listen(Number(options.port), '127.0.0.1');
  await once(server, 'listening');
  console.log(`A private copy of ${HOST} is at http://localhost:${options.port}, with the releases in ${options.releases}. Press Ctrl+C to stop it.`);
}

// Runs each command as a visitor would, in an empty folder with an empty npm cache, but against a private copy whose releases `offer` puts in the folder it is given.
export async function requireStartCommands(site: string, offer: (releases: string) => Promise<void>): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), 'boardsmith-start-'));
  const releases = join(folder, 'releases');
  const server = siteServer(site, releases);
  await withCleanupAfter(() => {
    server.close();
    rmSync(folder, { recursive: true, force: true });
  }, async () => {
    await offer(releases);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const copy = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    for (const [index, command] of START_COMMANDS.entries()) {
      const cwd = join(folder, `start-${index}`);
      mkdirSync(cwd);
      const [program, ...args] = command.replace(SITE, copy).split(' ');
      const run = spawn(program!, ['--yes', `--cache=${join(folder, 'cache')}`, ...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
      let output = '';
      for (const stream of [run.stdout, run.stderr]) stream.on('data', (chunk: Buffer) => (output += chunk.toString()));
      const [code] = await once(run, 'close');
      if (code !== 0) throw new Error(`Nothing was deployed. The home page says to run this, and it fails:\n  ${command}\n${output.trim()}\nFix that, merge it, and run this again.`);
    }
  });
}

export interface DeployRun {
  readonly ask: Ask;
  readonly say: (line: string) => void;
  readonly check: () => Promise<void>;
  readonly upload: () => Promise<void>;
}

export async function deploySite({ ask, say, check, upload }: DeployRun): Promise<void> {
  say('Building the site and running the home page\'s commands against a private copy of it...');
  await check();
  say(`This makes ${HOST} public: the home page, the docs, and every version of BoardSmith that has been released.`);
  if ((await ask(`Type ${HOST} to go ahead: `)) !== HOST) throw new Error('Nothing was deployed.');
  await upload();
}

// The wrangler on this machine, since the site needs it only here and BoardSmith does not depend on it.
async function runWrangler(root: string, args: string[], next: string): Promise<void> {
  const wrangler = spawn('wrangler', [...args, '--config', join('src', 'site', 'wrangler.json')], { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });
  const [code] = await once(wrangler, 'close').catch((error: NodeJS.ErrnoException) => {
    throw new Error(error.code === 'ENOENT' ? 'Cloudflare\'s command, wrangler, is not installed on this machine. Install it, sign in with `wrangler login`, and run this again.' : `wrangler could not start: ${error.message}`);
  });
  if (code !== 0) throw new Error(`wrangler stopped with code ${code}. What it said is above. ${next}`);
}

// What a visitor would get, since main can be ahead of the last release.
async function downloadRelease(root: string, releases: string): Promise<void> {
  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string };
  for (const key of [tarballKey(version), manifestKey(version)]) {
    const file = join(releases, key);
    mkdirSync(dirname(file), { recursive: true });
    await runWrangler(root, ['r2', 'object', 'get', `${BUCKET}/${key}`, '--remote', '--file', file], `Nothing was deployed. If version ${version} is not released yet, run \`boardsmith release\` first.`);
  }
}

export async function deploySiteCommand(): Promise<void> {
  const root = process.cwd();
  validateRepoRoot(root);
  requireOwner('boardsmith site deploy');
  await requireMerged(root);
  await deploySite({
    ask: askOwner,
    say: console.log,
    check: async () => {
      await buildSite(root, builtSite(root));
      await requireStartCommands(builtSite(root), (releases) => downloadRelease(root, releases));
    },
    upload: () => runWrangler(root, ['deploy'], 'Fix that and run this again.'),
  });
}
