// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ref, type Ref } from 'vue';
import type { VueWrapper } from '@vue/test-utils';
import type { HeadlessSession } from '../../testing/headless-session.js';
import type { PlayerGameState } from '../../session/types.js';
import { MoveGame } from '../../session/move-game.test-helper.js';
import { createBoardInteraction, type BoardInteraction } from './useBoardInteraction.js';
import type { TableActionWiring } from './useTableActionWiring.js';
import { mountTableWiring, settle, startTable } from './table-wiring.test-helper.js';

// Links the files this test reads by path, so `--changed` runs it when one alone changes; nothing loads (#1418).
import.meta.glob(['../components/GameShell.vue', './useTableSeat.ts']);

const SEAT = 1;

interface Table {
  session: HeadlessSession<MoveGame>;
  seatState: Ref<PlayerGameState>;
  board: BoardInteraction;
  wiring: TableActionWiring;
  broadcast: () => void;
  newGame: (seed: string) => Promise<void>;
  game: () => MoveGame;
  moveTo: (room: string) => Promise<void>;
  offered: () => number[];
}

type Delivery = 'reply-first' | 'state-first';

const mounted: VueWrapper[] = [];
afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount();
});

async function mountTable(delivery: Delivery = 'reply-first'): Promise<Table> {
  let session = await startTable(MoveGame, 'bs378');
  const seatState = ref(session.playerState(SEAT)) as Ref<PlayerGameState>;
  const board = createBoardInteraction();
  const { wiring, wrapper } = mountTableWiring({
    session: () => session,
    seat: SEAT,
    seatState,
    boardInteraction: board,
    autoEndTurn: true,
    afterPerform: () => {
      if (delivery === 'state-first') seatState.value = session.playerState(SEAT);
    },
  });
  mounted.push(wrapper);

  return {
    get session() { return session; },
    seatState,
    board,
    wiring,
    broadcast: () => { seatState.value = session.playerState(SEAT); },
    newGame: async (seed) => {
      session = await startTable(MoveGame, seed);
      seatState.value = session.playerState(SEAT);
    },
    game: () => session.readGame(),
    moveTo: async (room) => {
      board.triggerElementSelect({ id: session.readGame().roomIds(room)[0] });
      await settle();
      if (delivery === 'reply-first') {
        seatState.value = session.playerState(SEAT);
        await settle();
      }
    },
    offered: () => board.validElements.map((t) => t.id).sort((a, b) => a - b),
  };
}

function expectOfferedFromTheStart(table: Table): void {
  expect(table.game().pawnRoom()).toBe('bridge');
  expect(table.offered()).toEqual(table.game().roomIds('engine', 'hold'));
}

describe('useTableActionWiring drives the board from the seat state alone (#378)', () => {
  it('opens the pick on the board and a board click completes the move', async () => {
    const table = await mountTable();
    await settle();

    expect(table.wiring.controller.currentAction.value).toBe('move');
    expect(table.offered()).toEqual(table.game().roomIds('engine', 'hold'));

    await table.moveTo('hold');

    expect(table.game().pawnRoom()).toBe('hold');
    expect(table.offered()).toEqual(table.game().roomIds('bridge', 'engine'));
  });

  for (const delivery of ['reply-first', 'state-first'] as const) {
    it(`reopens the sole action for the next move whichever lands first: ${delivery} (#384)`, async () => {
      const table = await mountTable(delivery);
      await settle();

      await table.moveTo('hold');
      expect(table.game().pawnRoom()).toBe('hold');
      expect(table.wiring.controller.currentAction.value).toBe('move');
      expect(table.offered()).toEqual(table.game().roomIds('bridge', 'engine'));

      await table.moveTo('engine');
      expect(table.game().pawnRoom()).toBe('engine');
      expect(table.offered()).toEqual(table.game().roomIds('bridge', 'hold'));
    });
  }

  it('re-deals the open pick after an undo, with no restoreEpoch passed by the caller', async () => {
    const table = await mountTable();
    await settle();
    await table.moveTo('engine');
    expect(table.offered()).toEqual(table.game().roomIds('bridge', 'hold'));

    const undo = await table.session.send(SEAT, { type: 'undo', player: SEAT });
    expect(undo.success).toBe(true);
    table.broadcast();
    await settle();

    expectOfferedFromTheStart(table);
  });

  it('re-deals the open pick after a new game, with no gameInstanceId passed by the caller', async () => {
    const table = await mountTable();
    await settle();
    // Element ids are the same in both games (same setup), so only the position tells them apart.
    await table.moveTo('engine');

    await table.newGame('bs378-second');
    await settle();

    expectOfferedFromTheStart(table);
  });

  it('refuses a disabled action on the board, reading the reason from the seat state', async () => {
    const table = await mountTable();
    await table.session.arrange((game) => {
      game.tired = true;
    });
    table.broadcast();
    await settle();

    expect(table.wiring.disabledActions.value).toEqual({ move: 'The crew is resting' });
    expect(table.wiring.controller.currentAction.value).toBeNull();
    expect(table.offered()).toEqual([]);
  });

  it('hands back the action metadata it read, so a panel is fed the same record', async () => {
    const table = await mountTable();
    await settle();
    expect(Object.keys(table.wiring.actionMetadata.value)).toEqual(['move']);
    expect(table.wiring.actionMetadata.value).toEqual(table.seatState.value.actionMetadata);
  });
});

describe('GameShell wires its actions through the same function (#378)', () => {
  const shell = readFileSync(join(import.meta.dirname, '../components/GameShell.vue'), 'utf-8');
  const seat = readFileSync(join(import.meta.dirname, 'useTableSeat.ts'), 'utf-8');

  it('calls useTableActionWiring, through useTableSeat (#406)', () => {
    expect(shell).toMatch(/\buseTableSeat\(\{/);
    expect(seat).toMatch(/\buseTableActionWiring\(\{/);
  });

  it('provides its board nothing by hand, so renderAsSeat, which also calls useTableSeat, is given it too (#406)', () => {
    expect(shell).toMatch(/\bprovideTableSeat\(tableSeat\)/);
    expect(shell).not.toMatch(/\bprovide\(/);
    expect(shell).not.toMatch(/\bprovide(BoardInteraction|Announcer|AnimationEvents|GameContext)\(/);
  });

  it('does not call the controller or the bridge itself, so a test wired with the helper cannot drift from it', () => {
    expect(shell).not.toMatch(/\buseActionController\(/);
    expect(shell).not.toMatch(/\buseBoardActionBridge\(/);
  });
});
