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

type DevState = Extract<RealtimeDevNotice, { type: 'dev-state' }>;
const stateOf = (notice: RealtimeDevNotice): notice is DevState => notice.type === 'dev-state';
const stateWith = (wanted: (state: DevState) => boolean) => (notice: RealtimeDevNotice) => stateOf(notice) && wanted(notice);

// A dev server's two roads, as dev-realtime serves them: the bar's socket, and each page's relay socket.
async function devServer(game: RealtimeGame<ShoveState, ShoveInput>) {
  const started: MatchIdentity[] = [];
  let switched = 0;
  const matches = createRealtimeDevMatches(game as unknown as RealtimeGame<unknown, InputValue>, (match, bots, recovers) => {
    started.push(match);
    const relay = createRealtimeRelay({ match, supportsBots: false, recovers, reveal: () => 1, desynced: () => {} });
    relay.setBots(bots);
    return relay;
  }, () => (switched += 1));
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
  // Starts the next match from the bar, as its New game does, once that bar has heard the match in play.
  const newGame = async (picker: Listener<RealtimeDevNotice>, scenario: string | null = null) => {
    const next = started.length;
    picker.socket.send(JSON.stringify({ type: 'new-game', scenario }));
    await picker.next(stateWith((state) => state.match !== null && state.match === started[next]?.id));
    return started[next];
  };
  return { matches, started, bar, page, newGame, switched: () => switched };
}

const snapshotIn = (joined: Listener<RelayMessage<InputValue>>, match: MatchIdentity) =>
  joined.next((message) => message.type === 'snapshot' && message.match.id === match.id);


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
    const { matches, started, bar, page, newGame } = await devServer(cornered);
    matches.start(2, []);
    const [one, two] = [await page('browser-1'), await page('browser-2')];
    expect(await snapshotIn(one, started[0])).toMatchObject({ seat: 1 });
    expect(await snapshotIn(two, started[0])).toMatchObject({ seat: 2 });
    const next = await newGame(await bar());
    const [twoAgain, oneAgain] = [await page('browser-2'), await page('browser-1')];
    expect(await snapshotIn(twoAgain, next)).toMatchObject({ seat: 2 });
    expect(await snapshotIn(oneAgain, next)).toMatchObject({ seat: 1 });
  });

  it('keeps every browser\'s seat through two New games before any browser rejoins', async () => {
    const { matches, started, bar, page, newGame } = await devServer(cornered);
    matches.start(2, []);
    const [one, two] = [await page('browser-1'), await page('browser-2')];
    await snapshotIn(one, started[0]);
    await snapshotIn(two, started[0]);
    const picker = await bar();
    await newGame(picker);
    const last = await newGame(picker);
    const [twoAgain, oneAgain] = [await page('browser-2'), await page('browser-1')];
    expect(await snapshotIn(twoAgain, last)).toMatchObject({ seat: 2 });
    expect(await snapshotIn(oneAgain, last)).toMatchObject({ seat: 1 });
  });

  it('seats a browser that watched, or reaches the new match first, around the seats kept for the others, refusing nobody', async () => {
    const { matches, started, bar, page, newGame } = await devServer(cornered);
    matches.start(2, []);
    const [one, two, watcher] = [await page('browser-1'), await page('browser-2'), await page('browser-3')];
    await snapshotIn(one, started[0]);
    await snapshotIn(two, started[0]);
    expect(await snapshotIn(watcher, started[0])).toMatchObject({ seat: null });
    const next = await newGame(await bar());
    const watching = await page('browser-3');
    expect(await snapshotIn(watching, next)).toMatchObject({ seat: null });
    const [oneAgain, twoAgain] = [await page('browser-1'), await page('browser-2')];
    expect(await snapshotIn(oneAgain, next)).toMatchObject({ seat: 1 });
    expect(await snapshotIn(twoAgain, next)).toMatchObject({ seat: 2 });
    expect([...watching.heard, ...oneAgain.heard, ...twoAgain.heard].filter((message) => message.type === 'refused')).toEqual([]);
  });

  it('gives two tabs that share a browser\'s id a seat each again, rather than one taking the other\'s', async () => {
    const { matches, started, bar, page, newGame } = await devServer(cornered);
    matches.start(2, []);
    const [tab, copy] = [await page('browser-1'), await page('browser-1')];
    expect(await snapshotIn(tab, started[0])).toMatchObject({ seat: 1 });
    expect(await snapshotIn(copy, started[0])).toMatchObject({ seat: 2 });
    const next = await newGame(await bar());
    const [tabAgain, copyAgain] = [await page('browser-1'), await page('browser-1')];
    const seated = [await snapshotIn(tabAgain, next), await snapshotIn(copyAgain, next)];
    expect(seated.map((snapshot) => snapshot.type === 'snapshot' && snapshot.seat).sort()).toEqual([1, 2]);
    expect([...tabAgain.heard, ...copyAgain.heard].filter((message) => message.type === 'refused')).toEqual([]);
  });

  it('tells each page of the replaced match to reload, and refuses one that comes back holding it', async () => {
    const { matches, started, bar, page, newGame, switched } = await devServer(cornered);
    matches.start(2, []);
    const stale = await page('browser-1');
    const { seat } = (await snapshotIn(stale, started[0])) as { seat: number };
    const before = switched();
    await newGame(await bar());
    expect(switched()).toBe(before + 1);
    expect(await stale.next((message) => message.type === 'refused')).toEqual({ type: 'refused', reason: 'New game started a new match. Reload the page to join it.' });
    const back = await listen<RelayMessage<InputValue>>(stale.socket.url);
    back.socket.send(JSON.stringify({ type: 'hello', version: REALTIME_PROTOCOL_VERSION, match: started[0], seat, held: { step: 0, checksum: 1 } }));
    expect(await back.next((message) => message.type === 'refused')).toMatchObject({ reason: expect.stringContaining(`This page holds match ${started[0].id}`) });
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
