import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import type { RealtimeGame } from '../../realtime/index.js';
import type { InputValue, MatchIdentity, RelayMessage } from '../../realtime/protocol.js';
import { REALTIME_PROTOCOL_VERSION } from '../../realtime/protocol.js';
import { shove, type ShoveInput, type ShoveState } from '../../realtime/shove.test-helper.js';
import { createRealtimeDevMatches, type RealtimeDevNotice } from './realtime-dev-matches.js';
import { createRealtimeRelay } from './realtime-relay.js';
import { serveSockets } from './socket-page.test-helper.js';

const cornered: RealtimeGame<ShoveState, ShoveInput> = {
  ...shove,
  scenarios: { Cornered: (setup) => ({ ...shove.setup(setup), gem: { x: 0, y: 0 } }) },
};

interface Listener<Message> {
  readonly socket: WebSocket;
  readonly heard: Message[];
  next(accept: (message: Message) => boolean): Promise<Message>;
}

async function listen<Message>(url: string): Promise<Listener<Message>> {
  const socket = new WebSocket(url);
  const heard: Message[] = [];
  const waiters: Array<{ accept: (message: Message) => boolean; resolve: (message: Message) => void }> = [];
  socket.on('message', (raw) => {
    const message = JSON.parse(raw.toString()) as Message;
    heard.push(message);
    for (const waiter of [...waiters]) {
      if (!waiter.accept(message)) continue;
      waiters.splice(waiters.indexOf(waiter), 1);
      waiter.resolve(message);
    }
  });
  await new Promise<void>((resolve, reject) => {
    socket.once('open', () => resolve());
    socket.once('error', reject);
  });
  const next = (accept: (message: Message) => boolean) => {
    const seen = heard.find(accept);
    return seen !== undefined ? Promise.resolve(seen) : new Promise<Message>((resolve) => waiters.push({ accept, resolve }));
  };
  return { socket, heard, next };
}

const opened: Array<{ close(): Promise<void> }> = [];
afterEach(async () => {
  for (const served of opened.splice(0)) await served.close();
});

// A dev server's two roads, as dev-realtime serves them: the bar's socket, and each page's relay socket.
async function devServer(game: RealtimeGame<ShoveState, ShoveInput>) {
  const started: MatchIdentity[] = [];
  const matches = createRealtimeDevMatches(game as unknown as RealtimeGame<unknown, InputValue>, (match, bots) => {
    started.push(match);
    const relay = createRealtimeRelay({ match, supportsBots: false, reveal: () => 1, desynced: () => {} });
    relay.setBots(bots);
    return relay;
  });
  const bars = await serveSockets((socket) => matches.watch(socket));
  const relays = await serveSockets((socket, request) => {
    const client = new URL(request.url ?? '/', 'ws://dev').searchParams.get('play');
    const page = matches.join(client, (message) => socket.send(JSON.stringify(message)))!;
    socket.on('message', (data) => page.receive(String(data)));
    socket.on('close', () => page.leave());
  });
  opened.push(bars, relays);
  const bar = () => listen<RealtimeDevNotice>(`ws://127.0.0.1:${bars.port}`);
  const page = async (client = 'browser-1') => {
    const joined = await listen<RelayMessage<InputValue>>(`ws://127.0.0.1:${relays.port}/?play=${client}`);
    joined.socket.send(JSON.stringify({ type: 'hello', version: REALTIME_PROTOCOL_VERSION, match: null, seat: null, held: null }));
    return joined;
  };
  return { matches, started, bar, page };
}

type DevState = Extract<RealtimeDevNotice, { type: 'dev-state' }>;
const stateOf = (notice: RealtimeDevNotice): notice is DevState => notice.type === 'dev-state';
const stateWith = (wanted: (state: DevState) => boolean) => (notice: RealtimeDevNotice) => stateOf(notice) && wanted(notice);

