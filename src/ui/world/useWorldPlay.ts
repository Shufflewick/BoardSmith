import { computed, effectScope, watch, type ComputedRef } from 'vue';
import { deadEndPickMessage } from '../../engine/element/pick-candidates.js';
import { isLogLine, type WorldSeatHost } from './useWorldHost.js';
import type { WorldActionOffer } from './worldProtocol.js';
import type {
  EnrichedActionMetadata,
  ActionQuoteResult,
  ControllerActionResult,
  PickChoicesResult,
} from '../composables/useActionControllerTypes.js';
import type { GameContextPlayer } from '../composables/useGameContext.js';
import type { HistoryMessage } from '../components/GameHistory.vue';
import type { GameRootView } from '../types.js';

/** Everything a world hands the shared shell and the shared controller. */
export interface WorldPlay {
  /** The serialized element tree for this seat -- the same call's output a
   *  table's `PlayerGameState.view` carries, which is why AutoUI renders both. */
  gameView: ComputedRef<GameRootView | null>;
  /** The seat rows the chrome draws. */
  players: ComputedRef<GameContextPlayer[]>;
  /** The viewer's own row, or undefined while unseated. */
  myPlayer: ComputedRef<GameContextPlayer | undefined>;
  /** Whether this viewer may act right now. */
  mayAct: ComputedRef<boolean>;
  /** The names of the actions the world enumerated for this seat. */
  availableActions: ComputedRef<string[]>;
  /** Those actions' metadata, by name -- the table's own shape, untranslated. */
  actionMetadata: ComputedRef<Record<string, EnrichedActionMetadata>>;
  /** Action name to why it is offered but cannot be taken. */
  disabledActions: ComputedRef<Record<string, string>>;
  /** The lines the game asked the shell to say. */
  messages: ComputedRef<HistoryMessage[]>;
  /** The line number of `messages[0]`, so a trimmed tail is still an append (#1066). */
  messageOffset: ComputedRef<number>;
  /** Take an action. Single-shot: every selection's value at once. */
  sendAction: (actionName: string, args: Record<string, unknown>) => Promise<ControllerActionResult>;
  /**
   * Resolve one pick's candidates and its bounds.
   *
   * Off the wire while nothing is bound -- the offer already carries them --
   * and BY re-asking the world once something is (ShufflewickPub #378), because
   * a selection's shape may read an earlier selection's value and the offer was
   * enumerated before any of them had one.
   */
  fetchPickChoices: (
    actionName: string,
    selectionName: string,
    player: number,
    currentArgs: Record<string, unknown>,
  ) => Promise<PickChoicesResult>;
  /**
   * WHAT THE DRAFT IN FRONT OF THE PLAYER WOULD COST (#248).
   *
   * ALWAYS off the wire, unlike a pick: a quote is a function of what the player
   * has drafted, and the offer was enumerated before they drafted anything. There
   * is nothing older that could answer it, which is the whole reason the price of
   * two weeks could not be shown before this existed.
   */
  fetchActionQuote: (
    actionName: string,
    draftArgs: Record<string, unknown>,
    player: number,
  ) => Promise<ActionQuoteResult>;
}

interface WorldView {
  readonly state?: GameRootView | null;
}

