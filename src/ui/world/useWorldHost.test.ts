// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useWorldHost } from './useWorldHost.js';
import { createOrderBook, type OrderBook, type OrderStorage } from './orderBook.js';
import {
  WORLD_HOST_SOURCE,
  WORLD_NARRATION_KEPT,
  WORLD_UI_SOURCE,
  type WorldHostMessage,
} from './worldProtocol.js';

type WorldStateMessage = Extract<WorldHostMessage, { type: 'world_state' }>;

const HOST_ORIGIN = 'https://shufflewick.pub';

function stateFrame(over: Partial<WorldStateMessage> = {}): WorldStateMessage {
  return {
    source: WORLD_HOST_SOURCE,
    type: 'world_state',
    phase: 'watching',
    view: { player: 3, state: { id: 0, className: 'Game' } },
    placeholders: [],
    seat: 3,
    revision: 1,
    notice: null,
    worldName: 'Gloamhall Rooms',
    presence: [3, 5],
    ...over,
  };
}

function memoryStorage(): OrderStorage {
  const store = new Map<string, string>();
  return {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => void store.set(key, value),
    removeItem: (key) => void store.delete(key),
  };
}

function seated<T extends ReturnType<typeof useWorldHost>>(host: T): T {
  deliver(host, stateFrame());
  return host;
}

function deliver(
  host: ReturnType<typeof useWorldHost>,
  data: unknown,
  origin = HOST_ORIGIN,
  source: unknown = window.parent,
) {
  host.handleMessage({ origin, data, source } as MessageEvent);
}

