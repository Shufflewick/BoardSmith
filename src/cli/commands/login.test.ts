import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type RequestListener } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import open from 'open';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as PublishApi from '../lib/publish-api.js';
import { getPlatformUrl } from '../lib/publish-api.js';
import { stubHome } from '../../testing/home.test-helper.js';
import { rejectionMessage } from '../../testing/rejection.test-helper.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { loginCommand } from './login.js';

vi.mock('open', () => ({ default: vi.fn() }));
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<object>();
  return { ...actual, hostname: vi.fn(() => 'laptop') };
});
// The platform here is a server of the test's own, so no test can reach a real one.
vi.mock('../lib/publish-api.js', async (importOriginal) => ({ ...(await importOriginal<typeof PublishApi>()), getPlatformUrl: vi.fn() }));

const KEY = 'spk_0123456789abcdef0123456789abcdef';
const CODE = 'code-from-the-page';

let home: string;
let printed: string[];
let platformUrl: string;
let tokenRequests: URLSearchParams[];
let answerToken: { status: number; body: unknown };
const closers: (() => Promise<unknown>)[] = [];

async function listen(handler: RequestListener): Promise<string> {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  closers.push(() => new Promise((closed) => server.close(closed)));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

beforeEach(async () => {
  home = tempTree('boardsmith-login-');
  stubHome(home);
  printed = [];
  for (const method of ['log', 'error'] as const) vi.spyOn(console, method).mockImplementation((...args) => void printed.push(stripVTControlCharacters(args.join(' '))));
  tokenRequests = [];
  answerToken = { status: 200, body: { access_token: KEY, token_type: 'Bearer', publisher: { slug: 'acme', name: 'Acme Games' } } };
  platformUrl = await listen((request, response) => {
    let body = '';
    request.setEncoding('utf8').on('data', (chunk: string) => (body += chunk)).on('end', () => {
      if (request.method !== 'POST' || request.url !== '/api/cli/token') return void response.writeHead(404).end();
      expect(request.headers['content-type']).toMatch(/^application\/x-www-form-urlencoded/);
      tokenRequests.push(new URLSearchParams(body));
      response.writeHead(answerToken.status, { 'content-type': 'application/json' }).end(JSON.stringify(answerToken.body));
    });
  });
  vi.mocked(getPlatformUrl).mockReturnValue(platformUrl);
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.mocked(open).mockReset();
  await Promise.all(closers.splice(0).map((close) => close()));
});

type Asked = Record<string, string>;

// The person at the browser: given what the page was opened with, goes where the page would send them.
function browser(visit: (asked: Asked) => Promise<unknown>): { failed: Promise<never> } {
  const failed = new Promise<never>((_, reject) => {
    vi.mocked(open).mockImplementation((async (address: string) => {
      visit(Object.fromEntries(new URL(address).searchParams)).catch(reject);
    }) as unknown as typeof open);
  });
  return { failed };
}

const callback = ({ redirect_uri }: Asked, answer: Record<string, string>) => fetch(`${redirect_uri}?${new URLSearchParams(answer)}`);
const approve = (asked: Asked) => callback(asked, { code: CODE, state: asked.state! });

const signIn = (visit: (asked: Asked) => Promise<unknown>, options = { dev: true }) => Promise.race([loginCommand(options), browser(visit).failed]);

const savedKeys = () => JSON.parse(readFileSync(join(home, '.boardsmith', 'config.json'), 'utf8')).apiKeys;

async function refusesConnections(redirectUri: string): Promise<boolean> {
  const socket = connect(Number(new URL(redirectUri).port), '127.0.0.1');
  const refused = await new Promise<boolean>((settle) => {
    socket.once('connect', () => settle(false));
    socket.once('error', () => settle(true));
  });
  socket.destroy();
  return refused;
}

describe('boardsmith login', () => {
  it('signs in through the browser with a PKCE code and saves the key for that platform, saying whose it is', async () => {
    let asked: Asked = {};
    let page = '';
    await signIn(async (given) => {
      asked = given;
      page = await (await approve(given)).text();
    });

    expect(vi.mocked(open).mock.calls[0]![0]).toMatch(new RegExp(`^${platformUrl}/cli-sign-in\\?`));
    expect(asked).toEqual({
      response_type: 'code',
      client_id: 'boardsmith',
      redirect_uri: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d{4,5}\/callback$/),
      code_challenge: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      code_challenge_method: 'S256',
      state: expect.stringMatching(/^[A-Za-z0-9._~-]{16,128}$/),
      device_name: 'laptop',
    });
    expect(tokenRequests).toHaveLength(1);
    const { code_verifier: verifier, ...request } = Object.fromEntries(tokenRequests[0]!);
    expect(request).toEqual({ grant_type: 'authorization_code', client_id: 'boardsmith', code: CODE, redirect_uri: asked.redirect_uri });
    expect(verifier).toMatch(/^[A-Za-z0-9._~-]{43,128}$/);
    expect(createHash('sha256').update(verifier!).digest('base64url')).toBe(asked.code_challenge);

    expect(savedKeys()).toEqual({ dev: KEY });
    expect(page).toContain('Go back to your terminal');
    const output = printed.join('\n');
    expect(output).toContain('Acme Games (acme)');
    expect(output).toContain('boardsmith publish --dev --preview --publisher acme');
    for (const secret of [KEY, KEY.slice(0, 12), CODE, verifier!]) expect(output).not.toContain(secret);
    expect(await refusesConnections(asked.redirect_uri!)).toBe(true);
  });

  it('makes a new state and verifier for every sign-in', async () => {
    const asked: Asked[] = [];
    for (let n = 0; n < 2; n++) await signIn((given) => (asked.push(given), approve(given)));
    expect(asked[0]!.state).not.toBe(asked[1]!.state);
    expect(asked[0]!.code_challenge).not.toBe(asked[1]!.code_challenge);
  });

  it('signs in to the live platform unless told --dev, keeping each platform its own key', async () => {
    await signIn(approve);
    expect(getPlatformUrl).toHaveBeenLastCalledWith('dev');
    answerToken.body = { ...(answerToken.body as object), access_token: 'spk_live' };
    await signIn(approve, {} as { dev: boolean });
    expect(getPlatformUrl).toHaveBeenLastCalledWith('prod');
    expect(savedKeys()).toEqual({ dev: KEY, prod: 'spk_live' });
  });

  it('waits on past an answer with another state, another path and an address that is not one', async () => {
    const statuses: number[] = [];
    await signIn(async (asked) => {
      const { origin } = new URL(asked.redirect_uri!);
      statuses.push((await callback(asked, { code: 'planted', state: 'x'.repeat(32) })).status);
      statuses.push((await callback(asked, { error: 'access_denied' })).status);
      statuses.push((await fetch(`${origin}/?code=planted&state=${asked.state}`)).status);
      statuses.push((await fetch(`${origin}//?code=planted&state=${asked.state}`)).status);
      statuses.push((await fetch(asked.redirect_uri!, { method: 'POST' })).status);
      await approve(asked);
    });
    expect(statuses).toEqual([400, 400, 404, 404, 404]);
    expect(tokenRequests.map((request) => request.get('code'))).toEqual([CODE]);
  });

  it('stops and saves nothing when the person presses Cancel', async () => {
    let asked: Asked = {};
    const message = await rejectionMessage(signIn(async (given) => {
      asked = given;
      await callback(given, { error: 'access_denied', state: given.state! });
    }));
    expect(message).toMatch(/cancelled/i);
    expect(message).toContain('boardsmith login --dev');
    expect(tokenRequests).toEqual([]);
    expect(savedKeys).toThrow(/ENOENT/);
    expect(await refusesConnections(asked.redirect_uri!)).toBe(true);
  });

  it('says what the page answered when it is neither a code nor a Cancel', async () => {
    const message = await rejectionMessage(signIn((asked) => callback(asked, { error: 'server_error', state: asked.state! })));
    expect(message).toContain('server_error');
    expect(message).not.toMatch(/cancelled/i);
  });

  it('stops waiting when nobody answers, saying so', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let asked: Asked = {};
    const message = await rejectionMessage(signIn(async (given) => {
      asked = given;
      vi.runOnlyPendingTimers();
    }));
    expect(message).toMatch(/10 minutes/);
    expect(message).toContain('boardsmith login --dev');
    expect(await refusesConnections(asked.redirect_uri!)).toBe(true);
  });

  it.each([
    [400, { error: 'invalid_grant', error_description: 'This sign-in was already used.' }, 'This sign-in was already used.'],
    [429, { message: 'Too many sign-in attempts. Try again in 3 seconds.' }, 'Too many sign-in attempts. Try again in 3 seconds.'],
    [200, { token_type: 'Bearer' }, 'did not send a key'],
  ])('says why the platform gave no key (%i), and saves nothing', async (status, body, sentence) => {
    answerToken = { status, body };
    const message = await rejectionMessage(signIn(approve));
    expect(message).toContain(sentence);
    expect(message).toMatch(/boardsmith login --dev` to try again\.$/);
    expect(savedKeys).toThrow(/ENOENT/);
  });

  it('prints the address to open on this computer, and the way without a browser, when none opens', async () => {
    vi.mocked(open).mockRejectedValue(new Error('spawn xdg-open ENOENT'));
    const waiting = loginCommand({ dev: true });
    await vi.waitFor(() => expect(printed.join('\n')).toContain('Could not open a browser'));
    const output = printed.join('\n');
    const address = output.split(/\s+/).find((word) => word.startsWith(`${platformUrl}/cli-sign-in?`))!;
    expect(output).toMatch(/on this computer/);
    expect(output).toContain(`${platformUrl}/account/api-keys`);
    expect(output).toContain('boardsmith publish --dev --preview --publisher <slug> --api-key <key>');
    await approve(Object.fromEntries(new URL(address).searchParams));
    await waiting;
    expect(savedKeys()).toEqual({ dev: KEY });
  });

  it('refuses a key file it cannot read before asking anyone to approve', async () => {
    mkdirSync(join(home, '.boardsmith'));
    writeFileSync(join(home, '.boardsmith', 'config.json'), 'not json');
    expect(await rejectionMessage(loginCommand({ dev: true }))).toContain('is not valid JSON');
    expect(open).not.toHaveBeenCalled();
  });

  it.each([
    ['JTs-MacBook.local', 'JTs-MacBook.local'],
    ["Jo's PC", 'Jo-s-PC'],
    ['-_box', 'box'],
    ['é', 'computer'],
    ['a'.repeat(80), 'a'.repeat(63)],
  ])('names the computer %s as the platform allows: %s', async (host, sent) => {
    vi.mocked(hostname).mockReturnValueOnce(host);
    let asked: Asked = {};
    await signIn((given) => ((asked = given), approve(given)));
    expect(asked.device_name).toBe(sent);
  });
});
