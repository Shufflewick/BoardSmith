import { computed, provide, ref, type ComputedRef, type InjectionKey } from 'vue';
import { useActionController } from '../composables/useActionController.js';
import type { UseActionControllerReturn } from '../composables/useActionControllerTypes.js';
import { BOARD_INTERACTION_KEY, type BoardInteraction } from '../composables/useBoardInteraction.js';
import { useBoardActionBridge } from '../composables/useBoardActionBridge.js';
import { playContextProvisions } from '../composables/useGameContext.js';
import { useToast } from '../composables/useToast.js';
import { MENU_COMMANDS_KEY, createMenuCommands } from '../composables/menuCommands.js';
import { HIDE_CHROME_KEY, createHideChrome } from '../composables/hideChrome.js';
import { ACTION_HOLDS_KEY, createActionHolds, withHolds } from '../composables/actionHolds.js';
import { ANNOUNCER_KEY, createLiveRegion, type LiveRegion, type UseAnnouncerReturn } from '../composables/useAnnouncer.js';
import { WORLD_CONTEXT_KEY } from './useWorld.js';
import type { WorldSeatHost } from './useWorldHost.js';
import { useWorldPlay, type WorldPlay } from './useWorldPlay.js';
import type { WorldActionOutcome } from './worldProtocol.js';

type Provision = readonly [key: InjectionKey<unknown>, value: unknown];

interface WorldSeatOptions {
  host: WorldSeatHost;
  boardInteraction: BoardInteraction;
}

export interface WorldSeat {
  play: WorldPlay;
  playerSeat: ComputedRef<number>;
  controller: UseActionControllerReturn;
  disabledActions: ComputedRef<Record<string, string> | undefined>;
  menuCommands: ReturnType<typeof createMenuCommands>;
  hideChrome: ReturnType<typeof createHideChrome>;
  announcer: UseAnnouncerReturn;
  liveRegion: LiveRegion;
  provisions: readonly Provision[];
}

export function useWorldSeat({ host, boardInteraction }: WorldSeatOptions): WorldSeat {
  const play = useWorldPlay(host);
  const toast = useToast();
  const actionHolds = createActionHolds();
  const disabledActions = withHolds(play.disabledActions, actionHolds);
  const playerSeat = computed(() => host.seat.value ?? -1);
  const { liveRegion, announcer } = createLiveRegion();

  const controller = useActionController({
    sendAction: play.sendAction,
    availableActions: play.availableActions,
    actionMetadata: play.actionMetadata,
    isMyTurn: play.mayAct,
    disabledActions,
    heldActions: actionHolds.held,
    gameView: play.gameView as never,
    playerSeat,
    fetchPickChoices: play.fetchPickChoices,
    fetchActionQuote: play.fetchActionQuote,
  });

  useBoardActionBridge({
    controller,
    boardInteraction,
    isMyTurn: play.mayAct,
    // A world has no turn to end, and its 'only action' is a passing fact, so auto-starting it reads as an order never placed (#212).
    autoEndTurn: computed(() => false),
    actionMetadata: play.actionMetadata,
    availableActions: play.availableActions,
    disabledActions,
    isViewingHistory: computed(() => false),
    runnerIdentity: computed(() => undefined),
  });

  // A predictable refusal is a greyed control with a reason; one discovered by trying is a toast, as a table's are.
  async function act(command: string, args: Record<string, unknown> = {}): Promise<WorldActionOutcome> {
    const outcome = await host.act(command, args);
    if (!outcome.ok) {
      const refusal = outcome.message ?? 'The world refused that, and did not say why.';
      toast.show(refusal, { type: 'error', duration: 5000 });
      announcer.announce(refusal, { assertive: true });
    }
    return outcome;
  }

  const menuCommands = createMenuCommands();
  const hideChrome = createHideChrome();
  const provisions: Provision[] = [
    [BOARD_INTERACTION_KEY, boardInteraction],
    [MENU_COMMANDS_KEY, menuCommands],
    [HIDE_CHROME_KEY, hideChrome],
    [ACTION_HOLDS_KEY, actionHolds],
    [ANNOUNCER_KEY, announcer],
    ...playContextProvisions({
      gameView: play.gameView,
      players: play.players,
      myPlayer: play.myPlayer,
      playerSeat,
      isMyTurn: play.mayAct,
      isViewingHistory: computed(() => false),
      availableActions: play.availableActions,
      actionController: controller,
      presentation: ref(undefined),
      debugHighlight: ref(null),
    }),
    [
      WORLD_CONTEXT_KEY,
      {
        phase: host.phase,
        view: host.view,
        seat: host.seat,
        actions: host.actions,
        offersPending: host.offersPending,
        notice: host.notice,
        worldName: host.worldName,
        presence: host.presence,
        events: host.events,
        acting: host.acting,
        act,
      },
    ],
  ];

  return { play, playerSeat, controller, disabledActions, menuCommands, hideChrome, announcer, liveRegion, provisions };
}

export function provideWorldSeat(seat: WorldSeat): void {
  for (const [key, value] of seat.provisions) provide(key, value);
}