describe('the real-time dev host\'s matches', () => {
  it('tells a bar the scenarios and the match it frames, and nothing to frame before a match starts', async () => {
    const { matches, bar } = await devServer(cornered);
    const first = await bar();
    expect(await first.next(stateOf)).toEqual({ type: 'dev-state', scenarios: ['Cornered'], scenario: null, seats: null, match: null });
    matches.start(2, []);
    expect(await first.next(stateWith((state) => state.match !== null))).toMatchObject({ scenario: null, seats: 2, match: expect.any(String) });
  });

  it('starts a new match from the scenario a bar picks, tells every bar, and keeps it for bars that open later', async () => {
    const { matches, started, bar, page } = await devServer(cornered);
    matches.start(2, []);
    const [picker, other] = [await bar(), await bar()];
    await picker.next(stateOf);
    picker.socket.send(JSON.stringify({ type: 'new-game', scenario: 'Cornered' }));
    const told = await other.next(stateWith((state) => state.scenario === 'Cornered'));
    expect(started).toHaveLength(2);
    expect(started[1]).toMatchObject({ seats: 2, scenario: 'Cornered' });
    expect(told).toMatchObject({ seats: 2, match: started[1].id });

    const joined = await page();
    const snapshot = await joined.next((message) => message.type === 'snapshot');
    expect(snapshot).toMatchObject({ match: { id: started[1].id, scenario: 'Cornered' }, seat: 1, base: { from: 'setup' } });

    const reopened = await bar();
    expect(await reopened.next(stateOf)).toMatchObject({ scenario: 'Cornered', match: started[1].id });
  });

  it('gives each browser back the seat it held when New game starts the next match, whichever rejoins first', async () => {
    const { matches, started, bar, page } = await devServer(cornered);
    matches.start(2, []);
    const snapshotOf = async (joined: Awaited<ReturnType<typeof page>>, match: string) =>
      joined.next((message) => message.type === 'snapshot' && message.match.id === match);
    const [one, two] = [await page('browser-1'), await page('browser-2')];
    expect(await snapshotOf(one, started[0].id)).toMatchObject({ seat: 1 });
    expect(await snapshotOf(two, started[0].id)).toMatchObject({ seat: 2 });
    const picker = await bar();
    picker.socket.send(JSON.stringify({ type: 'new-game', scenario: null }));
    await picker.next(stateWith((state) => state.match === started[1]?.id));
    const [twoAgain, oneAgain] = [await page('browser-2'), await page('browser-1')];
    expect(await snapshotOf(twoAgain, started[1].id)).toMatchObject({ seat: 2 });
    expect(await snapshotOf(oneAgain, started[1].id)).toMatchObject({ seat: 1 });
  });

  it('starts a new match from setup when a bar picks Normal start', async () => {
    const { matches, started, bar } = await devServer(cornered);
    matches.start(3, []);
    const picker = await bar();
    picker.socket.send(JSON.stringify({ type: 'new-game', scenario: 'Cornered' }));
    await picker.next(stateWith((state) => state.scenario === 'Cornered'));
    picker.socket.send(JSON.stringify({ type: 'new-game', scenario: null }));
    await picker.next(stateWith((state) => state.scenario === null && state.match === started[2]?.id));
    expect(started[2]).toEqual({ id: expect.any(String), seed: expect.any(String), seats: 3 });
  });

  it('refuses a scenario the game does not declare, naming the ones it does, and keeps the match', async () => {
    const { matches, started, bar } = await devServer(cornered);
    matches.start(2, []);
    const picker = await bar();
    picker.socket.send(JSON.stringify({ type: 'new-game', scenario: 'Lava' }));
    expect(await picker.next((notice) => notice.type === 'dev-refused')).toEqual({
      type: 'dev-refused',
      reason: 'This game has no scenario named "Lava". Its scenarios are "Cornered"; start one of those.',
    });
    expect(started).toHaveLength(1);
  });

  it('refuses a new game before the lobby has started a match', async () => {
    const { started, bar } = await devServer(cornered);
    const picker = await bar();
    picker.socket.send(JSON.stringify({ type: 'new-game', scenario: null }));
    expect(await picker.next((notice) => notice.type === 'dev-refused')).toEqual({
      type: 'dev-refused',
      reason: 'No match has started yet. Start one from the lobby, then pick New game.',
    });
    expect(started).toEqual([]);
  });
});
