import type { FlowState, Game, GameClass, AnimationEvent } from '../engine/index.js';
import type { PlayerStateView } from '../engine/utils/index.js';
import type { BotStrategy } from '../bot/index.js';
import type { GameTutorial, TutorialStepView, Annotation } from '../engine/tutorial/types.js';
import type { FollowUpOffer, PendingActionState } from '../engine/action/types.js';
import type { CheckpointPolicy, UndoPolicy, GameMetrics, ExternalWork } from '../engine/index.js';
import type { WorldDefinition } from '../world/definition.js';
import type { ColorOptionDefinition } from './colors.js';
import type { GameScenarios } from './scenarios.js';
import type {
  NumberOption,
  SelectOption,
  BooleanOption,
  GameOptionDefinition,
  PlayerConfig,
} from '../types/protocol.js';

import { ErrorCode } from '../types/protocol.js';
export { ErrorCode };

export type { PickTrace } from '../engine/index.js';

/**
 * Game definition for registering games
 */
export interface GameDefinition {
  gameClass: GameClass;
  gameType: string;
  /**
   * The table's seat range, and the table backend's alone.
   *
   * Optional because a world has no table: it does not start, so there is no
   * minimum to reach, and its seat count is `world.maxPlayers`.
   *
   * A game whose backend is `table` must declare both; `capabilityContradictions`
   * refuses one that does not, and `boardsmith build` omits `playerCount` from
   * the manifest when they are absent.
   */
  minPlayers?: number;
  maxPlayers?: number;
  displayName?: string;
  /**
   * Optional single-sentence Turn 1 onboarding tip shown by GameShell before a
   * new player completes their first move (#2024). May be declared here or in
   * `boardsmith.json` (carried through `manifest.json`).
   */
  firstTurnTip?: string;
  /** bot configuration (objectives and threat response hooks) */
  bot?: BotStrategy;
  /**
   * The computation of each `externalResult` step the flow uses, so a player's browser holding
   * only the rules bundle can build its report (`buildExternalReport`). List the same values the
   * flow's `externalResult` steps take: an op that enters a step not listed here fails.
   */
  externalWork?: readonly ExternalWork[];
  /**
   * The game's author metrics, from `defineMetrics`: what `boardsmith simulate`
   * records and reports. Recording does nothing in real play.
   */
  metrics?: GameMetrics;
  /**
   * Whether this game keeps CROSS-SESSION state -- a hall of fame, a campaign's
   * character sheets, a persistent world's board between rounds.
   *
   * The platform gates every persistence read and write on the same flag in a
   * published manifest, and a game that does not set it makes no extra call on
   * either path. `boardsmith dev` reads it here so a game's local runs behave
   * the way its published ones will: without it there is no store to hand the
   * `start` op and nothing is committed at game over.
   */
  persistence?: boolean;
  /**
   * The persistent-world half of this definition: a world's actions, genesis,
   * per-seat view and presence hooks, typed by `boardsmith/world`, the module
   * that also runs them.
   *
   * The engine's own share of a world is only `GameOptions.worldMode`
   * (docs/core-concepts.md, "Snapshot Mode and World Mode"), which unlocks the
   * partition APIs and changes nothing else.
   *
   * docs/persistent-worlds.md is the authoring guide.
   */
  world?: WorldDefinition;
  /** Per-player configurable options */
  playerOptions?: Record<string, PlayerOptionDefinition>;
  /** Preset configurations for quick setup */
  presets?: readonly GamePreset[];
  /**
   * Named start positions for testing one card or rule: the dev-host lobby
   * lists them, and `createTestGame`'s `scenario` starts a test from one.
   */
  scenarios?: GameScenarios;
  /**
   * Code-declared color palette for this game's seats, in the {id,hex,label}
   * shape `boardsmith validate` enforces on `boardsmith.json`'s `colorPalette`.
   * It is never published: the live lobby offers `boardsmith.json`'s
   * `colorPalette`, else the engine's `DEFAULT_COLOR_PALETTE`, so
   * `boardsmith dev` refuses to start when this differs from that.
   */
  colorPalette?: ReadonlyArray<{ id: string; hex: string; label: string }>;
  /**
   * Optional tutorial for this game: one tutorial, or a course of lessons
   * (`{ lessons: [...] }`) a learner can start in any order.
   *
   * Static config (step ids, gates, reserved content), passed un-serialized to
   * the engine through the `start` op and never serialized.
   */
  tutorial?: GameTutorial;
  /**
   * How many per-action undo checkpoints this game retains.
   *
   * A checkpoint is a full copy of the element tree, one per action. Left
   * unset, a hosted table keeps them back to the start of the current turn,
   * the oldest point any seat's undo restores, so the saved game does not grow
   * with the action count. `boardsmith dev` keeps them all.
   *
   * ```ts
   * checkpoints: { max: 20 }   // also never more than 20; a longer turn's undo is refused
   * checkpoints: { enabled: false }   // no undo, no time-travel
   * checkpoints: { actionHistory: 'undo' }   // keep only the action history undo reads
   * ```
   *
   * See `docs/state-size.md`.
   */
  checkpoints?: CheckpointPolicy;
  /**
   * What undo is allowed to take back in this game.
   *
   * ```ts
   * undo: { fenceRandomRewind: true }   // a draw, once made, is final
   * ```
   *
   * Set `fenceRandomRewind` on any COMPETITIVE game. Undo already restores the
   * RNG position, so redoing the same action cannot re-roll — but reordering
   * can: undo, act differently first, then draw again on a different generator
   * position. A player alone in a private session can repeat that unobserved
   * until the draw suits them. See `UndoPolicy`.
   */
  undo?: UndoPolicy;
}

