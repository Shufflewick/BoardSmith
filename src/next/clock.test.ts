import { describe, expect, it } from 'vitest';
import { defineSchema, rulesFor, value, wakes } from './index.js';
import { world } from './testing.js';

const schema = defineSchema({ ticks: value<number[]>(), note: value<string>() });
type Tick = { readonly every: number };
const tickArgs = (stored: unknown): Tick => {
  const every = (stored as { every?: unknown } | null)?.every;
  if (typeof every !== 'number') throw new Error(`A tick names how often it comes, in ms; this one gives ${JSON.stringify(stored)}.`);
  return { every };
};
const rules = rulesFor(schema, { wakes: wakes<{ tick: Tick }>() });

const tick = rules.wake({
  args: tickArgs,
  apply: ({ draft, args, now, wake }) => {
    draft.ticks = [...draft.ticks, now];
    wake('tick', { at: now + args.every, move: 'tick', args });
  },
});

let runs = 0;
const asking = (name: string, ask: (now: number, wake: (key: string, options: { at: number; move: 'tick'; args: Tick }) => void) => void) =>
  rules.move({ label: name, who: () => [1] }).apply(({ now, wake }) => ask(now, wake));

const clock = rules.world({
  name: 'Clock',
  seats: 1,
  setup: () => ({ ticks: [], note: '' }),
  moves: {
    start: asking('Start', (now, wake) => wake('tick', { at: now + 1000, move: 'tick', args: { every: 1000 } })),
    atNow: asking('At now', (now, wake) => wake('tick', { at: now, move: 'tick', args: { every: 1 } })),
    infinite: asking('Never', (_, wake) => wake('tick', { at: Infinity, move: 'tick', args: { every: 1 } })),
    longKey: asking('Long key', (now, wake) => wake('k'.repeat(513), { at: now + 1, move: 'tick', args: { every: 1 } })),
    bigArgs: asking('Big args', (now, wake) => wake('big', { at: now + 1, move: 'tick', args: { every: 1, pad: 'x'.repeat(4096) } as Tick })),
    many: asking('Many', (now, wake) => {
      for (let i = 0; i < 33; i += 1) wake(`w${i}`, { at: now + 1, move: 'tick', args: { every: 1 } });
    }),
    unreadable: asking('Unreadable', (now, wake) => wake('tick', { at: now + 10, move: 'tick', args: { every: 'often' } as unknown as Tick })),
    // Rules must not remember anything outside the state; this one counts its runs.
    impure: asking('Impure', (now, wake) => wake(`k${(runs += 1)}`, { at: now + 1, move: 'tick', args: { every: 1 } })),
    stray: asking('Stray', (now, wake) => wake('stray', { at: now + 1, move: 'chime' as 'tick', args: { every: 1 } })),
  },
  after: (draft, { now }) => {
    draft.note = now === undefined ? 'set up' : `after ran at ${now}`;
  },
  wakes: { tick },
});

