// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { ref, type Ref } from 'vue';
import type { VueWrapper } from '@vue/test-utils';
import { Game, Player, Piece, Space, Card, Action, actionStep, type GameOptions } from '../../engine/index.js';
import type { PlayerGameState } from '../../session/types.js';
import { createBoardInteraction } from './useBoardInteraction.js';
import { mountTableWiring, settle, startTable } from './table-wiring.test-helper.js';

// Far more than a state push carries, so opening `recite` asks the server.
const LONG_POEM = Array.from({ length: 1000 }, (_, i) => `line ${i} of a poem far too long to send with every turn`);
// So many rows that no state push could carry them, so a push never formats them.
const NAMES = Array.from({ length: 5000 }, (_, i) => i);
let namesShown = 0;

class Pawn extends Piece<TripGame> {}
class Room extends Space<TripGame> {}
class Secret extends Card<TripGame> {}

class TripGame extends Game<TripGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    const rooms = ['bridge', 'engine', 'hold'].map((name) => this.create(Room, name));
    rooms[0]!.create(Pawn, 'pawn');
    const deck = this.create(Space, 'deck');
    deck.contentsHidden();
    deck.create(Secret, 'one');
    deck.create(Secret, 'two');
    const done = () => ({ success: true });

    this.registerAction(Action.create('move').chooseElement('room', { elements: () => rooms.slice(1) }).execute(done));
    this.registerAction(Action.create('rest').chooseElement('room', { elements: () => rooms }).execute(done));
    this.registerAction(Action.create('draw').chooseElement('card', { elements: () => deck.all(Secret) }).execute(done));
    this.registerAction(Action.create('call').chooseFrom('side', { choices: () => ['heads', 'tails'] }).execute(done));
    this.registerAction(Action.create('shout').disabled(() => 'Not in the library.').chooseFrom('word', { choices: () => ['hush'] }).execute(done));
    this.registerAction(Action.create('point').chooseFrom('at', { choices: () => ['sky'], boardRefs: () => { throw new Error('no board'); } }).execute(done));
    this.registerAction(Action.create('chant').chooseFrom('name', { choices: () => NAMES, display: (n) => { namesShown++; return `name ${n}`; } }).execute(done));
    this.registerAction(Action.create('recite').chooseFrom('line', { choices: () => LONG_POEM }).execute(done));
    this.setFlow({
      root: actionStep({ actions: ['move', 'rest', 'draw', 'call', 'shout', 'point', 'chant', 'recite'], player: (ctx) => ctx.game.getPlayer(1)!, repeatUntil: () => false, maxMoves: 20 }),
    });
  }
}

const mounted: VueWrapper[] = [];
afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount();
});

async function mountTable() {
  const session = await startTable(TripGame, 'bs1615');
  const seatState = ref(session.playerState(1)) as Ref<PlayerGameState>;
  const send = vi.spyOn(session, 'send');
  const { wiring, wrapper } = mountTableWiring({
    session: () => session, seat: 1, seatState, boardInteraction: createBoardInteraction(), autoEndTurn: false,
  });
  mounted.push(wrapper);
  await settle();
  const asked = () => send.mock.calls.filter(([, op]) => op.type === 'resolveChoices').map(([, op]) => (op as { actionName: string }).actionName);
  return { session, seatState, wiring, asked };
}

describe('round trips per pick (#1615)', () => {
  it('asks, when a state lands, only for the opening pick the state could not carry', async () => {
    const { session, seatState, asked } = await mountTable();
    expect(asked()).toEqual(['draw']);
    const rooms = session.readGame().all(Room);
    await session.send(1, { type: 'action', actionName: 'rest', player: 1, args: { room: rooms[1]!.id } });
    seatState.value = session.playerState(1);
    await settle();
    expect(asked()).toEqual(['draw', 'draw']);
  });

  it('carries an opening pick over cards the seat sees, and leaves one over hidden cards to the server', async () => {
    const { seatState } = await mountTable();
    const first = (action: string) => seatState.value.actionMetadata![action]!.selections[0]!;
    expect(first('move').validElements?.map((e) => e.display)).toEqual(['engine', 'hold']);
    expect(first('rest').validElements).toHaveLength(3);
    expect(first('draw').validElements).toBeUndefined();
  });

  it('opens an action whose opening pick the state carries with no request', async () => {
    const { wiring, asked } = await mountTable();
    const before = asked().length;
    await wiring.controller.start('move');
    await settle();
    expect(wiring.controller.validElements.value.map((e) => e.display)).toEqual(['engine', 'hold']);
    expect(asked().slice(before)).toEqual([]);
  });

  it('opens an action whose opening choice pick the state carries with no request', async () => {
    const { wiring, asked } = await mountTable();
    const before = asked().length;
    await wiring.controller.start('call');
    await settle();
    expect(wiring.controller.currentChoices.value.map((c) => c.display)).toEqual(['heads', 'tails']);
    expect(asked().slice(before)).toEqual([]);
  });

  it('carries nothing for an action the seat cannot open', async () => {
    const { seatState } = await mountTable();
    expect(seatState.value.disabledActions?.shout).toBe('Not in the library.');
    expect(seatState.value.actionMetadata!.shout!.selections[0]!.choices).toBeUndefined();
  });

  it('leaves an opening pick too big to carry to the server, which answers it when the action opens', async () => {
    const { seatState, wiring, asked } = await mountTable();
    expect(seatState.value.actionMetadata!.recite!.selections[0]!.choices).toBeUndefined();
    const before = asked().length;
    await wiring.controller.start('recite');
    await settle();
    expect(wiring.controller.currentChoices.value).toHaveLength(LONG_POEM.length);
    expect(asked().slice(before)).toEqual(['recite']);
  });

  it('never formats an opening list with more rows than a state push could carry', async () => {
    namesShown = 0;
    const { seatState } = await mountTable();
    expect(seatState.value.actionMetadata!.chant!.selections[0]!.choices).toBeUndefined();
    expect(namesShown).toBe(0);
  });

  it('leaves an opening pick whose answer warns to the server, so the warning reaches the seat', async () => {
    const { seatState } = await mountTable();
    expect(seatState.value.actionMetadata!.point!.selections[0]!.choices).toBeUndefined();
  });

  it('asks the server for an opening pick over hidden cards when the action opens', async () => {
    const { wiring, asked } = await mountTable();
    const before = asked().length;
    await wiring.controller.start('draw');
    await settle();
    expect(wiring.controller.validElements.value).toHaveLength(2);
    expect(asked().slice(before)).toEqual(['draw']);
  });

  it('lets the board start every action, from the state where it carries the candidates and from the server where not', async () => {
    const { wiring } = await mountTable();
    const started = wiring.controller.startCandidates.value;
    expect([...started.keys()]).toEqual(['move', 'rest', 'draw']);
    expect(started.get('draw')!.elements).toHaveLength(2);
  });
});