describe('useWorldHost', () => {
  let posted: unknown[];

  beforeEach(() => {
    vi.useFakeTimers();
    posted = [];
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function make(trustedOrigins?: string[], orders?: OrderBook) {
    return useWorldHost({
      post: (message) => posted.push(message),
      trustedOrigins,
      // A book per host: the shipped one is localStorage, which two tests in one jsdom would share.
      orders: orders ?? createOrderBook({ storage: memoryStorage() }),
    });
  }

  it('starts knowing nothing, so a UI cannot mistake silence for an empty world', () => {
    const host = make();
    expect(host.phase.value).toBe('attaching');
    expect(host.view.value).toBeNull();
    expect(host.seat.value).toBeNull();
    expect(host.actions.value).toEqual([]);
    expect(host.presence.value).toBeNull();
    expect(host.heardFromHost.value).toBe(false);
  });

  it('announces itself so the host sends what it is already holding, and says it draws the host\'s bar (#2085)', () => {
    const host = make();
    host.start();
    expect(posted).toEqual([{ source: WORLD_UI_SOURCE, type: 'world_ready', hostBar: true }]);
    host.stop();
  });

  it("exposes the host's safe areas as the shell's CSS variables (#1611)", () => {
    const host = make();
    deliver(host, { source: WORLD_HOST_SOURCE, type: 'safe_area', top: 47, right: 0, bottom: 34, left: 0 });
    const root = document.documentElement.style;
    expect(['top', 'right', 'bottom', 'left'].map((side) => root.getPropertyValue(`--bsg-safe-${side}`)))
      .toEqual(['47px', '0px', '34px', '0px']);
    for (const side of ['top', 'right', 'bottom', 'left']) root.removeProperty(`--bsg-safe-${side}`);
  });

  it("leaves the world as it was when the host sends its bar, which is not a state (#2083)", () => {
    const host = make();
    deliver(host, stateFrame());
    deliver(host, { source: WORLD_HOST_SOURCE, type: 'host_chrome', items: ['home', 'leave'] });
    expect(host.phase.value).toBe('watching');
    expect(host.seat.value).toBe(3);
    expect(host.worldName.value).toBe('Gloamhall Rooms');
  });

  it('holds the host\'s bar, keeps it through one it cannot read, and sends a chosen item back (#2085)', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const host = make();
    expect(host.hostChrome.value).toBeNull();
    deliver(host, { source: WORLD_HOST_SOURCE, type: 'host_chrome', items: ['messages', 'leave'], unread: { messages: 2 }, connection: 'slow' });
    deliver(host, { source: WORLD_HOST_SOURCE, type: 'host_chrome', items: ['navigate'] });
    expect(host.hostChrome.value).toEqual({ items: ['messages', 'leave'], unread: { messages: 2 }, connection: 'slow' });
    expect(error).toHaveBeenCalledWith(expect.stringContaining("The host's host_chrome message was ignored"));
    host.hostAction('messages');
    expect(posted).toEqual([{ source: WORLD_UI_SOURCE, type: 'host_action', action: 'messages' }]);
    error.mockRestore();
  });

  it('takes a state frame whole', () => {
    const host = make();
    deliver(host, stateFrame());
    expect(host.phase.value).toBe('watching');
    expect(host.seat.value).toBe(3);
    expect(host.actions.value).toEqual([]);
    expect(host.offersPending.value).toBe(true);
    expect(host.worldName.value).toBe('Gloamhall Rooms');
    expect(host.presence.value).toEqual([3, 5]);
    expect(host.heardFromHost.value).toBe(true);
  });

  it("fills a shared body with this seat's own placeholder ids before anything reads the view (#1326)", () => {
    const host = make();
    const shared = {
      state: {
        id: 0,
        className: 'Game',
        children: [{ id: 5, className: 'Deck', children: [{ className: 'Card', placeholder: 0 }, { className: 'Card', placeholder: 1 }] }],
      },
    };
    deliver(host, stateFrame({ view: shared, placeholders: [-41, -42] }));
    expect(host.view.value).toEqual({
      state: {
        id: 0,
        className: 'Game',
        children: [{ id: 5, className: 'Deck', children: [{ className: 'Card', id: -41 }, { className: 'Card', id: -42 }] }],
      },
    });
  });

  it('says so on screen when a state frame comes without placeholder ids, rather than throwing in the listener (#1326)', () => {
    const host = make();
    const { placeholders: _omitted, ...withoutIds } = stateFrame({ seat: 4, revision: 9 });
    deliver(host, withoutIds);
    expect(host.phase.value).toBe('refused');
    expect(host.view.value).toBeNull();
    expect(host.notice.value).toContain('placeholders');
    expect(host.seat.value).toBe(4);
  });

  it('says so on screen when a state frame holds a different number of ids than placeholders (#1326)', () => {
    const host = make();
    const shared = { state: { id: 0, className: 'Game', children: [{ className: 'Card', placeholder: 0 }, { className: 'Card', placeholder: 1 }] } };
    deliver(host, stateFrame({ view: shared, placeholders: [-41] }));
    expect(host.phase.value).toBe('refused');
    expect(host.view.value).toBeNull();
    expect(host.notice.value).toContain('This view has 2 placeholders and was handed 1 ids');
  });

  function offersFrame(revision: number, names: readonly string[]) {
    return {
      source: WORLD_HOST_SOURCE,
      type: 'world_offers' as const,
      revision,
      actions: names.map((name) => ({ name, prompt: name, selections: [] })),
    };
  }

  function offered(host: ReturnType<typeof make>) {
    return {
      names: host.actions.value.map((offer) => offer.name),
      pending: host.offersPending.value,
    };
  }

  function showing(revision: number, names: readonly string[]) {
    const host = make();
    deliver(host, stateFrame({ revision }));
    deliver(host, offersFrame(revision, names));
    return host;
  }

  it('applies the offers enumerated over the state it is showing', () => {
    const host = showing(4, ['look']);
    expect(offered(host)).toEqual({ names: ['look'], pending: false });
  });

  it('drops offers enumerated over a state it has already moved past', () => {
    const host = showing(4, ['look']);
    deliver(host, stateFrame({ revision: 5 }));
    expect(offered(host)).toEqual({ names: [], pending: true });

    deliver(host, offersFrame(4, ['look']));
    expect(offered(host)).toEqual({ names: [], pending: true });

    deliver(host, offersFrame(5, ['flee']));
    expect(offered(host)).toEqual({ names: ['flee'], pending: false });
  });

  it('keeps the offers through a re-push of the same state to the same seat', () => {
    const host = showing(4, ['look']);
    deliver(host, stateFrame({ revision: 4, presence: [3] }));
    expect(offered(host)).toEqual({ names: ['look'], pending: false });
  });

  it('retires the offers when the state frame names a different seat', () => {
    const host = showing(4, ['look']);
    deliver(host, stateFrame({ revision: 4, seat: 7 }));
    expect(offered(host)).toEqual({ names: [], pending: true });
  });

  it('shows the new seat its own offers when they arrive', () => {
    const host = showing(4, ['look']);
    deliver(host, stateFrame({ revision: 4, seat: 7 }));
    deliver(host, offersFrame(4, ['wake up']));
    expect(offered(host)).toEqual({ names: ['wake up'], pending: false });
  });

  it('does not let a set held for the old seat reach the new one', () => {
    const host = make();
    deliver(host, offersFrame(4, ['look']));
    deliver(host, stateFrame({ revision: 4, seat: 3 }));
    expect(offered(host)).toEqual({ names: ['look'], pending: false });

    deliver(host, stateFrame({ revision: 4, seat: 7 }));
    expect(offered(host)).toEqual({ names: [], pending: true });
  });

  it('applies an offer set that arrived BEFORE the state it was enumerated over', () => {
    const host = make();
    deliver(host, offersFrame(4, ['look']));
    expect(offered(host)).toEqual({ names: [], pending: false });

    deliver(host, stateFrame({ revision: 4 }));
    expect(offered(host)).toEqual({ names: ['look'], pending: false });
  });

  it('holds only the NEWEST set, so a held one cannot answer for an older state', () => {
    const host = make();
    deliver(host, offersFrame(4, ['look']));
    deliver(host, offersFrame(5, ['flee']));
    deliver(host, stateFrame({ revision: 5 }));
    expect(offered(host)).toEqual({ names: ['flee'], pending: false });
  });

  it('never applies a held set to a state it is not about', () => {
    const host = make();
    deliver(host, offersFrame(4, ['look']));
    deliver(host, stateFrame({ revision: 5 }));
    expect(offered(host)).toEqual({ names: [], pending: true });
  });

  it('applies the set it is holding when the world arrives at the state it names', () => {
    const host = showing(4, ['look']);
    deliver(host, offersFrame(5, ['flee']));
    expect(offered(host)).toEqual({ names: ['look'], pending: false });
    deliver(host, stateFrame({ revision: 5 }));
    expect(offered(host)).toEqual({ names: ['flee'], pending: false });
  });

  it('lets the host withdraw the presence claim, because "online now" has no last-known value', () => {
    const host = make();
    deliver(host, stateFrame());
    expect(host.presence.value).toEqual([3, 5]);
    deliver(host, stateFrame({ phase: 'lost', presence: null }));
    expect(host.presence.value).toBeNull();
  });

  it('drops a frame from an origin the host never named', () => {
    const host = make([HOST_ORIGIN]);
    deliver(host, stateFrame(), 'https://evil.example.com');
    expect(host.heardFromHost.value).toBe(false);
  });

  it('drops a frame from a window other than its parent (#719)', () => {
    const host = make();
    deliver(host, stateFrame(), HOST_ORIGIN, { postMessage() {} });
    expect(host.heardFromHost.value).toBe(false);
  });

  it('drops a frame that is not the host protocol', () => {
    const host = make();
    deliver(host, { source: 'shufflewick', type: 'game_state', view: {} });
    expect(host.heardFromHost.value).toBe(false);
  });

  it('sends a command and resolves it with its own answer', async () => {
    const host = seated(make());
    const answered = host.act('say', { text: 'hello' });
    const sent = posted[0] as { requestId: string; action: string; args: unknown; source: string };
    expect(sent.source).toBe(WORLD_UI_SOURCE);
    expect(sent.action).toBe('say');
    expect(sent.args).toEqual({ text: 'hello' });
    expect(host.acting.value).toBe(true);

    deliver(host, {
      source: WORLD_HOST_SOURCE,
      type: 'world_response',
      requestId: sent.requestId,
      ok: true,
    });
    await expect(answered).resolves.toEqual({ ok: true, message: undefined });
    expect(host.acting.value).toBe(false);
  });

  it('resolves a refusal rather than throwing it', async () => {
    const host = seated(make());
    const answered = host.act('move', { to: 'cellar' });
    const sent = posted[0] as { requestId: string };
    deliver(host, {
      source: WORLD_HOST_SOURCE,
      type: 'world_response',
      requestId: sent.requestId,
      ok: false,
      message: 'There is no door that way.',
    });
    await expect(answered).resolves.toEqual({ ok: false, message: 'There is no door that way.' });
  });

  it('answers two commands in flight by name, in either order', async () => {
    const host = seated(make());
    const first = host.act('look', {});
    const second = host.act('say', { text: 'oi' });
    const ids = (posted as { requestId: string }[]).map((m) => m.requestId);
    expect(new Set(ids).size).toBe(2);

    deliver(host, { source: WORLD_HOST_SOURCE, type: 'world_response', requestId: ids[1], ok: true });
    await expect(second).resolves.toEqual({ ok: true, message: undefined });
    expect(host.acting.value).toBe(true);

    deliver(host, { source: WORLD_HOST_SOURCE, type: 'world_response', requestId: ids[0], ok: false, message: 'no' });
    await expect(first).resolves.toEqual({ ok: false, message: 'no' });
    expect(host.acting.value).toBe(false);
  });

  it('fails a command the host never answers, rather than spinning forever', async () => {
    const host = seated(make());
    const answered = host.act('look', {});
    // Two windows: the page asks once more with the same order before it gives up (#888).
    vi.advanceTimersByTime(40_000);
    const outcome = await answered;
    expect(outcome.ok).toBe(false);
    expect(outcome.message).toMatch(/look/);
  });

  it('ignores an answer to a request nobody is waiting on', () => {
    const host = make();
    expect(() =>
      deliver(host, { source: WORLD_HOST_SOURCE, type: 'world_response', requestId: 'nope', ok: true }),
    ).not.toThrow();
  });

  it('tells everything outstanding that no answer is coming when it stops', async () => {
    const host = seated(make());
    host.start();
    const answered = host.act('look', {});
    host.stop();
    const outcome = await answered;
    expect(outcome.ok).toBe(false);
    expect(outcome.message).toBeTruthy();
  });

  it('reports the host as silent once the hello window has passed', () => {
    const host = make();
    host.start();
    expect(host.hostSilent.value).toBe(false);
    vi.advanceTimersByTime(20_000);
    expect(host.hostSilent.value).toBe(true);
    host.stop();
  });

  it('a state frame ends the silence, whenever it arrives', () => {
    const host = make();
    host.start();
    vi.advanceTimersByTime(20_000);
    deliver(host, stateFrame());
    expect(host.hostSilent.value).toBe(false);
    host.stop();
  });
});

function itIsAQuestion(road: {
  what: string;
  posted: unknown[];
  make: () => ReturnType<typeof useWorldHost>;
  ask: (host: ReturnType<typeof useWorldHost>) => Promise<{ ok: boolean }>;
  answers: 'world_pick_result' | 'world_quote_result';
  requestId: string;
}) {
  it(`carries NO order, because asking a ${road.what} spends nothing`, () => {
    const host = road.make();
    void road.ask(host);
    expect(road.posted[0]).not.toHaveProperty('order');
    expect(host.acting.value).toBe(false);
  });

  it('resolves a refusal rather than throwing it', async () => {
    const host = road.make();
    const answer = road.ask(host);
    deliver(host, {
      source: WORLD_HOST_SOURCE,
      type: road.answers,
      requestId: road.requestId,
      ok: false,
      message: 'That empire is no longer yours.',
      code: 'partition-missing',
    });
    await expect(answer).resolves.toEqual({
      ok: false,
      message: 'That empire is no longer yours.',
      code: 'partition-missing',
    });
  });

  it(`answers a ${road.what} the host never came back on, rather than spinning forever`, async () => {
    const host = road.make();
    const answer = road.ask(host);
    await vi.advanceTimersByTimeAsync(60_000);
    await expect(answer).resolves.toMatchObject({ ok: false });
  });

  it(`fails an outstanding ${road.what} when the frame stops listening`, async () => {
    const host = road.make();
    host.start();
    const answer = road.ask(host);
    host.stop();
    await expect(answer).resolves.toMatchObject({ ok: false });
  });
}

function questionPage() {
  const posted: unknown[] = [];
  beforeEach(() => {
    vi.useFakeTimers();
    posted.length = 0;
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const make = () =>
    useWorldHost({
      post: (message) => posted.push(message),
      orders: createOrderBook({ storage: memoryStorage() }),
    });
  return { posted, make };
}

describe('useWorldHost — re-asking one pick (ShufflewickPub #378)', () => {
  const { posted, make } = questionPage();

  const CREW = {
    name: 'crew',
    type: 'choice' as const,
    choices: [{ value: 'ash', display: 'Ash' }],
    multiSelect: { min: 1, max: 2 },
  };

  it('sends the args bound so far and resolves with what came back', async () => {
    const host = make();
    const answer = host.resolvePick('deploy', 'crew', { ship: 'dory' });

    expect(posted).toEqual([
      {
        source: WORLD_UI_SOURCE,
        type: 'world_pick',
        requestId: 'wp-1',
        action: 'deploy',
        selection: 'crew',
        args: { ship: 'dory' },
      },
    ]);

    deliver(host, {
      source: WORLD_HOST_SOURCE,
      type: 'world_pick_result',
      requestId: 'wp-1',
      ok: true,
      selection: CREW,
    });
    await expect(answer).resolves.toEqual({ ok: true, selection: CREW });
  });

  itIsAQuestion({
    what: 'pick',
    posted,
    make,
    ask: (host) => host.resolvePick('deploy', 'crew', { ship: 'dory' }),
    answers: 'world_pick_result',
    requestId: 'wp-1',
  });
});

describe('useWorldHost — the world narrating (#331)', () => {
  let posted: unknown[];

  beforeEach(() => {
    vi.useFakeTimers();
    posted = [];
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function make() {
    return useWorldHost({ post: (message) => posted.push(message) });
  }

  function narrate(host: ReturnType<typeof useWorldHost>, events: unknown[]) {
    deliver(host, { source: WORLD_HOST_SOURCE, type: 'world_events', events });
  }

  it('starts with nothing narrated', () => {
    expect(make().events.value).toEqual([]);
  });

  it('keeps what the host delivered, in order', () => {
    const host = make();
    narrate(host, [
      { scope: 'room:hall', payload: { said: 'hello', by: 2 } },
      { scope: 'world', payload: { dawn: true } },
    ]);
    expect(host.events.value).toEqual([
      { scope: 'room:hall', payload: { said: 'hello', by: 2 } },
      { scope: 'world', payload: { dawn: true } },
    ]);
  });

  it('APPENDS across deliveries, because a world narrates one thing at a time', () => {
    const host = make();
    narrate(host, [{ scope: 'world', payload: { n: 1 } }]);
    narrate(host, [{ scope: 'world', payload: { n: 2 } }]);
    expect(host.events.value.map((event) => event.payload)).toEqual([{ n: 1 }, { n: 2 }]);
  });

  it('bounds the log, dropping the oldest', () => {
    const host = make();
    for (let n = 0; n < WORLD_NARRATION_KEPT + 10; n += 1) {
      narrate(host, [{ scope: 'world', payload: { n } }]);
    }
    expect(host.events.value).toHaveLength(WORLD_NARRATION_KEPT);
    expect(host.events.value[0]!.payload).toEqual({ n: 10 });
    expect(host.events.value[WORLD_NARRATION_KEPT - 1]!.payload).toEqual({
      n: WORLD_NARRATION_KEPT + 9,
    });
  });

  it('does not treat narration as having heard from the host about STATE', () => {
    const host = make();
    narrate(host, [{ scope: 'world', payload: { dawn: true } }]);
    expect(host.heardFromHost.value).toBe(false);
    expect(host.view.value).toBeNull();
  });

  it('clears the log when the host seats this frame somewhere else', () => {
    const host = make();
    deliver(host, stateFrame({ seat: 3 }));
    narrate(host, [{ scope: 'seat:3', payload: {}, text: 'You found 1 x padded steel vest.' }]);
    expect(host.events.value).toHaveLength(1);

    deliver(host, stateFrame({ seat: 7 }));
    expect(host.events.value).toEqual([]);
  });

  it('counts the lines it drops from a full tail, and starts again for a new seat (#1066)', () => {
    const host = make();
    deliver(host, stateFrame({ seat: 3 }));
    for (let n = 0; n < WORLD_NARRATION_KEPT + 6; n += 1) {
      narrate(host, [{ scope: 'seat:3', payload: { n }, ...(n % 2 === 0 ? { text: `line ${n}` } : {}) }]);
    }
    expect(host.linesDropped.value).toBe(3);

    deliver(host, stateFrame({ seat: 7 }));
    expect(host.linesDropped.value).toBe(0);
  });

  it('keeps the log through a re-push of the state to the same seat', () => {
    const host = make();
    deliver(host, stateFrame({ seat: 3 }));
    narrate(host, [{ scope: 'seat:3', payload: {}, text: 'You believe you have gone into stealth mode.' }]);
    deliver(host, stateFrame({ seat: 3, presence: [3] }));
    expect(host.events.value).toHaveLength(1);
  });

  it('drops narration from an origin the host never named', () => {
    const host = useWorldHost({
      post: (message) => posted.push(message),
      trustedOrigins: [HOST_ORIGIN],
    });
    deliver(
      host,
      { source: WORLD_HOST_SOURCE, type: 'world_events', events: [{ scope: 'world', payload: {} }] },
      'https://evil.example.com',
    );
    expect(host.events.value).toEqual([]);
  });
});

describe('the host names the seats, or nobody does', () => {
  it('takes the roster the host composed', () => {
    const host = useWorldHost({ post: () => {} });
    deliver(host, stateFrame({
      players: [{ seat: 2, name: 'Rook' }, { seat: 4, name: 'Ivy', color: '#0f0' }],
    }));
    expect(host.players.value).toEqual([
      { seat: 2, name: 'Rook' },
      { seat: 4, name: 'Ivy', color: '#0f0' },
    ]);
  });

  it('holds nobody when the host sent nothing, rather than inventing seats', () => {
    const host = useWorldHost({ post: () => {} });
    deliver(host, stateFrame());
    expect(host.players.value).toEqual([]);
  });
});

describe('narration can carry a sentence', () => {
  it('keeps text and type verbatim beside the payload', () => {
    const host = useWorldHost({ post: () => {} });
    deliver(host, {
      source: WORLD_HOST_SOURCE,
      type: 'world_events',
      events: [{ scope: 'room:cellar', payload: { kind: 'fire' }, text: 'The fire gutters.', type: 'ambient' }],
    });
    expect(host.events.value[0]).toEqual({
      scope: 'room:cellar',
      payload: { kind: 'fire' },
      text: 'The fire gutters.',
      type: 'ambient',
    });
  });
});

describe('useWorldHost — an order that outlives the page (#195)', () => {
  let posted: any[];
  let storage: OrderStorage;

  beforeEach(() => {
    vi.useFakeTimers();
    posted = [];
    storage = memoryStorage();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function page() {
    return useWorldHost({
      post: (message) => posted.push(message),
      orders: createOrderBook({ storage, key: BOOK_KEY }),
    });
  }

  const BOOK_KEY = 'orders';
  const commands = () => posted.filter((message) => message.type === 'world_command');

  function answer(host: ReturnType<typeof useWorldHost>, over: Record<string, unknown> = {}) {
    const command = commands()[commands().length - 1];
    deliver(host, {
      source: WORLD_HOST_SOURCE,
      type: 'world_response',
      requestId: command.requestId,
      ok: true,
      ...over,
    });
  }

  it('names every command with a durable order id, written down before it is sent', () => {
    const host = seated(page());
    void host.act('found', { name: 'Ceres' });
    const [command] = commands();
    expect(typeof command.order.id).toBe('string');
    expect(command.order.id.length).toBeGreaterThan(0);
    expect(typeof command.order.at).toBe('number');
    expect(JSON.parse(storage.getItem(BOOK_KEY) ?? '[]')).toHaveLength(1);
  });

  it('forgets an order the world answered, taken or refused', async () => {
    const host = seated(page());
    const taken = host.act('found', {});
    answer(host);
    await taken;
    const refused = host.act('build', {});
    answer(host, { ok: false, message: 'Your holding is bare.' });
    await refused;

    const reloaded = page();
    reloaded.start();
    deliver(reloaded, stateFrame());
    expect(commands()).toHaveLength(2);
  });

  it('keeps an order the world never answered, and asks about it again after a reload', async () => {
    const host = seated(page());
    const uncertain = host.act('found', { name: 'Ceres' });
    const sent = commands()[0];
    vi.advanceTimersByTime(60_000);
    expect((await uncertain).ok).toBe(false);

    const reloaded = page();
    reloaded.start();
    deliver(reloaded, stateFrame());
    await vi.advanceTimersByTimeAsync(0);

    const retry = commands()[commands().length - 1];
    expect(retry.order).toEqual(sent.order);
    expect(retry.action).toBe('found');
    expect(retry.args).toEqual({ name: 'Ceres' });
    expect(reloaded.recovering.value).toBe(true);
  });

  it('asks once more with the SAME order when the world is silent, and takes that answer (#888)', async () => {
    const host = seated(page());
    const pressed = host.act('found', { name: 'Ceres' });
    vi.advanceTimersByTime(20_000);

    const [first, again] = commands();
    expect(commands()).toHaveLength(2);
    expect(again.order).toEqual(first.order);
    expect(again.requestId).not.toBe(first.requestId);
    expect(host.acting.value).toBe(true);

    answer(host, { replayed: true });
    await expect(pressed).resolves.toEqual({ ok: true, replayed: true });
    expect(JSON.parse(storage.getItem(BOOK_KEY) ?? '[]')).toEqual([]);
  });

  it('asks again only once, then says what is true: a reload finds out (#888)', async () => {
    const host = seated(page());
    const pressed = host.act('found', {});
    vi.advanceTimersByTime(40_000);
    expect(commands()).toHaveLength(2);
    const outcome = await pressed;
    expect(outcome.ok).toBe(false);
    expect(outcome.message).toMatch(/found/);
    expect(outcome.message).toMatch(/reload/i);
    expect(host.acting.value).toBe(false);
    expect(JSON.parse(storage.getItem(BOOK_KEY) ?? '[]')).toHaveLength(1);
  });

  it('takes a late answer to the first send while the second is still waiting (#888)', async () => {
    const host = seated(page());
    const pressed = host.act('found', {});
    vi.advanceTimersByTime(20_000);
    const [first] = commands();
    deliver(host, { source: WORLD_HOST_SOURCE, type: 'world_response', requestId: first.requestId, ok: true });

    await expect(pressed).resolves.toEqual({ ok: true });
    expect(host.acting.value).toBe(false);
    expect(JSON.parse(storage.getItem(BOOK_KEY) ?? '[]')).toEqual([]);
  });

  it('does not promise a reload can check when this browser keeps no book (#888)', async () => {
    const host = seated(
      useWorldHost({ post: (message) => posted.push(message), orders: createOrderBook({ storage: null }) }),
    );
    const pressed = host.act('found', {});
    vi.advanceTimersByTime(40_000);
    const { message } = await pressed;
    expect(message).not.toMatch(/reload the page to check/i);
    expect(message).toMatch(/look at the world before pressing again/i);
  });

  it('strikes the order out when a reply arrives after the page stopped waiting (#888)', async () => {
    const host = seated(page());
    const pressed = host.act('found', {});
    vi.advanceTimersByTime(40_000);
    await pressed;

    const [first] = commands();
    deliver(host, { source: WORLD_HOST_SOURCE, type: 'world_response', requestId: first.requestId, ok: true });
    expect(JSON.parse(storage.getItem(BOOK_KEY) ?? '[]')).toEqual([]);

    const reloaded = page();
    reloaded.start();
    deliver(reloaded, stateFrame());
    await vi.advanceTimersByTimeAsync(0);
    expect(commands()).toHaveLength(2);
  });

  async function reloadedHoldingAnOrder() {
    seated(page()).act('found', {});
    vi.advanceTimersByTime(60_000);
    const before = commands().length;
    const reloaded = page();
    reloaded.start();
    deliver(reloaded, stateFrame());
    await vi.advanceTimersByTimeAsync(0);
    return { reloaded, before };
  }

  it('says what became of a recovered order, and stops recovering', async () => {
    const { reloaded } = await reloadedHoldingAnOrder();
    answer(reloaded, { ok: true, replayed: true });
    await vi.advanceTimersByTimeAsync(0);

    expect(reloaded.recovering.value).toBe(false);
    expect(reloaded.recoveryNotice.value).toContain('had already gone through');
  });

  it('asks once, not on every frame the world sends', async () => {
    const { reloaded, before } = await reloadedHoldingAnOrder();
    deliver(reloaded, stateFrame());
    deliver(reloaded, stateFrame());
    await vi.advanceTimersByTimeAsync(0);
    expect(commands().length).toBe(before + 1);
  });

  it('waits for a seat: a command needs one, so an unseated frame recovers nothing', async () => {
    seated(page()).act('found', {});
    vi.advanceTimersByTime(60_000);
    const before = commands().length;

    const reloaded = page();
    reloaded.start();
    deliver(reloaded, stateFrame({ phase: 'attaching', seat: null }));
    await vi.advanceTimersByTimeAsync(0);
    expect(commands().length).toBe(before);

    deliver(reloaded, stateFrame());
    await vi.advanceTimersByTimeAsync(0);
    expect(commands().length).toBe(before + 1);
  });

  it('gives up on an order nothing can answer, rather than asking forever', async () => {
    const { reloaded } = await reloadedHoldingAnOrder();
    answer(reloaded, {
      ok: false,
      code: 'order-outcome-unknown',
      message: 'This world can no longer say whether that order went through.',
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(reloaded.recoveryNotice.value).toContain('can no longer say');

    const third = page();
    const before = commands().length;
    third.start();
    deliver(third, stateFrame());
    await vi.advanceTimersByTimeAsync(0);
    expect(commands().length).toBe(before);
  });

  it("does not re-send another seat's order after a reload seated elsewhere (#889)", async () => {
    seated(page()).act('found', {});
    vi.advanceTimersByTime(60_000);
    const before = commands().length;

    const elsewhere = page();
    elsewhere.start();
    deliver(elsewhere, stateFrame({ seat: 5 }));
    await vi.advanceTimersByTimeAsync(0);
    expect(commands()).toHaveLength(before);

    const back = page();
    deliver(back, stateFrame());
    await vi.advanceTimersByTimeAsync(0);
    expect(commands()).toHaveLength(before + 1);
  });

  it('opens no order before the page is seated, and says why (#889)', async () => {
    const outcome = await page().act('found', {});
    expect(outcome.ok).toBe(false);
    expect(outcome.message).toMatch(/seat/);
    expect(commands()).toHaveLength(0);
    expect(JSON.parse(storage.getItem(BOOK_KEY) ?? '[]')).toEqual([]);
  });

  it('reports a browser that cannot keep a book, rather than implying recovery it cannot do', () => {
    const blind = useWorldHost({ post: () => {}, orders: createOrderBook({ storage: null }) });
    expect(blind.ordersDurable).toBe(false);
    expect(page().ordersDurable).toBe(true);
  });
});

describe('useWorldHost — quoting a draft (#248)', () => {
  const { posted, make } = questionPage();

  it('sends the whole draft and resolves with the lines that came back', async () => {
    const host = make();
    const answer = host.quoteDraft('boost', { resource: 'storage', weeks: 2 });

    expect(posted).toEqual([
      {
        source: WORLD_UI_SOURCE,
        type: 'world_quote',
        requestId: 'wq-1',
        action: 'boost',
        args: { resource: 'storage', weeks: 2 },
      },
    ]);

    deliver(host, {
      source: WORLD_HOST_SOURCE,
      type: 'world_quote_result',
      requestId: 'wq-1',
      ok: true,
      quote: ['10 Essentia', 'storage boosted until 2026-09-28'],
    });
    await expect(answer).resolves.toEqual({
      ok: true,
      quote: ['10 Essentia', 'storage boosted until 2026-09-28'],
    });
  });

  itIsAQuestion({
    what: 'quote',
    posted,
    make,
    ask: (host) => host.quoteDraft('boost', { weeks: 2 }),
    answers: 'world_quote_result',
    requestId: 'wq-1',
  });
});
