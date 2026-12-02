import { computed, defineComponent, h, nextTick, ref, toRaw, type Ref } from 'vue';
import { mount, type VueWrapper } from '@vue/test-utils';
import type { Game, GameClass } from '../../engine/index.js';
import type { BoundaryKeyState } from '../../engine/flow/boundary-key.js';
import { createHeadlessSession, type HeadlessOp, type HeadlessSession } from '../../testing/headless-session.js';
import type { PlayerGameState } from '../../session/types.js';
import { toCloneablePayload } from '../components/platformRequestClone.js';
import { createBoardInteraction, type BoardInteraction } from './useBoardInteraction.js';
import { useTableActionWiring, type TableActionWiring } from './useTableActionWiring.js';

export async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) {
    await nextTick();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

export async function startTable<G extends Game>(GameClass: GameClass<G>, seed: string): Promise<HeadlessSession<G>> {
  const session = createHeadlessSession(
    { gameClass: GameClass, gameType: seed, minPlayers: 2, maxPlayers: 2 },
    { playerCount: 2, seed, playerNames: ['Alice', 'Bob'] },
  );
  await session.start();
  return session;
}

interface TableWiringOptions<G extends Game> {
  session: () => HeadlessSession<G>;
  seat: number;
  seatState: Ref<PlayerGameState>;
  boardInteraction: BoardInteraction;
  autoEndTurn: boolean;
  afterPerform?: () => void;
  withPickStep?: boolean;
}

export function mountTableWiring<G extends Game>(
  options: TableWiringOptions<G>,
): { wiring: TableActionWiring; wrapper: VueWrapper } {
  const { session, seat, seatState, boardInteraction, afterPerform } = options;

  function renderedFlowState(): BoundaryKeyState | null {
    const rendered = toRaw(seatState.value);
    const published = session().broadcasts as Array<Array<{ state: PlayerGameState; flowState?: BoundaryKeyState }>>;
    for (let i = published.length - 1; i >= 0; i--) {
      const view = published[i][seat - 1];
      if (view?.state === rendered) return view.flowState ?? null;
    }
    throw new Error(
      `Seat ${seat}'s seatState is not a state this table published. ` +
      `Set it from session.playerState(${seat}), as a broadcast would deliver it.`,
    );
  }

  const cloneable = <T extends { type: HeadlessOp['type'] }>(op: T) =>
    toCloneablePayload(op.type, op, renderedFlowState());

  let wiring: TableActionWiring | undefined;
  const Host = defineComponent({
    setup() {
      wiring = useTableActionWiring({
        seatState,
        availableActions: computed(() => seatState.value.availableActions ?? []),
        isMyTurn: computed(() => seatState.value.isMyTurn),
        playerSeat: ref(seat),
        boardInteraction,
        autoEndTurn: ref(options.autoEndTurn),
        isViewingHistory: ref(false),
        sendAction: async (actionName, args) => {
          const result = await session().send(seat, cloneable({ type: 'action', actionName, player: seat, args }));
          afterPerform?.();
          return result;
        },
        fetchPickChoices: async (actionName, selectionName, player, args) =>
          session().send(player, cloneable({ type: 'resolveChoices', actionName, selectionName, player, args })),
        ...(options.withPickStep
          ? {
              pickStep: async (player: number, selectionName: string, value: unknown, actionName: string, initialArgs?: Record<string, unknown>) =>
                session().send(player, cloneable({ type: 'selectionStep', player, selectionName, value: value as {} | null, actionName, initialArgs })),
              cancelPendingAction: async (player: number) => {
                await session().send(player, cloneable({ type: 'cancelAction', player }));
              },
            }
          : {}),
      });
      return () => h('div');
    },
  });
  const wrapper = mount(Host);
  return { wiring: wiring!, wrapper };
}

interface LiveSeat<G extends Game> {
  session: HeadlessSession<G>;
  wiring: TableActionWiring;
  board: BoardInteraction;
  seatState: Ref<PlayerGameState>;
}

export async function mountLiveSeat<G extends Game>(
  GameClass: GameClass<G>,
  seed: string,
  mounted: VueWrapper[],
  options: { withPickStep?: boolean } = {},
): Promise<LiveSeat<G>> {
  const board = createBoardInteraction();
  const session = await startTable(GameClass, seed);
  const seatState = ref(session.playerState(1)) as Ref<PlayerGameState>;
  const { wiring, wrapper } = mountTableWiring({
    seat: 1,
    session: () => session,
    boardInteraction: board,
    seatState,
    autoEndTurn: false,
    withPickStep: options.withPickStep,
    afterPerform: () => { seatState.value = session.playerState(1); },
  });
  mounted.push(wrapper);
  return { session, wiring, board, seatState };
}
