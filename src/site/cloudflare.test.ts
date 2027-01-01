import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { delimiter, join } from 'node:path';
import { build } from 'esbuild';
import { deployWorker, HOST, requireFree, signIn, siteSettings } from './cloudflare.js';
import wrangler from './wrangler.json';
import { endedBy } from '../testing/processes.test-helper.js';
import { rejectionMessage } from '../testing/rejection.test-helper.js';
import { tempTree } from '../testing/temp-tree.test-helper.js';

// Only BoardSmith's owner releases, from a Mac.
const WINDOWS = process.platform === 'win32';

const account = '0123456789abcdef0123456789abcdef';
const root = tempTree('bs-cloudflare-');

// The checkout being deployed, whose settings differ from those of the one these commands run from.
const checkout = tempTree('bs-cloudflare-checkout-');
const merged = { ...wrangler, name: 'merged-worker', compatibility_date: '2026-12-31' };
mkdirSync(join(checkout, 'src', 'site'), { recursive: true });
writeFileSync(join(checkout, 'src', 'site', 'wrangler.json'), JSON.stringify(merged));
const settings = siteSettings(checkout);

// A stand-in for wrangler, which fails, saying what differed, unless it is run as it should be.
function wranglerIs(name: string, settings: Record<string, string>, args: string[], then: string): void {
  const bin = join(root, name);
  mkdirSync(bin);
  writeFileSync(join(bin, 'wrangler'), `#!/usr/bin/env node
const { deepStrictEqual } = require('node:assert');
const { realpathSync } = require('node:fs');
const { dirname } = require('node:path');
const { WRANGLER_LOG_PATH, ...settings } = Object.fromEntries(Object.entries(process.env).filter(([name]) => /^(CLOUDFLARE|CF|WRANGLER)_/.test(name)));
deepStrictEqual(settings, ${JSON.stringify(settings)});
deepStrictEqual(realpathSync(WRANGLER_LOG_PATH), '/dev/null');
deepStrictEqual(process.cwd(), realpathSync(dirname(WRANGLER_LOG_PATH)));
deepStrictEqual(process.argv.slice(2), ${JSON.stringify([...args, '--env-file=/dev/null'])});
${then}
`, { mode: 0o755 });
  vi.stubEnv('PATH', `${bin}${delimiter}${process.env.PATH}`);
}

const servers: Server[] = [];
afterAll(() => servers.forEach((server) => server.close()));

async function cloudflare(zones: { name: string; account: { id: string } }[]): Promise<{ api: string; asked: string[] }> {
  const asked: string[] = [];
  const server = createServer((request, response) => {
    asked.push(request.url!);
    if (request.headers.authorization !== 'Bearer wranglers-token') return response.writeHead(403).end();
    const url = new URL(request.url!, 'http://localhost');
    return response.end(JSON.stringify({ success: true, result: zones.filter(({ name }) => name === url.searchParams.get('name')) }));
  });
  servers.push(server);
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  return { api: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, asked };
}

const TOKEN = ['auth', 'token', '--json'];
const PRINTS_TOKEN = `console.log(JSON.stringify({ type: 'oauth', token: 'wranglers-token' }));`;

describe.skipIf(WINDOWS)("wrangler's login", () => {
  beforeEach(() => {
    for (const name of ['CLOUDFLARE_API_KEY', 'CLOUDFLARE_EMAIL', 'CLOUDFLARE_API_BASE_URL', 'CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID', 'WRANGLER_LOG']) vi.stubEnv(name, 'inherited');
  });
  afterEach(() => vi.unstubAllEnvs());

  it('is the one used, whatever else this machine has set or keeps in .env, on the account that holds the site', async () => {
    vi.stubEnv('XDG_CONFIG_HOME', '/where/wrangler/keeps/it');
    wranglerIs('signed-in', {}, TOKEN, `deepStrictEqual(process.env.XDG_CONFIG_HOME, '/where/wrangler/keeps/it');\n${PRINTS_TOKEN}`);
    const { api, asked } = await cloudflare([{ name: 'example.com', account: { id: 'another' } }, { name: HOST, account: { id: account } }]);
    const signedIn = await signIn(api);
    expect(signedIn.account).toBe(account);
    await signedIn.send('/r2/buckets');
    expect(asked.at(-1)).toBe(`/accounts/${account}/r2/buckets`);
  });

  it('that is missing, or cannot see the site, is refused with what to do, and never repeated', async () => {
    const { api } = await cloudflare([]);
    wranglerIs('cannot-see', {}, TOKEN, PRINTS_TOKEN);
    const cannotSee = await rejectionMessage(signIn(api));
    expect(cannotSee).toMatch(/cannot see boardsmith\.dev.*wrangler login/);
    expect(cannotSee).not.toContain('wranglers-token');

    wranglerIs('signed-out', {}, TOKEN, `${PRINTS_TOKEN} console.error('Not logged in.'); process.exit(1);`);
    const signedOut = await rejectionMessage(signIn(api));
    expect(signedOut).toMatch(/Nothing was made public.*Not logged in\./s);
    expect(signedOut).not.toContain('wranglers-token');
  });

  it('deploys the site to that account, and leaves every account ID out of what wrangler says', async () => {
    const deploy = ['deploy', '--strict', '--config', 'wrangler.json'];
    const said: string[] = [];
    wranglerIs('deploys', { CLOUDFLARE_ACCOUNT_ID: account }, deploy, `console.log('Uploaded'); console.error('/accounts/${account}/workers', 'fedcba9876543210fedcba9876543210');`);
    await deployWorker(settings, { account }, (line) => said.push(line));
    expect(said.sort()).toEqual(['/accounts/<account>/workers <account>', 'Uploaded']);

    wranglerIs('fails', { CLOUDFLARE_ACCOUNT_ID: account }, deploy, `console.error('/accounts/${account} failed'); process.exit(1);`);
    expect(await rejectionMessage(deployWorker(settings, { account }, (line) => said.push(line)))).toMatch(/stopped with code 1/);
    expect(said.at(-1)).toBe('/accounts/<account> failed');
  });

  it("gives wrangler a copy of the settings in the checkout being deployed, since it writes the dashboard's into the file when they differ", async () => {
    const expected = { ...merged, main: join(checkout, 'src', 'site', 'worker.ts'), assets: { ...merged.assets, directory: join(checkout, '.boardsmith', 'site') } };
    wranglerIs('reads-settings', { CLOUDFLARE_ACCOUNT_ID: account }, ['deploy', '--strict', '--config', 'wrangler.json'], `
const { lstatSync, readFileSync } = require('node:fs');
deepStrictEqual(lstatSync('wrangler.json').isFile(), true);
deepStrictEqual(JSON.parse(readFileSync('wrangler.json', 'utf8')), ${JSON.stringify(expected)});`);
    const said: string[] = [];
    await expect(deployWorker(settings, { account }, (line) => said.push(line)), said.join('\n')).resolves.toBeUndefined();
  });
});

