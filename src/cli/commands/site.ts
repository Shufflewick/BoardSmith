import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { buildSite, SITE } from '../../site/pages.js';
import { siteServer } from '../../site/serve.js';
import { askOwner, requireOwner, type Ask } from '../lib/ask-owner.js';
import { resolveUserPath } from '../lib/user-path.js';
import { validateRepoRoot } from './pack.js';
import { requireMerged } from './release.js';

const HOST = new URL(SITE).host;

// wrangler.jsonc names the same folder.
const builtSite = (root: string): string => join(root, '.boardsmith', 'site');

export async function serveSiteCommand(options: { port: string; releases: string }): Promise<void> {
  const root = process.cwd();
  validateRepoRoot(root);
  buildSite(root, builtSite(root));
  const server = siteServer(builtSite(root), resolveUserPath(root, options.releases));
  server.listen(Number(options.port), '127.0.0.1');
  await once(server, 'listening');
  console.log(`A private copy of ${HOST} is at http://localhost:${options.port}, with the releases in ${options.releases}. Press Ctrl+C to stop it.`);
}

export interface DeployRun {
  readonly ask: Ask;
  readonly say: (line: string) => void;
  readonly build: () => void;
  readonly upload: () => Promise<void>;
}

export async function deploySite({ ask, say, build, upload }: DeployRun): Promise<void> {
  say(`This makes ${HOST} public: the home page, the docs, and every version of BoardSmith that has been released.`);
  if ((await ask(`Type ${HOST} to go ahead: `)) !== HOST) throw new Error('Nothing was deployed.');
  build();
  await upload();
}

// The wrangler on this machine, since the site needs it only here and BoardSmith does not depend on it.
async function wranglerDeploy(root: string): Promise<void> {
  const wrangler = spawn('wrangler', ['deploy', '--config', join('src', 'site', 'wrangler.jsonc')], { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });
  const [code] = await once(wrangler, 'close').catch((error: NodeJS.ErrnoException) => {
    throw new Error(error.code === 'ENOENT' ? 'Cloudflare\'s command, wrangler, is not installed on this machine. Install it, sign in with `wrangler login`, and run this again.' : `wrangler could not start: ${error.message}`);
  });
  if (code !== 0) throw new Error(`wrangler stopped with code ${code}. What it said is above. Fix that and run this again.`);
}

export async function deploySiteCommand(): Promise<void> {
  const root = process.cwd();
  validateRepoRoot(root);
  requireOwner('boardsmith site deploy');
  await requireMerged(root);
  await deploySite({ ask: askOwner, say: console.log, build: () => buildSite(root, builtSite(root)), upload: () => wranglerDeploy(root) });
}
