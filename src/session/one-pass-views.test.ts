import { describe, it, expect } from 'vitest';
import {
  Game,
  Player,
  Space,
  Card,
  Action,
  loop,
  eachPlayer,
  actionStep,
  actionTempState,
  enumerateLegalMoves,
  toPublicFlowState,
  type ElementJSON,
  type GameOptions,
} from '../engine/index.js';
import { GameRunner } from '../runtime/runner.js';
import { buildViews } from './stateless-ops.js';
import { PickHandler } from './pick-handler.js';
import { buildPlayerState } from './utils.js';


class RankCard extends Card<HiddenCardGame> {
  rank = 0;
}

class Table extends Space<HiddenCardGame> {
  static serializations = 0;
  static override seatAttributes = { glance: (_table: Table, seat: number | null) => `seat ${seat ?? 'none'}` };

  override toJSON(): ElementJSON {
    Table.serializations += 1;
    return super.toJSON();
  }
}

class CardPlayer extends Player<HiddenCardGame, CardPlayer> {
  static override visibleAttributes = ['score'];
  score = 0;
  hunch = 'none';
}

// The hidden-information shapes of the catalogue's card games: a counted deck, owned hands, a hidden crib, a peek.
class HiddenCardGame extends Game<HiddenCardGame, CardPlayer> {
  static override PlayerClass = CardPlayer;

  constructor(options: GameOptions) {
    super(options);
    this.registerElements([RankCard, Table]);
    const table = this.create(Table, 'table');
    const deck = table.create(Space, 'deck');
    deck.contentsCountOnly();
    for (let rank = 1; rank <= 24; rank += 1) deck.create(RankCard, `card-${rank}`, { rank });
    deck.shuffle();
    const crib = table.create(Space, 'crib');
    crib.contentsHidden();
    crib.addZoneVisibleTo(1);
    table.create(Space, 'discards');
    for (const player of this.players) {
      const hand = this.create(Space, `hand-${player.seat}`);
      hand.player = player;
      hand.contentsVisibleToOwner();
      for (let i = 0; i < 3; i += 1) deck.first(RankCard)!.putInto(hand);
    }

    const handOf = (player: Player) => this.first(Space, `hand-${player.seat}`)!;
    this.registerActions(
      Action.create<HiddenCardGame>('draw')
        .condition({ 'the deck has a card': () => deck.first(RankCard) !== undefined })
        .execute((_args, ctx) => {
          const card = deck.first(RankCard)!;
          card.putInto(handOf(ctx.player));
          this.animateTo(ctx.player, 'drew', { card });
          this.messageTo(ctx.player, 'You drew {{card}}', { card });
          return { success: true };
        }),
      Action.create<HiddenCardGame>('discard')
        .chooseElement<'card', RankCard>('card', { elements: (ctx) => [...handOf(ctx.player).all(RankCard)] })
        .chooseFrom('pile', { choices: () => ['crib', 'discards'] })
        .execute(({ card, pile }, ctx) => {
          card.putInto(pile === 'crib' ? crib : table.first(Space, 'discards')!);
          (ctx.player as CardPlayer).score += card.rank;
          (ctx.player as CardPlayer).hunch = `kept ${handOf(ctx.player).all(RankCard).length}`;
          this.message('{{player}} discarded', { player: ctx.player });
          return { success: true };
        }),
      Action.create<HiddenCardGame>('peek')
        .condition({ 'the deck has a card': () => deck.first(RankCard) !== undefined })
        .chooseFrom('look', {
          choices: (ctx) => {
            actionTempState(ctx, 'peek').set('seen', deck.first(RankCard)?.rank ?? 0);
            return ['look'];
          },
        })
        .execute((_args, ctx) => {
          deck.first(RankCard)!.addVisibleTo(ctx.player);
          return { success: true };
        }),
    );
    this.setFlow({
      root: loop({
        while: () => true,
        maxIterations: 40,
        do: eachPlayer({ do: actionStep({ actions: ['draw', 'discard', 'peek'] }) }),
      }),
    });
  }
}

class RewritingCardGame extends HiddenCardGame {
  static override playerView = (state: ElementJSON, seat: number | null): ElementJSON => {
    state.attributes = { ...state.attributes, lookedAt: seat };
    return state;
  };
}

const GAMES = { 'hidden cards': HiddenCardGame, 'hidden cards with a playerView hook': RewritingCardGame };

function started(GameClass: typeof HiddenCardGame, playerCount: number): GameRunner<HiddenCardGame> {
  const runner = new GameRunner({ GameClass, gameType: 'hidden-cards', gameOptions: { playerCount, seed: `cards-${playerCount}` } });
  runner.start();
  return runner;
}

// Every view as a host published it before #2030: one seat at a time, each over its own serialization.
function viewsSeatBySeat(runner: GameRunner, playerCount: number) {
  const flowState = runner.getFlowState();
  const picks = new PickHandler(runner);
  const playerViews = Array.from({ length: playerCount }, (_, i) => {
    const state = buildPlayerState(runner, i + 1, { includeActionMetadata: true });
    picks.answerOpeningPicks(i + 1, state.actionMetadata);
    return { flowState: toPublicFlowState(flowState, i + 1), state };
  });
  const spectatorView = { flowState: toPublicFlowState(flowState, 0), state: buildPlayerState(runner, 0, { includeActionMetadata: false }) };
  return { playerViews, spectatorView };
}

function playOneMove(runner: GameRunner, turn: number): boolean {
  const seat = runner.game.players.map((player) => player.seat).find((s) => enumerateLegalMoves(runner.game, s).length > 0);
  if (seat === undefined) return false;
  const moves = enumerateLegalMoves(runner.game, seat);
  const move = moves[(turn * 7) % moves.length]!;
  expect(runner.performAction(move.action, seat, move.args).success, `${move.action} by seat ${seat}`).toBe(true);
  return true;
}

describe('every view of an op comes from one serialization of the tree (#2030)', () => {
  describe.each(Object.entries(GAMES))('%s', (_name, GameClass) => {
    it.each([2, 3, 4])('gives each of %i seats and the spectator, byte for byte, what building them one at a time gives', (playerCount) => {
      const runner = started(GameClass, playerCount);
      let compared = 0;
      for (let turn = 0; turn < 30; turn += 1) {
        runner.getSnapshot();
        expect(JSON.stringify(buildViews(runner, playerCount)), `after ${turn} moves`).toBe(
          JSON.stringify(viewsSeatBySeat(runner, playerCount)),
        );
        compared += 1;
        if (!playOneMove(runner, turn)) break;
      }
      expect(compared, 'the game kept offering moves').toBe(30);
    });
  });

  it.each([2, 4])('serializes the tree once for %i seats and the spectator', (playerCount) => {
    const runner = started(HiddenCardGame, playerCount);
    playOneMove(runner, 0);
    Table.serializations = 0;

    buildViews(runner, playerCount);

    expect(Table.serializations).toBe(1);
  });
});
