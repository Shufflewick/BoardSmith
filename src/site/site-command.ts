import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateRepoRoot } from '../cli/commands/pack.js';
import { withCleanupAfter } from '../cli/lib/command-build-dir.js';
import { PACKAGE_NAME } from '../cli/lib/project-paths.js';
import { resolveUserPath } from '../cli/lib/user-path.js';
import { askForKeyPart, askOwner, requireOwner, type Ask } from './ask-owner.js';
import { bucketReleases, type DeployKey } from './bucket-releases.js';
import { folderReleases } from './folder-releases.js';
import { buildSite, SITE, START_COMMANDS } from './pages.js';
import { releasedVersions, type Releases } from './registry.js';
import { requireMerged } from './release-command.js';
import { siteServer } from './serve.js';

const HOST = new URL(SITE).host;

export const builtSite = (root: string): string => join(root, '.boardsmith', 'site');

export async function serveSiteCommand(options: { port: string; releases: string }): Promise<void> {
  const root = process.cwd();
  validateRepoRoot(root);
  await buildSite(root, builtSite(root));
  const server = siteServer(builtSite(root), folderReleases(resolveUserPath(root, options.releases)));
  server.listen(Number(options.port), '127.0.0.1');
  await once(server, 'listening');
  console.log(`A private copy of ${HOST} is at http://localhost:${options.port}, with the releases in ${options.releases}. Press Ctrl+C to stop it.`);
}

const MEND = 'Fix that, merge it, release it, and run this again.';

const [SCOPE] = PACKAGE_NAME.split('/');

// What a visitor does with a new game before changing it.
const NEXT_COMMANDS: readonly string[] = ['npm install', ...['test', 'typecheck', 'build', 'validate'].map((check) => `npx boardsmith ${check}`)];

// Runs each command as a visitor would, in an empty folder with an empty npm cache, then checks the game it makes, but against a private copy of the site.
export async function requireStartCommands(site: string, releases: Releases): Promise<void> {
  if ((await releasedVersions(releases)).size === 0) throw new Error('Nothing was deployed. No version is released yet, so the home page\'s command would fail. Run `boardsmith release` first.');
  const folder = mkdtempSync(join(tmpdir(), 'boardsmith-start-'));
  const server = siteServer(site, releases);
  // Not this machine's environment or home, whose npm settings could pick an older release than a visitor gets.
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: folder, NPM_CONFIG_GLOBALCONFIG: join(folder, 'npmrc') };
  await withCleanupAfter(() => {
    server.close();
    rmSync(folder, { recursive: true, force: true });
  }, async () => {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const copy = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    // The game's .npmrc names the public site, and this takes its place.
    env[`npm_config_${SCOPE}:registry`] = copy;
    const run = async (command: string, cwd: string): Promise<{ code: unknown; output: string }> => {
      const [program, ...args] = command.split(' ');
      const child = spawn(program!, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
      let output = '';
      for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk: Buffer) => (output += chunk.toString()));
      const [code] = await once(child, 'close');
      return { code, output };
    };
    const games: { start: string; game: string }[] = [];
    // One at a time, since npx installs all three into one folder.
    for (const [index, start] of START_COMMANDS.entries()) {
      const cwd = join(folder, `start-${index}`);
      mkdirSync(cwd);
      const { code, output } = await run(start.replace(SITE, copy).replace('npx ', 'npx --yes '), cwd);
      if (code !== 0) throw new Error(`Nothing was deployed. The home page says to run this, and it fails in the newest release:\n  ${start}\n${output.trim()}\n${MEND}`);
      games.push({ start, game: join(cwd, 'my-game') });
    }
    const checked = await Promise.allSettled(games.map(async ({ start, game }) => {
      for (const next of NEXT_COMMANDS) {
        const { code, output } = await run(next, game);
        if (code !== 0) throw new Error(`Nothing was deployed. The game this makes in the newest release fails \`${next}\` before anyone has changed it:\n  ${start}\n${output.trim()}\n${MEND}`);
      }
    }));
    for (const check of checked) if (check.status === 'rejected') throw check.reason;
  });
}

export interface DeployRun {
  readonly ask: Ask;
  readonly say: (line: string) => void;
  readonly check: (key: DeployKey) => Promise<void>;
  readonly upload: (key: DeployKey) => Promise<void>;
}

export async function deploySite({ ask, say, check, upload }: DeployRun): Promise<void> {
  say(`This makes ${HOST} public: the home page, the docs, and every version of BoardSmith that has been released.\nTo deploy it, paste your Cloudflare account ID and deploy token. To stop, press Ctrl+C.\n`);
  const account = await askForKeyPart(ask, 'Account ID: ');
  if (!/^[0-9a-f]{32}$/.test(account)) throw new Error('That is not a Cloudflare account ID, which is 32 digits and letters from a to f. Nothing was deployed.');
  const key = { account, token: await askForKeyPart(ask, 'Deploy token (not shown): ', { hidden: true }) };
  say('Building the site and running the home page\'s commands against a private copy of it...');
  await check(key);
  await upload(key);
}

// The wrangler on this machine, since the site needs it only here and BoardSmith does not depend on it. The pasted token takes the place of any login it has stored.
export async function wranglerDeploy(root: string, { account, token }: DeployKey): Promise<void> {
  // Not this machine's whole environment, nor .env: a global key there beats the token, and an API address could receive it.
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: process.env.HOME, CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token };
  const wrangler = spawn('wrangler', ['deploy', '--env-file=/dev/null', '--config', join('src', 'site', 'wrangler.json')], { cwd: root, env, stdio: 'inherit' });
  const [code] = await once(wrangler, 'close').catch((error: NodeJS.ErrnoException) => {
    throw new Error(error.code === 'ENOENT' ? 'Cloudflare\'s command, wrangler, is not installed on this machine. Install it and run this again.' : `wrangler could not start: ${error.message}`);
  });
  if (code !== 0) throw new Error(`wrangler stopped with code ${code}. What it said is above. Fix that and run this again.`);
}

export async function deploySiteCommand(): Promise<void> {
  const root = process.cwd();
  validateRepoRoot(root);
  requireOwner('boardsmith site deploy');
  await requireMerged(root);
  await deploySite({
    ask: askOwner,
    say: console.log,
    check: async (key) => {
      await buildSite(root, builtSite(root));
      await requireStartCommands(builtSite(root), bucketReleases(key));
    },
    upload: (key) => wranglerDeploy(root, key),
  });
}
