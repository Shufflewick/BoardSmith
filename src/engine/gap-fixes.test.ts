import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  Game,
  Player,
  Action,
  actionStep,
  simultaneousActionStep,
  enumerateLegalMoves,
  GAME_ROOT_FIELD_AUDIENCE,
  isEngineRootField,
  type GameOptions,
} from './index.js';
import * as engine from './index.js';
import { _clearShownWarnings } from '../utils/dev.js';
import * as ui from '../ui/index.js';

class RoundGame extends Game<RoundGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerActions(
      Action.create('bid').prompt('Bid').chooseFrom('amount', { choices: [1, 2, 3] }).execute(() => {}),
      Action.create('pass').prompt('Pass').execute(() => {}),
    );
    this.setFlow(
      { root: simultaneousActionStep({ name: 'round', actions: ['bid', 'pass'] }) }
    );
  }
}

function started(): RoundGame {
  const game = new RoundGame({ playerCount: 2, playerNames: ['A', 'B'], seed: 'gap' });
  game.startFlow();
  return game;
}

afterEach(() => {
  _clearShownWarnings();
});

describe('the unreachable-action check counts simultaneousActionStep (#24)', () => {
  it('says nothing about an action only a simultaneous step offers', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    started();
    const unreachable = warn.mock.calls
      .map((call) => String(call[0]))
      .filter((message) => /registered but referenced by no/.test(message));
    expect(unreachable).toEqual([]);
    warn.mockRestore();
  });

  it('still warns about an action no step offers at all', () => {
    class OrphanGame extends Game<OrphanGame, Player> {
      constructor(options: GameOptions) {
        super(options);
        this.registerActions(
          Action.create('used').prompt('Used').execute(() => {}),
          Action.create('orphan').prompt('Orphan').execute(() => {}),
        );
        this.setFlow({ root: actionStep({ actions: ['used'] }) });
      }
    }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    new OrphanGame({ playerCount: 2, seed: 'gap' }).startFlow();
    const messages = warn.mock.calls.map((call) => String(call[0])).join('\n');
    expect(messages).toMatch(/'orphan' is registered but referenced by no/);
    expect(messages).not.toMatch(/'used' is registered/);
    warn.mockRestore();
  });
});

describe('enumerateLegalMoves fails loudly on a bad seat (#26)', () => {
  it('enumerates the moves a real seat has', () => {
    const moves = enumerateLegalMoves(started(), 1);
    expect(moves.length).toBeGreaterThan(0);
    expect(moves.map((m) => m.action)).toContain('bid');
  });

  it('throws for a seat that does not exist, rather than returning zero moves', () => {
    expect(() => enumerateLegalMoves(started(), 99)).toThrow(/seat 99/);
    expect(() => enumerateLegalMoves(started(), 0)).toThrow(/1-indexed/);
  });

  it('throws when handed a Player object instead of a seat number', () => {
    const game = started();
    const player = game.getPlayer(1)!;
    expect(() => enumerateLegalMoves(game, player as unknown as number)).toThrow(/seat number/i);
  });

  it('throws when the game has no flow state to enumerate from', () => {
    const notStarted = new RoundGame({ playerCount: 2, seed: 'gap' });
    expect(() => enumerateLegalMoves(notStarted, 1)).toThrow(/flow/i);
  });
});

describe('the root-field audience table is reachable from outside (#32)', () => {
  it('exports the audience of each engine-owned root field', () => {
    expect(GAME_ROOT_FIELD_AUDIENCE).toBeDefined();
  });

  it('exports no second copy of the table\'s self-serialized rows (#1703)', () => {
    expect(Object.keys(engine)).not.toContain('GAME_SELF_SERIALIZED_FIELDS');
  });

  it('answers the question a game actually asks: is this field mine to redact?', () => {
    expect(isEngineRootField('tutorialProgress')).toBe(true);
    expect(isEngineRootField('messages')).toBe(true);
    expect(isEngineRootField('name')).toBe(true);
    expect(isEngineRootField('mapSeed')).toBe(false);
  });
});

describe('a game wires a table\'s actions through one public function (#30, #378)', () => {
  it('exports useTableActionWiring from boardsmith/ui alongside the pieces it pairs with', () => {
    // Statically imported, as src/ui/utils/color.test.ts explains (ShufflewickPub #385).
    expect(ui.useTableActionWiring).toBeTypeOf('function');
    expect(ui.createBoardInteraction).toBeTypeOf('function');
    expect(ui.provideBoardInteraction).toBeTypeOf('function');
  });

  it('does not export the bridge itself, whose options track engine internals (#378)', () => {
    expect('useBoardActionBridge' in ui).toBe(false);
  });
});