export function useWorldPlay(host: WorldSeatHost): WorldPlay {
  const waits = effectScope();
  const offers = computed<readonly WorldActionOffer[]>(() => host.actions.value);

  const availableActions = computed(() => offers.value.map((offer) => offer.name));

  const actionMetadata = computed<Record<string, EnrichedActionMetadata>>(() => {
    const byName: Record<string, EnrichedActionMetadata> = {};
    for (const offer of offers.value) byName[offer.name] = offer;
    return byName;
  });

  const disabledActions = computed<Record<string, string>>(() => {
    const reasons: Record<string, string> = {};
    for (const offer of offers.value) {
      if (offer.disabled !== undefined) reasons[offer.name] = offer.disabled;
    }
    return reasons;
  });

  const gameView = computed<GameRootView | null>(() => (host.view.value as WorldView | null)?.state ?? null);

  const seatName = (seat: number, name?: string): string => (name?.trim() ? name : `Seat ${seat}`);
  const players = computed<GameContextPlayer[]>(() => {
    const named = host.players.value;
    if (named.length > 0) {
      return named.map((player) => ({ ...player, name: seatName(player.seat, player.name) }));
    }
    const seats = new Set<number>(host.presence.value ?? []);
    if (host.seat.value !== null) seats.add(host.seat.value);
    return [...seats]
      .sort((a, b) => a - b)
      .map((seat) => ({ seat, name: seatName(seat) }));
  });

  const myPlayer = computed(() =>
    players.value.find((player) => player.seat === host.seat.value),
  );

  const mayAct = computed(() => host.phase.value === 'watching' && host.seat.value !== null);

  const messages = computed<HistoryMessage[]>(() =>
    host.events.value.filter(isLogLine).map((event) => ({ text: event.text, type: event.type })),
  );

  async function sendAction(
    actionName: string,
    args: Record<string, unknown>,
  ): Promise<ControllerActionResult> {
    const outcome = await host.act(actionName, args);
    if (outcome.ok) return { success: true, message: outcome.message };
    return { success: false, error: outcome.message ?? 'The world refused that, and did not say why.' };
  }

  async function fetchActionQuote(
    actionName: string,
    draftArgs: Record<string, unknown>,
    _player: number,
  ): Promise<ActionQuoteResult> {
    const offer = await offerOnScreen(actionName);
    if (offer === undefined) {
      return {
        success: false,
        error:
          `This world did not offer "${actionName}" to this seat, so there is no draft of it to ` +
          `price. Its offer is enumerated by the world over what the seat can see.`,
      };
    }
    if (offer.quote !== true) {
      return {
        success: false,
        error:
          `The "${actionName}" action does not quote its draft, so the world has no price to ` +
          `give before it is submitted. Declare one with \`.quote()\` on the action.`,
      };
    }
    const answer = await host.quoteDraft(actionName, draftArgs);
    if (!answer.ok) {
      return {
        success: false,
        error:
          answer.message ??
          `The world would not say what "${actionName}" would cost, and did not say why.`,
      };
    }
    return { success: true, lines: answer.quote ?? null };
  }

  // A commit blanks the offers until their frame follows (#244), so an empty set here means not told yet; wait for it.
  async function offerOnScreen(actionName: string): Promise<WorldActionOffer | undefined> {
    if (host.offersPending.value && host.phase.value === 'watching') {
      await new Promise<void>((arrived) => {
        const stop = waits.run(() =>
          watch([host.offersPending, host.phase], ([pending, phase]) => {
            if (pending && phase === 'watching') return;
            stop?.();
            arrived();
          }),
        );
      });
    }
    return offers.value.find((candidate) => candidate.name === actionName);
  }

  async function fetchPickChoices(
    actionName: string,
    selectionName: string,
    _player: number,
    currentArgs: Record<string, unknown> = {},
  ): Promise<PickChoicesResult> {
    const offer = await offerOnScreen(actionName);
    if (offer === undefined) {
      return {
        success: false,
        error:
          `This world did not offer "${actionName}" to this seat. Its offer is enumerated ` +
          `by the world over what the seat can see, so an action missing from it is one the ` +
          `seat may not take right now.`,
      };
    }
    const selection = offer.selections.find((candidate) => candidate.name === selectionName);
    if (selection === undefined) {
      return {
        success: false,
        error:
          `"${actionName}" has no selection called "${selectionName}". Its selections are ` +
          `${offer.selections.map((s) => `"${s.name}"`).join(', ') || '(none)'}.`,
      };
    }
    // A world's offer resolves only its first pick's candidates against empty args; every later pick carries shape only (#1345).
    if (selection === offer.selections[0] && Object.keys(currentArgs).length === 0) {
      return {
        success: true,
        choices: selection.choices,
        validElements: selection.validElements,
        multiSelect: selection.multiSelect,
        orderedList: selection.orderedList,
      };
    }

    const answer = await host.resolvePick(actionName, selectionName, currentArgs);
    if (!answer.ok || answer.selection === undefined) {
      return {
        success: false,
        error:
          answer.message ??
          `The world would not say what "${selectionName}" may be, and did not say why.`,
      };
    }
    return answeredPick(offer, answer.selection, currentArgs);
  }

  return {
    gameView,
    players,
    myPlayer,
    mayAct,
    availableActions,
    actionMetadata,
    disabledActions,
    messages,
    messageOffset: computed(() => host.linesDropped.value),
    sendAction,
    fetchPickChoices,
    fetchActionQuote,
  };
}

function answeredPick(
  offer: WorldActionOffer,
  answered: WorldActionOffer['selections'][number],
  args: Readonly<Record<string, unknown>>,
): PickChoicesResult {
  const candidates = answered.choices ?? answered.validElements;
  if (candidates?.length === 0 && !answered.optional) {
    return {
      success: false,
      error: deadEndPickMessage({
        action: offer.prompt ?? offer.name,
        pick: answered.prompt ?? answered.name,
        args,
      }),
    };
  }
  return {
    success: true,
    choices: answered.choices,
    validElements: answered.validElements,
    multiSelect: answered.multiSelect,
    orderedList: answered.orderedList,
    prompt: answered.prompt,
  };
}
