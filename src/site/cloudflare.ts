import { spawn, type ChildProcess } from 'node:child_process';
import { lookup } from 'node:dns/promises';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { logLines } from '../cli/lib/child-output.js';
import { withDirRemovedAfter } from '../cli/lib/command-build-dir.js';
import { REGISTRY } from '../cli/lib/project-paths.js';
import type wranglerJson from './wrangler.json';

export const HOST = new URL(REGISTRY).host;

// The account that holds boardsmith.dev, reached with the login wrangler keeps on this machine.
export interface Cloudflare {
  readonly account: string;
  send(path: string, init?: Pick<RequestInit, 'method' | 'body'>): Promise<Response>;
}

interface Reply<T> {
  readonly success: boolean;
  readonly result: T;
  readonly result_info?: { readonly cursor?: string; readonly is_truncated?: boolean };
}

// Undefined unless Cloudflare's reply itself says it did what was asked, which its status alone does not.
export async function replyOf<T>(response: Response): Promise<Reply<T> | undefined> {
  const reply = response.ok ? ((await response.json().catch(() => undefined)) as Reply<T> | undefined) : undefined;
  return reply?.success === true ? reply : undefined;
}

interface WranglerRun {
  readonly args: readonly string[];
  readonly listen: (wrangler: ChildProcess) => void;
  readonly account?: string;
  readonly files?: Readonly<Record<string, string>>;
}

// The wrangler on this machine, since only these commands need it and BoardSmith does not depend on it.
async function runWrangler({ args, listen, account, files = {} }: WranglerRun): Promise<number | null> {
  let stop = async (): Promise<void> => {};
  // It runs in a folder of its own, since it keeps the account's ID in the nearest node_modules.
  return withDirRemovedAfter(mkdtempSync(join(tmpdir(), 'boardsmith-wrangler-')), async (folder) => {
    // It logs what it prints, so for these runs its log goes nowhere.
    const log = join(folder, 'wrangler.log');
    symlinkSync('/dev/null', log);
    for (const [name, text] of Object.entries(files)) writeFileSync(join(folder, name), text);
    // Not this machine's whole environment, nor .env: a key there beats the login, and an API address could receive it.
    const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME, WRANGLER_LOG_PATH: log, CLOUDFLARE_ACCOUNT_ID: account };
    const wrangler = spawn('wrangler', [...args, '--env-file=/dev/null'], { cwd: folder, env, stdio: ['ignore', 'pipe', 'pipe'] });
    const closed = once(wrangler, 'close');
    // Waited for, since a wrangler that outlives the folder makes it again and writes a real log there.
    stop = async () => {
      wrangler.kill();
      await closed.catch(() => {});
    };
    listen(wrangler);
    const [code] = await closed.catch((error: NodeJS.ErrnoException) => {
      throw new Error(error.code === 'ENOENT' ? "Cloudflare's command, wrangler, is not installed on this machine. Install it and run this again." : `wrangler could not start: ${error.message}`);
    });
    return code;
  }, () => stop());
}

export async function signIn(api = 'https://api.cloudflare.com/client/v4'): Promise<Cloudflare> {
  let printed = '';
  let said = '';
  const code = await runWrangler({
    args: ['auth', 'token', '--json'],
    listen: ({ stdout, stderr }) => {
      stdout!.setEncoding('utf8').on('data', (text: string) => (printed += text));
      stderr!.setEncoding('utf8').on('data', (text: string) => (said += text));
    },
  });
  // Never what it printed, which can hold the token.
  if (code !== 0) throw new Error(`Nothing was made public. wrangler could not give its Cloudflare login, and said:\n${said.trim()}\nFix that, with \`wrangler login\` if it is signed out, then run this again.`);
  const { token } = JSON.parse(printed) as { token: string };
  const send = (path: string, init: RequestInit = {}) => fetch(api + path, { ...init, headers: { authorization: `Bearer ${token}` } });
  const zones = await send(`/zones?${new URLSearchParams({ name: HOST, status: 'active' })}`);
  const account = (await replyOf<{ account: { id: string } }[]>(zones))?.result[0]?.account.id;
  if (account === undefined) throw new Error(`Nothing was made public. wrangler's Cloudflare login cannot see ${HOST} (${zones.status}). Run \`wrangler login\` with the account that holds it, then run this again.`);
  return { account, send: (path, init) => send(`/accounts/${account}${path}`, init) };
}

type Settings = typeof wranglerJson;

// Read from the checkout that is deployed, since the running CLI can be installed from another.
export function siteSettings(root: string): Settings {
  const site = join(root, 'src', 'site');
  const settings = JSON.parse(readFileSync(join(site, 'wrangler.json'), 'utf8')) as Settings;
  return { ...settings, main: join(site, settings.main), assets: { ...settings.assets, directory: join(site, settings.assets.directory) } };
}

// Run where it has no terminal, wrangler takes the domain from whatever has it without asking.
export async function requireFree({ name }: Pick<Settings, 'name'>, { send }: Pick<Cloudflare, 'send'>, find: (host: string) => Promise<unknown> = lookup): Promise<void> {
  const answer = await send(`/workers/domains?${new URLSearchParams({ hostname: HOST })}`);
  const domains = await replyOf<{ service: string }[]>(answer);
  if (domains === undefined) throw new Error(`Nothing was deployed. Cloudflare would not say what ${HOST} shows now (${answer.status}). Check that wrangler's login may read Workers, then run this again.`);
  const service = domains.result[0]?.service;
  if (service === name) return;
  if (service !== undefined) throw new Error(`Nothing was deployed. ${HOST} belongs to another Worker, ${service}. Remove it from that Worker in the Cloudflare dashboard, then run this again.`);
  // Cloudflare tells this login nothing of DNS records. One that leads nowhere is not seen, and loses nothing.
  const found = await find(HOST).then(() => true, (error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOTFOUND') return false;
    throw error;
  });
  if (found) throw new Error(`Nothing was deployed. ${HOST} already has a DNS record that leads somewhere else. Remove it in the Cloudflare dashboard, then run this again.`);
}

export async function deployWorker(settings: Settings, { account }: Pick<Cloudflare, 'account'>, say: (line: string) => void): Promise<void> {
  const show = (line: string): void => say(line.replace(/\b[0-9a-f]{32}\b/g, '<account>'));
  const code = await runWrangler({
    // Strict, so it stops rather than replace what someone changed in the dashboard.
    args: ['deploy', '--strict', '--config', 'wrangler.json'],
    listen: ({ stdout, stderr }) => [stdout!, stderr!].forEach((stream) => logLines(stream, show)),
    account,
    // A copy, since it then writes what the dashboard says into the settings it was given.
    files: { 'wrangler.json': JSON.stringify(settings) },
  });
  if (code !== 0) throw new Error(`wrangler stopped with code ${code}. What it said is above. Fix that and run this again.`);
}