export type { NumberOption, SelectOption, BooleanOption, GameOptionDefinition };

/**
 * Standard per-player option: a pick from a list, shown for each player slot.
 * Its shape is what the platform's manifest accepts, so a game cannot write
 * one the live lobby would refuse.
 */
export interface StandardPlayerOption {
  type: 'select';
  label: string;
  description?: string;
  /** One of the choices' values. */
  default: string;
  choices: ReadonlyArray<{ value: string; label: string }>;
}

/**
 * Number per-player option, shown for each player slot. The platform also
 * needs `step`, where given, above 0, which dev and build check.
 */
export interface NumberPlayerOption {
  type: 'number';
  label: string;
  description?: string;
  default: number;
  min?: number;
  max?: number;
  step?: number;
}

/** On/off per-player option, shown for each player slot. */
export interface BooleanPlayerOption {
  type: 'boolean';
  label: string;
  description?: string;
  default: boolean;
}

/**
 * Exclusive player option - renders as radio button, exactly one player can have this
 *
 * Use for asymmetric games where exactly one player must have a specific role.
 *
 * @example
 * ```typescript
 * playerOptions: {
 *   isSheriff: {
 *     type: 'exclusive',
 *     label: 'Sheriff',
 *     description: 'Select which player is the sheriff',
 *     default: 'last',
 *     choices: [{ value: 'sheriff', label: 'Sheriff' }],
 *   },
 * }
 * ```
 */
export interface ExclusivePlayerOption {
  type: 'exclusive';
  label: string;
  description?: string;
  /** Who holds the option at first, such as 'last'; the game reads it, so any string. */
  default: string;
  choices: ReadonlyArray<{ value: string; label: string }>;
}

/**
 * Per-player option definition (shown for each player slot). A `color` option
 * is built from boardsmith.json's `colorPalette`, or the engine palette when it declares none.
 */
export type PlayerOptionDefinition =
  | StandardPlayerOption
  | NumberPlayerOption
  | BooleanPlayerOption
  | ExclusivePlayerOption
  | ColorOptionDefinition;

/**
 * Preset configuration for quick game setup
 */
export interface GamePreset {
  name: string;
  description?: string;
  /** Game options to apply; a preset that only sets its players leaves this out */
  options?: Record<string, unknown>;
  /** One entry per seat, in seat order; their number is the player count */
  players?: readonly PresetSeat[];
}

/**
 * How a preset sets up one seat. Every field may be left out: a seat with no
 * `color` takes the palette's, and a player option it does not set takes its
 * default, or for an exclusive option the seat its default names.
 */
export interface PresetSeat {
  /** A colour from boardsmith.json's `colorPalette` */
  color?: string;
  /** Leave this seat to a bot: no one is seated here when the table opens */
  isBot?: boolean;
  /** The bot's level (easy, medium, hard or an iteration count); a bot seat only */
  botLevel?: string;
  /** This seat's player options by id; an exclusive option is set on the one seat that holds it, to its choice */
  playerOptions?: Record<string, unknown>;
}

// Pick shapes live only in types/protocol.ts, since copies here and in the UI drifted apart (#251).
import type {
  ElementRef,
  ChoiceWithRefs,
  PickFilter,
  PickMetadata,
  ActionMetadata,
  PickChoicesResponse,
  WarningEntry,
} from '../types/protocol.js';
export type {
  ElementRef,
  ChoiceWithRefs,
  PickFilter,
  PickMetadata,
  ActionMetadata,
  PickChoicesResponse,
  WarningEntry,
};