describe('a world clock', () => {
  it('runs a wake that sets its own key again once for each time it falls due', () => {
    const ticking = world(clock);
    ticking.play(1, 'start');
    expect(ticking.advance(3500).map(({ now }) => now)).toEqual([1000, 2000, 3000]);
    expect(ticking.partitions['ticks']).toEqual([1000, 2000, 3000]);
    expect(ticking.wakes).toEqual([{ key: 'tick', at: 4000, move: 'tick', args: { every: 1000 } }]);
  });

  it("gives after the move's time, or the wake's, and none after setup", () => {
    const ticking = world(clock);
    expect(ticking.partitions['note']).toBe('set up');
    ticking.advance(250);
    ticking.play(1, 'start');
    expect(ticking.partitions['note']).toBe('after ran at 250');
    ticking.advance(1000);
    expect(ticking.partitions['note']).toBe('after ran at 1250');
  });

  it('refuses a wake set for now or earlier, or for no finite time', () => {
    const ticking = world(clock);
    ticking.advance(100);
    expect(ticking.refusal(1, 'atNow')).toBe('The wake tick is set for 100, which is not later than now (100). Set it for a later time, such as now + 1000 for a second from now.');
    expect(ticking.refusal(1, 'infinite')).toBe('The wake tick is set for Infinity, which is not a time. Set it for a finite time later than now, such as now + 1000.');
  });

  it('refuses a move over each limit, naming it', () => {
    const ticking = world(clock);
    expect(ticking.refusal(1, 'longKey')).toBe(`The wake key ${'k'.repeat(16)}... is 513 bytes long, and a wake key may be at most 512.`);
    expect(ticking.refusal(1, 'bigArgs')).toMatch(/^The wake big's args are 41\d\d bytes of JSON, and a wake's args may be at most 4096\.$/);
    expect(ticking.refusal(1, 'many')).toBe('This move sets 33 wakes, and one move may set at most 32.');
  });

  it('leaves the clock and the wakes as they were when a wake is refused', () => {
    const ticking = world(clock);
    ticking.play(1, 'unreadable');
    expect(() => ticking.advance(100)).toThrow('The wake tick was refused, so the clock stands at 0, before it: The wake tick\'s stored args do not fit tick: A tick names how often it comes, in ms; this one gives {"every":"often"}.');
    expect(ticking.now).toBe(0);
    expect(ticking.wakes).toEqual([{ key: 'tick', at: 10, move: 'tick', args: { every: 'often' } }]);
  });

  it('catches a move that sets different wakes each time it runs from the same state', () => {
    expect(() => world(clock).play(1, 'impure')).toThrow('gave a different result when run twice from the same state');
  });

  it('throws on a wake naming a move the world does not declare, as the author\'s mistake', () => {
    expect(() => world(clock).play(1, 'stray')).toThrow('The wake stray names chime, which is not one of Clock\'s wakes. Name one of: tick.');
  });
});

describe('the types of a world clock', () => {
  it('lets wake name only a declared wake move, with its args', () => {
    rules.move({ label: 'Typed', who: () => [1] }).apply(({ now, wake }) => {
      // @ts-expect-error chime is not a declared wake move
      wake('a', { at: now + 1, move: 'chime', args: { every: 1 } });
      // @ts-expect-error tick's args are a Tick
      wake('a', { at: now + 1, move: 'tick', args: { seat: 1 } });
    });
    expect(true).toBe(true);
  });

  it('gives no time to who, when or picks', () => {
    rules
      .move({
        label: 'Untimed',
        who: () => [1],
        // @ts-expect-error availability never reads the clock
        when: ({ now }) => (now > 0 ? true : 'not yet'),
      })
      // @ts-expect-error nor do picks
      .number('n', ({ now }) => ({ min: 0, max: now }))
      .apply(() => {});
    expect(true).toBe(true);
  });

  it('gives a table game no clock and no wakes', () => {
    const table = rulesFor(schema);
    // @ts-expect-error a table game's move has no time
    table.move({ label: 'Untimed', who: () => [1] }).apply(({ now }) => now);
    // @ts-expect-error a table game declares no wakes
    table.game({ name: 'Table', players: { min: 1, max: 1 }, setup: () => ({ ticks: [], note: '' }), moves: {}, wakes: {} });
    // @ts-expect-error rules declared with wakes are a world's, not a table game's
    rules.game({ name: 'Table', players: { min: 1, max: 1 }, setup: () => ({ ticks: [], note: '' }), moves: {} });
    expect(true).toBe(true);
  });

  it('makes a world declare every wake move it named, with its parser', () => {
    // @ts-expect-error the world names no tick
    rules.world({ name: 'Missing', seats: 1, setup: () => ({ ticks: [], note: '' }), moves: {}, wakes: {} });
    const wrong = rules.wake({ args: () => ({ seat: 1 }), apply: () => {} });
    // @ts-expect-error tick's parser must give a Tick
    rules.world({ name: 'Wrong', seats: 1, setup: () => ({ ticks: [], note: '' }), moves: {}, wakes: { tick: wrong } });
    expect(true).toBe(true);
  });
});
