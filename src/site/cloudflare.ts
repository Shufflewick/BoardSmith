import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { logLines } from '../cli/lib/child-output.js';
import { withDirRemovedAfter } from '../cli/lib/command-build-dir.js';
import { REGISTRY } from '../cli/lib/project-paths.js';

export const HOST = new URL(REGISTRY).host;

// The account that holds boardsmith.dev, reached with the login wrangler keeps on this machine.
export interface Cloudflare {
  readonly account: string;
  send(path: string, init?: Pick<RequestInit, 'method' | 'body'>): Promise<Response>;
}

// The wrangler on this machine, since only these commands need it and BoardSmith does not depend on it.
async function runWrangler(root: string, args: readonly string[], listen: (wrangler: ChildProcess) => void, more: NodeJS.ProcessEnv = {}): Promise<number | null> {
  return withDirRemovedAfter(mkdtempSync(join(tmpdir(), 'boardsmith-wrangler-')), async (folder) => {
    // wrangler keeps a log of what it prints, so for these runs it goes nowhere.
    const log = join(folder, 'wrangler.log');
    symlinkSync('/dev/null', log);
    // Not this machine's whole environment, nor .env: a key there beats the login, and an API address could receive it.
    const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: process.env.HOME, WRANGLER_LOG_PATH: log, ...more };
    const wrangler = spawn('wrangler', [...args, '--env-file=/dev/null'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
    listen(wrangler);
    const [code] = await once(wrangler, 'close').catch((error: NodeJS.ErrnoException) => {
      throw new Error(error.code === 'ENOENT' ? "Cloudflare's command, wrangler, is not installed on this machine. Install it and run this again." : `wrangler could not start: ${error.message}`);
    });
    return code;
  });
}

export async function signIn(root: string, api = 'https://api.cloudflare.com/client/v4'): Promise<Cloudflare> {
  let printed = '';
  const code = await runWrangler(root, ['auth', 'token', '--json'], ({ stdout }) => stdout!.setEncoding('utf8').on('data', (text: string) => (printed += text)));
  if (code !== 0) throw new Error('Nothing was made public. wrangler has no Cloudflare login that works on this machine. Run `wrangler login`, then run this again.');
  const { token } = JSON.parse(printed) as { token: string };
  const send = (path: string, init: RequestInit = {}) => fetch(api + path, { ...init, headers: { authorization: `Bearer ${token}` } });
  const zones = await send(`/zones?${new URLSearchParams({ name: HOST, status: 'active' })}`);
  const account = zones.ok ? ((await zones.json()) as { result: { account: { id: string } }[] }).result[0]?.account.id : undefined;
  if (account === undefined) throw new Error(`Nothing was made public. wrangler's Cloudflare login cannot see ${HOST} (${zones.status}). Run \`wrangler login\` with the account that holds it, then run this again.`);
  return { account, send: (path, init) => send(`/accounts/${account}${path}`, init) };
}

export async function deployWorker(root: string, { account }: Pick<Cloudflare, 'account'>, say: (line: string) => void): Promise<void> {
  const show = (line: string): void => say(line.replaceAll(account, '<account>'));
  const code = await runWrangler(
    root,
    ['deploy', '--config', join('src', 'site', 'wrangler.json')],
    ({ stdout, stderr }) => [stdout!, stderr!].forEach((stream) => logLines(stream, show)),
    { CLOUDFLARE_ACCOUNT_ID: account },
  );
  if (code !== 0) throw new Error(`wrangler stopped with code ${code}. What it said is above. Fix that and run this again.`);
}
