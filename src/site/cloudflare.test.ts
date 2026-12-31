import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { delimiter, join } from 'node:path';
import { deployWorker, HOST, signIn } from './cloudflare.js';
import { rejectionMessage } from '../testing/rejection.test-helper.js';
import { tempTree } from '../testing/temp-tree.test-helper.js';

// Only BoardSmith's owner releases, from a Mac.
const WINDOWS = process.platform === 'win32';

const account = '0123456789abcdef0123456789abcdef';
const root = tempTree('bs-cloudflare-');

// A stand-in for wrangler, which fails, saying what differed, unless it is run as it should be.
function wranglerIs(name: string, settings: Record<string, string>, args: string[], then: string): void {
  const bin = join(root, name);
  mkdirSync(bin);
  writeFileSync(join(bin, 'wrangler'), `#!/usr/bin/env node
const { deepStrictEqual } = require('node:assert');
const { realpathSync } = require('node:fs');
const { WRANGLER_LOG_PATH, ...settings } = Object.fromEntries(Object.entries(process.env).filter(([name]) => /^(CLOUDFLARE|CF|WRANGLER)_/.test(name)));
deepStrictEqual(settings, ${JSON.stringify(settings)});
deepStrictEqual(realpathSync(WRANGLER_LOG_PATH), '/dev/null');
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
    return response.end(JSON.stringify({ result: zones.filter(({ name }) => name === url.searchParams.get('name')) }));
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
    wranglerIs('signed-in', {}, TOKEN, PRINTS_TOKEN);
    const { api, asked } = await cloudflare([{ name: 'example.com', account: { id: 'another' } }, { name: HOST, account: { id: account } }]);
    const signedIn = await signIn(root, api);
    expect(signedIn.account).toBe(account);
    await signedIn.send('/r2/buckets');
    expect(asked.at(-1)).toBe(`/accounts/${account}/r2/buckets`);
  });

  it('that is missing, or cannot see the site, is refused with what to do, and never repeated', async () => {
    const { api } = await cloudflare([]);
    wranglerIs('cannot-see', {}, TOKEN, PRINTS_TOKEN);
    const cannotSee = await rejectionMessage(signIn(root, api));
    expect(cannotSee).toMatch(/cannot see boardsmith\.dev.*wrangler login/);
    expect(cannotSee).not.toContain('wranglers-token');

    wranglerIs('signed-out', {}, TOKEN, "console.error('Not logged in.'); process.exit(1);");
    expect(await rejectionMessage(signIn(root, api))).toMatch(/Nothing was made public.*wrangler login/);
  });

  it('deploys the site to that account, whose ID is left out of what wrangler says', async () => {
    const deploy = ['deploy', '--config', join('src', 'site', 'wrangler.json')];
    const said: string[] = [];
    wranglerIs('deploys', { CLOUDFLARE_ACCOUNT_ID: account }, deploy, `console.log('Uploaded'); console.error('/accounts/${account}/workers');`);
    await deployWorker(root, { account }, (line) => said.push(line));
    expect(said.sort()).toEqual(['/accounts/<account>/workers', 'Uploaded']);

    wranglerIs('fails', { CLOUDFLARE_ACCOUNT_ID: account }, deploy, `console.error('/accounts/${account} failed'); process.exit(1);`);
    expect(await rejectionMessage(deployWorker(root, { account }, (line) => said.push(line)))).toMatch(/stopped with code 1/);
    expect(said.at(-1)).toBe('/accounts/<account> failed');
  });
});