/**
 * A single per-cell entry in the evaluation heatmap.
 *
 * Session-layer only, never serialized. Built from {@link BotMoveStats} by
 * the `heatmapToggle` op — one entry per distinct destination
 * cell, keeping the highest normalizedValue when multiple moves share a cell.
 */
export interface HeatmapEntry {
  /** Board element reference for this candidate move's destination cell. */
  cellRef: ElementRef;
  /** Normalized win-rate in [0, 1] from MCTS stats (value / visits). */
  normalizedValue: number;
  /** True for the single entry with the maximum normalizedValue in the set. */
  isBest: boolean;
}

/** A running bot demo's playback state, as every seat is sent it. */
export interface DemoControls {
  paused: boolean;
  /** Milliseconds between demo moves. */
  delay: number;
  /** Whether a demo move can be taken back. */
  canStepBack: boolean;
}

/**
 * Player-facing game state - what clients receive
 */
export interface PlayerGameState {
  phase: string;
  /** Full player data including custom properties (abilities, score, etc.) */
  players: Array<{ name: string; seat: number; [key: string]: unknown }>;
  currentPlayer?: number;
  availableActions: string[];
  isMyTurn: boolean;
  /** This seat's game root, as `Game.toJSONForPlayer` writes it. */
  view: PlayerStateView['state'];
  /** Action metadata for auto-UI generation (optional) */
  actionMetadata?: Record<string, ActionMetadata>;
  /**
   * The follow-up the flow holds for this seat, with the metadata to start it.
   * Only in this seat's own state, and only while it holds one: the seat keeps
   * its turn (or stays undone in a simultaneous step) until it takes it or takes
   * another action. A client starts it from here when it did not get it in the
   * result of the action that returned it, as after a reload.
   */
  followUp?: FollowUpOffer;
  /** Whether the player can undo (has made actions this turn) */
  canUndo?: boolean;
  /**
   * Number of actions made by this player since turn start: its own actions,
   * never another seat's. There is deliberately no global action count or
   * history index anywhere in this state: in a simultaneous step it would let a
   * seat count another seat's secret actions.
   */
  actionsThisTurn?: number;
  /** Animation events pending playback (from game buffer). Only present when events exist. */
  animationEvents?: AnimationEvent[];
  /** ID of the last animation event, for acknowledgment convenience. Only present when events exist. */
  lastAnimationEventId?: number;
  /** Formatted game messages visible to this player */
  messages?: Array<{ text: string }>;
  /**
   * This player's line number of `messages[0]`: how many of the lines it could
   * see the game has pruned from the front of the log. Absent while zero.
   */
  messageOffset?: number;
  /**
   * How many checkpoint restores (undo, rewind, host-driven restore) this
   * game's timeline has undergone (`runner.restoreEpoch`). Sent to every seat.
   *
   * When it changes between two broadcasts, every element id the client
   * captured from the previous runner is stale and must be discarded: an open
   * pick's `validElements`, a drag in progress, any cached element-id list.
   * `useAnimationEvents` resets its watermarks on the same change.
   */
  restoreEpoch: number;
  /**
   * How many times another seat took back its own action in a step that
   * undoes per seat, in a way this seat can see (`runner.othersUndoEpochFor`).
   * When it rises, the frame carries a change that went back, not a move, so
   * a board can show it at once rather than animate it forward. Element ids
   * stay valid and open picks stay, unlike a `restoreEpoch` change.
   */
  othersUndoEpoch: number;
  /**
   * Which game this is (`runner.gameInstanceId`). Sent to every seat and read
   * with `restoreEpoch`: `restoreEpoch` says the runner of this game was
   * replaced, and a change here says the game was (New game, or a host
   * starting another game under the same page). Every new game starts at
   * epoch 0, so the epoch alone cannot see that.
   */
  gameInstanceId: string;
  /**
   * The seat this state was built for: `0` for a spectator.
   *
   * Sent unconditionally, and read with `gameInstanceId` and `restoreEpoch`:
   * each seat numbers the animation events it may see in its own sequence, so
   * an event's `id` means something only beside the seat it was numbered for.
   * A page that changes seat (the dev host's follower, a spectator taking a
   * seat) sees this change, and `useAnimationEvents` starts its watermark
   * again for the new seat's numbers.
   */
  viewerSeat: number;
  /**
   * The active tutorial step for this player, or `undefined` when no tutorial
   * is running for this seat.
   */
  tutorial?: TutorialStepView;
  /**
   * Why each disabled action is disabled, for this seat.
   *
   * Maps action name → human-readable reason, covering both sources: the
   * action's own `.disabled(ctx)` rule and the active tutorial step's gate.
   * `undefined` when nothing is disabled.
   *
   * Action availability is otherwise a binary `string[]`; this field carries
   * the "why" so the UI can grey the button out AND say what is missing. An
   * action listed here is still in `availableActions` on purpose — a vanished
   * button teaches the player nothing.
   */
  disabledActions?: Record<string, string>;
  /**
   * Session-layer only, never serialized. Transient move hint for this seat.
   * Present only after the seat's `hint` op and before the next action on that
   * seat or an undo/rewind clears it.
   */
  hint?: { annotation: Annotation };
  /**
   * Session-layer only, never serialized. Evaluation heatmap for this seat.
   * Present (and updated) while the player has the heatmap overlay toggled on
   * with the `heatmapToggle` op.
   */
  heatmap?: { visible: boolean; entries: HeatmapEntry[] };
  /**
   * Session-layer only, never serialized. Narration text for the current bot
   * demo move. Present between the host announcing the move and the move
   * broadcasting; `undefined` otherwise.
   */
  narration?: { text: string };
  /**
   * Session-layer only, never serialized. True while a bot-vs-bot demo is
   * running (a `demoStart` op and no `demoStop` since), absent otherwise. It is
   * in every broadcast so every window, including a reconnecting one, reads it
   * from the session rather than from local state.
   */
  isDemoRunning?: boolean;
  /**
   * Session-layer only, never serialized. The demo's playback controls, present
   * with `isDemoRunning` so a page can draw the demo control bar.
   */
  demoControls?: DemoControls;
  /**
   * Session-layer only, never serialized. True while a bot plays a seat here,
   * absent otherwise, so a page can offer its teaching tools.
   */
  hasBotPlayers?: true;
  /**
   * Session-layer only, never serialized. True when the host created this
   * session with `teachingDisabled: true`. Always present, true or false, in
   * every broadcast, so reconnecting clients and second windows read their
   * gating from the session.
   */
  teachingDisabled?: boolean;
  /**
   * Serialized flow position, from `Game.getFlowDebugInfo()`.
   *
   * Public flow structure (phase, step, path, awaiting), safe to send to every
   * seat and spectator alike. `description` is `FlowDebugInfo.describe()`'s
   * output computed on the server, since a method does not survive the wire.
   */
  flowDebugInfo?: SerializedFlowDebugInfo;
  /**
   * This seat's own pending multi-step action (or `undefined` when none is in
   * progress): which picks are held, never their values.
   *
   * Security: built per seat and never shared, so a seat never receives
   * another seat's accumulated pending-action args.
   */
  pendingAction?: SeatPendingAction;
}