const driver = await build({
  stdin: { contents: "import { signIn } from './cloudflare.ts'; await signIn('http://127.0.0.1:1');", resolveDir: import.meta.dirname },
  bundle: true, platform: 'node', format: 'esm', packages: 'external', write: false,
});

describe.skipIf(WINDOWS)('a command that is stopped while wrangler runs', () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each(['SIGTERM', 'SIGINT'] as const)('on %s, stops wrangler and waits for it, so it can never write its log after all', async (signal) => {
    // wrangler says where it runs, and that it was told to stop, by asking this server, and ends once it is answered.
    const asked = new Map<string, (request: { folder: string; answer: ServerResponse }) => void>();
    const hears = (path: string) => new Promise<{ folder: string; answer: ServerResponse }>((heard) => asked.set(path, heard));
    const server = createServer((request, answer) => {
      const url = new URL(request.url!, 'http://localhost');
      asked.get(url.pathname)!({ folder: url.searchParams.get('folder')!, answer });
    });
    servers.push(server);
    await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
    wranglerIs(`held-${signal}`, {}, TOKEN, `
const ask = (path) => require('node:http').get('http://127.0.0.1:${(server.address() as AddressInfo).port}' + path + '?folder=' + encodeURIComponent(process.cwd()), () => process.exit(0)).on('error', () => process.exit(1));
process.on('SIGTERM', () => ask('/stopping'));
ask('/started');`);
    writeFileSync(join(root, `${signal}.mjs`), driver.outputFiles[0]!.text);

    const started = hears('/started');
    const stopping = hears('/stopping');
    const command = spawn(process.execPath, [join(root, `${signal}.mjs`)], { stdio: 'ignore' });
    const ended = once(command, 'exit').then(([code, by]) => ({ code, signal: by }));
    const { folder, answer } = await started;
    command.kill(signal);
    const first = await Promise.race([stopping, ended]);
    try {
      expect(first, 'the command ended before wrangler did').toHaveProperty('answer');
      expect(command.exitCode ?? command.signalCode).toBeNull();
      expect(existsSync(join(folder, 'wrangler.log'))).toBe(true);
    } finally {
      answer.end();
    }
    expect(await ended).toEqual(endedBy(signal));
    expect(existsSync(folder)).toBe(false);
  });
});

describe('the domain a deploy takes', () => {
  const serving = (service: string | undefined, { status = 200, success = true } = {}) => ({ send: async () => Response.json({ success, result: service === undefined ? [] : [{ hostname: HOST, service }] }, { status }) });
  const nowhere = async () => { throw Object.assign(new Error('not found'), { code: 'ENOTFOUND' }); };
  const somewhere = async () => ({ address: '192.0.2.1' });

  it('is free when nothing answers there, or when the site already does', async () => {
    await expect(requireFree(settings, serving(undefined), nowhere)).resolves.toBeUndefined();
    await expect(requireFree(settings, serving(merged.name), somewhere)).resolves.toBeUndefined();
  });

  it('is never taken from something else, such as the Worker another checkout names, since wrangler takes it without asking', async () => {
    expect(await rejectionMessage(requireFree(settings, serving(wrangler.name), somewhere))).toMatch(new RegExp(`Nothing was deployed.*${wrangler.name}`));
    expect(await rejectionMessage(requireFree(settings, serving(undefined), somewhere))).toMatch(/Nothing was deployed.*DNS/);
  });

  it('is not guessed at when Cloudflare or DNS cannot say', async () => {
    expect(await rejectionMessage(requireFree(settings, serving(undefined, { success: false }), nowhere))).toMatch(/Nothing was deployed/);
    expect(await rejectionMessage(requireFree(settings, serving(undefined, { status: 403, success: false }), nowhere))).toMatch(/Nothing was deployed.*403/);
    expect(await rejectionMessage(requireFree(settings, serving(undefined), async () => { throw Object.assign(new Error('offline'), { code: 'EAI_AGAIN' }); }))).toMatch(/offline/);
  });
});
