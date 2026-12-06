import { describe, it, expectTypeOf } from 'vitest';
import type { ComputedRef } from 'vue';
import type { Game, ElementJSON, RestoreOnlyRootField, SeatViewJSON } from '../engine/index.js';
import type { PlayerStateView } from '../engine/utils/index.js';
import type { PlayerGameState } from '../session/index.js';
import type { SeatProjection, WorldSeatView } from '../testing/index.js';
import type { GameRootView, GameViewElement } from './types.js';
// Type imports are erased; these link the test to the files for verify's related-tests check.
import './types.js';
import type { useTableSeat } from './composables/useTableSeat.js';

type GameRootJSON = ReturnType<Game['toJSON']>;

// Boards read animation events through useAnimationEvents; declaring it here would give them a second source.
type AnimationEventsRootField = 'animationEvents';

type BoardRootFields<Root> = Exclude<keyof Root, keyof ElementJSON | RestoreOnlyRootField | AnimationEventsRootField>;

describe('GameRootView and Game.toJSON (#615)', () => {
  it('accepts the root the engine writes', () => {
    expectTypeOf<GameRootJSON>().toMatchTypeOf<GameRootView>();
  });

  it('names every root field the engine writes', () => {
    expectTypeOf<BoardRootFields<GameRootJSON>>().toEqualTypeOf<Exclude<keyof GameRootView, keyof GameViewElement>>();
  });

  it('goes red when the engine renames a root field', () => {
    type Renamed = Omit<GameRootJSON, 'isFinished'> & { finished: boolean };
    // @ts-expect-error -- `isFinished` is gone, so the engine's root is no longer a GameRootView.
    expectTypeOf<Renamed>().toMatchTypeOf<GameRootView>();
  });

  it('goes red when the engine adds a root field GameRootView does not name', () => {
    type Added = GameRootJSON & { round: number };
    // @ts-expect-error -- `round` is a root field GameRootView does not declare.
    expectTypeOf<BoardRootFields<Added>>().toEqualTypeOf<Exclude<keyof GameRootView, keyof GameViewElement>>();
  });

  it('is what every path to a board carries: the seat view toJSONForPlayer writes', () => {
    expectTypeOf<ReturnType<Game['toJSONForPlayer']>>().toEqualTypeOf<SeatViewJSON>();
    expectTypeOf<ReturnType<Game['toJSONForPlayers']>>().toEqualTypeOf<SeatViewJSON[]>();
    expectTypeOf<PlayerStateView['state']>().toEqualTypeOf<SeatViewJSON>();
    expectTypeOf<PlayerGameState['view']>().toEqualTypeOf<SeatViewJSON>();
    expectTypeOf<SeatProjection['state']>().toEqualTypeOf<SeatViewJSON>();
    expectTypeOf<WorldSeatView['state']>().toEqualTypeOf<SeatViewJSON>();
  });

  it('is the table seat gameView type', () => {
    expectTypeOf<Parameters<typeof useTableSeat>[0]['gameView']>().toEqualTypeOf<
      ComputedRef<GameRootView | null>
    >();
  });
});

describe("a seat's view and the root (#671)", () => {
  it('names the restore-only fields redaction removes', () => {
    expectTypeOf<RestoreOnlyRootField>().toEqualTypeOf<'animationEventSeq' | 'animationSeqBySeat' | 'messagesEvicted' | 'messagesEvictedPublic' | 'messagesEvictedTo' | 'messagesShownFrom' | 'pile' | 'pileOrder'>();
  });

  it('is the root less exactly the restore-only fields', () => {
    expectTypeOf<keyof SeatViewJSON>().toEqualTypeOf<Exclude<keyof GameRootJSON, RestoreOnlyRootField>>();
    expectTypeOf<SeatViewJSON>().toMatchTypeOf<GameRootView>();
  });

  it('has no restore-only field to read', () => {
    expectTypeOf<SeatViewJSON>().not.toHaveProperty('messagesEvicted');
    expectTypeOf<SeatViewJSON>().not.toHaveProperty('messagesEvictedPublic');
    expectTypeOf<SeatViewJSON>().not.toHaveProperty('messagesEvictedTo');
    expectTypeOf<SeatViewJSON>().not.toHaveProperty('messagesShownFrom');
    expectTypeOf<SeatViewJSON>().not.toHaveProperty('animationEventSeq');
    expectTypeOf<SeatViewJSON>().not.toHaveProperty('animationSeqBySeat');
    expectTypeOf<SeatViewJSON>().not.toHaveProperty('pile');
  });

  it('restores: a seat view is a root loadSerializedState accepts', () => {
    expectTypeOf<SeatViewJSON>().toMatchTypeOf<Parameters<Game['loadSerializedState']>[0]>();
  });
});