/**
 * A seat's own pending action as its client is shown it: which picks
 * it holds, never what they hold. The engine keeps a held element as the real
 * element, so a card picked blind would otherwise reach the seat's page whole.
 */
export type SeatPendingAction = Omit<PendingActionState, 'collectedArgs'> & {
  /** The names of the picks that hold a value so far: answered, or bound by the follow-up that started the action. */
  heldPicks: string[];
};

/**
 * Plain-object, wire-safe snapshot of `FlowDebugInfo` (see `engine/flow/types.ts`).
 *
 * `FlowDebugInfo.describe()` is a method and does not survive serialization;
 * this type replaces it with a precomputed `description` string. The session
 * broadcast, the `debug:flow-state` dev-host op and the `__BOARDSMITH_DEVTOOLS`
 * bridge all use this one shape.
 */
export interface SerializedFlowDebugInfo {
  /** Current named phase, read directly from `FlowState.currentPhase`. */
  phase?: string;
  /** Most-specific named node reached by following the flow position's path. */
  step?: string;
  /** Raw index path, for machine consumers that want the exact position. */
  path: number[];
  /** Seat(s) currently awaited, mirrors `FlowState.currentPlayer`/`awaitingPlayers`. */
  awaiting: {
    /** Current player seat if awaiting input (single-player action steps). */
    currentPlayer?: number;
    /** Seats awaiting input (simultaneous action steps). */
    awaitingPlayers?: number[];
  };
  /** Precomputed `FlowDebugInfo.describe()` output, e.g. "phase *pegging* -> step *player-turn*, waiting on seat 2". */
  description: string;
}

export type { PlayerConfig };
