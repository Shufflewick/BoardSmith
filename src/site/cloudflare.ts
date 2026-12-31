import { spawn, type ChildProcess } from 'node:child_process';
import { lookup } from 'node:dns/promises';
import { once } from 'node:events';
import { mkdtempSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { logLines } from '../cli/lib/child-output.js';
import { withDirRemovedAfter } from '../cli/lib/command-build-dir.js';
import { REGISTRY } from '../cli/lib/project-paths.js';
import { name as WORKER } from './wrangler.json';

export const HOST = new URL(REGISTRY).host;

// The account that holds boardsmith.dev, reached with the login wrangler keeps on this machine.
export interface Cloudflare {
  readonly account: string;
  send(path: string, init?: Pick<RequestInit, 'method' | 'body'>): Promise<Response>;
}

// The wrangler on this machine, since only these commands need it and BoardSmith does not depend on it.
async function runWrangler(args: readonly string[], listen: (wrangler: ChildProcess) => void, more: NodeJS.ProcessEnv = {}): Promise<number | null> {
  return withDirRemovedAfter(mkdtempSync(join(tmpdir(), 'boardsmith-wrangler-')), async (folder) => {
    // wrangler keeps a log of what it prints, so for these runs it goes nowhere. It keeps the account's ID in the nearest node_modules, so it runs where there is none.
    const log = join(folder, 'wrangler.log');
    symlinkSync('/dev/null', log);
    // Not this machine's whole environment, nor .env: a key there beats the login, and an API address could receive it.
    const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME, WRANGLER_LOG_PATH: log, ...more };
    const wrangler = spawn('wrangler', [...args, '--env-file=/dev/null'], { cwd: folder, env, stdio: ['ignore', 'pipe', 'pipe'] });
    listen(wrangler);
    const [code] = await once(wrangler, 'close').catch((error: NodeJS.ErrnoException) => {
      throw new Error(error.code === 'ENOENT' ? "Cloudflare's command, wrangler, is not installed on this machine. Install it and run this again." : `wrangler could not start: ${error.message}`);
    });
    return code;
  });
}

export async function signIn(api = 'https://api.cloudflare.com/client/v4'): Promise<Cloudflare> {
  let printed = '';
  let said = '';
  const code = await runWrangler(['auth', 'token', '--json'], ({ stdout, stderr }) => {
    stdout!.setEncoding('utf8').on('data', (text: string) => (printed += text));
    stderr!.setEncoding('utf8').on('data', (text: string) => (said += text));
  });
  // Never what it printed, which can hold the token.
  if (code !== 0) throw new Error(`Nothing was made public. wrangler could not give its Cloudflare login, and said:\n${said.trim()}\nFix that, with \`wrangler login\` if it is signed out, then run this again.`);
  const { token } = JSON.parse(printed) as { token: string };
  const send = (path: string, init: RequestInit = {}) => fetch(api + path, { ...init, headers: { authorization: `Bearer ${token}` } });
  const zones = await send(`/zones?${new URLSearchParams({ name: HOST, status: 'active' })}`);
  const account = zones.ok ? ((await zones.json()) as { result: { account: { id: string } }[] }).result[0]?.account.id : undefined;
  if (account === undefined) throw new Error(`Nothing was made public. wrangler's Cloudflare login cannot see ${HOST} (${zones.status}). Run \`wrangler login\` with the account that holds it, then run this again.`);
  return { account, send: (path, init) => send(`/accounts/${account}${path}`, init) };
}

// Run where it has no terminal, wrangler takes the domain from whatever has it without asking.
export async function requireFree({ send }: Pick<Cloudflare, 'send'>, find: (host: string) => Promise<unknown> = lookup): Promise<void> {
  const answer = await send(`/workers/domains?${new URLSearchParams({ hostname: HOST })}`);
  if (!answer.ok) throw new Error(`Nothing was deployed. Cloudflare would not say what ${HOST} shows now (${answer.status}). Check that wrangler's login may read Workers, then run this again.`);
  const service = ((await answer.json()) as { result: { service: string }[] }).result[0]?.service;
  if (service === WORKER) return;
  if (service !== undefined) throw new Error(`Nothing was deployed. ${HOST} belongs to another Worker, ${service}. Remove it from that Worker in the Cloudflare dashboard, then run this again.`);
  // Cloudflare tells this login nothing of DNS records. One that leads nowhere is not seen, and loses nothing.
  const found = await find(HOST).then(() => true, (error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOTFOUND') return false;
    throw error;
  });
  if (found) throw new Error(`Nothing was deployed. ${HOST} already has a DNS record that leads somewhere else. Remove it in the Cloudflare dashboard, then run this again.`);
}

export async function deployWorker(root: string, { account }: Pick<Cloudflare, 'account'>, say: (line: string) => void): Promise<void> {
  const show = (line: string): void => say(line.replace(/\b[0-9a-f]{32}\b/g, '<account>'));
  const code = await runWrangler(
    // Strict, so it stops rather than replace what someone changed in the dashboard.
    ['deploy', '--strict', '--config', join(root, 'src', 'site', 'wrangler.json')],
    ({ stdout, stderr }) => [stdout!, stderr!].forEach((stream) => logLines(stream, show)),
    { CLOUDFLARE_ACCOUNT_ID: account },
  );
  if (code !== 0) throw new Error(`wrangler stopped with code ${code}. What it said is above. Fix that and run this again.`);
}
