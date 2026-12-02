import type { Game, FlowState, ElementRef } from '../engine/index.js';

/**
 * Sample one concrete world out of a seat's information set (#73).
 *
 * Called once per MCTS iteration against the seat's REDACTED search sandbox —
 * never the authoritative game — so a sampler physically cannot read the truth
 * it is guessing. Write the attributes `element.isAttributeRedacted(key)`
 * reports true for; assigning one clears the redaction and makes it an ordinary
 * readable attribute for the rest of that iteration.
 *
 * The contract, enforced on every sample:
 *
 *   Write ONLY what this sandbox was never told.
 *
 * Anything the seat legitimately knows must survive the sample byte-identical,
 * and removing an element the seat can see is the same violation. A sampler
 * that breaks it throws `DeterminizationError` and stops the search, because a
 * world contradicting the seat's own view scores moves that do not exist.
 *
 * A sampler that leaves an attribute redacted is fine and costs nothing: that
 * part of the state stays unsearchable exactly as it was before this hook
 * existed.
 *
 * @param sandbox - The seat's redacted view, restored as a live game
 * @param seat - 1-indexed seat the search belongs to
 * @param rng - Seeded [0, 1) source; use it, not `Math.random`, so a seeded
 *   search stays reproducible
 */
export type DeterminizeSampler = (sandbox: Game, seat: number, rng: () => number) => void;

/**
 * Configuration options for the MCTS bot
 */
export interface BotConfig {
  /**
   * CEILING on MCTS iterations (higher = stronger but slower). Default: 300.
   *
   * Not a guarantee: `timeout` can cut the search short, in which case fewer
   * iterations actually run. Pair with `timeout: Infinity` when you need
   * exactly this many (see `seed`).
   */
  iterations: number;
  /** Maximum playout depth before evaluating position. Default: 3 */
  playoutDepth: number;
  /**
   * Random seed for reproducible behavior.
   *
   * A seed alone is NOT enough for reproducibility: `timeout` is wall-clock, so
   * a seeded search still returns different moves on different machines, or
   * under different load, whenever it runs long enough to be cut short. For a
   * genuinely deterministic search (tests, tactical fixtures, benchmarks) set
   * `timeout: Infinity` as well, so the run is bounded only by `iterations`.
   */
  seed?: string;
  /** Run async to yield to event loop (prevents UI freezing). Default: true */
  async?: boolean;
  /**
   * Wall-clock ceiling in milliseconds; the search returns the best move found
   * so far once it is hit. Default: 2000.
   *
   * This is a responsiveness failsafe, and it OVERRIDES `iterations` — a slow
   * game can have most of its requested iterations silently cut. Pass
   * `Infinity` to disable it and make the search depend only on `iterations`.
   */
  timeout?: number;
  /** Number of ensemble searches, run one after another and sharing `timeout`. Default: 1 */
  parallel?: number;
  /** Enable RAVE (Rapid Action Value Estimation) for faster move learning. Default: true */
  useRAVE?: boolean;
  /**
   * Track proof and disproof numbers so the search recognises forced wins and
   * losses among the positions it reaches. Selection then skips a solved
   * child that is a known loss for the side to move, and the final choice takes
   * a proven win and avoids a proven loss. Until something is solved it has no
   * effect on which move is chosen. Default: true
   */
  usePNS?: boolean;
  /** Enable debug logging for proof number statistics. Default: false */
  debug?: boolean;
}

/**
 * A move the bot can make
 */
export interface BotMove {
  /** The action name to perform */
  action: string;
  /** The arguments for the action */
  args: Record<string, unknown>;
}

/**
 * Per-candidate evaluation stats from a completed MCTS search.
 * Returned by MCTSBot.playWithStats() for hint + heatmap features.
 */
export interface BotMoveStats {
  /** The candidate move */
  move: BotMove;
  /** Visit count for this child node — proportional to confidence */
  visits: number;
  /** Normalized win-rate [0, 1] — 1.0 = certain win, 0.0 = certain loss */
  value: number;
}

// Path-based: a node stores the move that reached it, not a snapshot, and each iteration replays the path from the root snapshot.
export interface MCTSNode {
  flowState: FlowState;
  parent: MCTSNode | null;
  parentMove: BotMove | null;
  children: MCTSNode[];
  allMoves: BotMove[];
  untriedMoves: BotMove[];
  // Never retried here: under determinization the untried list is rebuilt every visit, so it would otherwise come back (#421).
  refusedMoveKeys: Set<string>;
  visits: number;
  value: number;
  currentPlayer: number;
  solvedWinners: readonly number[] | null;
  sampled: boolean;
  // Explore against how often the move was on offer, not parent visits, or a move only a rare world allows looks under-explored forever (#73).
  availability: number;
}

/**
 * An objective that guides bot decision-making during playouts
 */
export interface Objective {
  /**
   * Evaluate how well this objective is achieved.
   * Returns 0.0 to 1.0 where 0=not achieved, 1=fully achieved,
   * values between for partial achievement.
   */
  checker: (game: Game, playerIndex: number) => number;
  /** Weight for this objective (positive = good for player, negative = bad) */
  weight: number;
}

/**
 * Result from threat response analysis
 */
export interface ThreatResponse {
  /** Moves that address the threat */
  moves: BotMove[];
  /** If true, one of these moves MUST be taken (opponent about to win) */
  urgent: boolean;
}

/**
 * bot configuration that can be attached to a game definition
 */
export interface BotStrategy {
  /**
   * Optional objectives function to guide bot decisions.
   * Returns objectives that give partial credit during playouts.
   */
  objectives?: (game: Game, playerIndex: number) => Record<string, Objective>;

  /**
   * Set true when every seat shares the bot's objective score, as in a
   * cooperative game where the seats win or lose together (#1838). A playout
   * cut off before the end then scores every seat with the bot's objectives.
   * Left unset, any other seat scores the opposite, as an opponent would.
   */
  sharedObjectives?: boolean;

  /**
   * Optional function to identify threat response moves.
   * When opponent has immediate threats, returns moves that address the threat.
   *
   * Returns { moves, urgent }:
   * - moves: Array of moves that block/address the threat
   * - urgent: If true, opponent is about to win and we MUST pick one of these moves
   *
   * When urgent=false, moves are prioritized for exploration but MCTS still evaluates all options.
   * When urgent=true, MCTS only considers these moves (forces defensive play).
   *
   * @param game - Current game state
   * @param playerIndex - Which player the bot is (1-indexed position)
   * @param availableMoves - All legal moves at this position
   * @returns ThreatResponse with moves and urgency flag
   */
  threatResponseMoves?: (game: Game, playerIndex: number, availableMoves: BotMove[]) => ThreatResponse;

  /**
   * Optional function for smart move selection during MCTS playouts.
   * Instead of random move selection, use game-specific heuristics.
   *
   * For connection games like Hex, this enables path-based strategy:
   * - Prefer moves that shorten own winning path
   * - Prefer moves that lengthen opponent's path
   * - Build coherent connected structures
   *
   * @param game - Current game state
   * @param playerIndex - Which player is moving (1-indexed position)
   * @param availableMoves - Legal moves to choose from
   * @param rng - Random number generator (0-1) for weighted selection
   * @returns Selected move (should use weighted-random, not deterministic)
   */
  playoutPolicy?: (game: Game, playerIndex: number, availableMoves: BotMove[], rng: () => number) => BotMove;

  /**
   * Optional function to order moves by heuristic value for exploration.
   * Returns moves sorted by priority (highest first) to explore promising moves early.
   * Unlike threatResponseMoves (which forces specific moves), this is soft ordering:
   * MCTS still explores all moves, just in a better order. To leave moves out
   * of the search, use `candidateMoves`.
   *
   * Typical ordering heuristics:
   * - Moves near opponent's recent pieces (contest territory)
   * - Moves adjacent to own stones (connectivity)
   * - Moves in central regions (early game)
   *
   * @param game - Current game state
   * @param playerIndex - Which player the bot is (1-indexed position)
   * @param moves - Available moves to order
   * @returns Moves sorted by priority (explore first → last)
   */
  moveOrdering?: (game: Game, playerIndex: number, moves: BotMove[]) => BotMove[];

  /**
   * Optional function that decides which moves the search considers for a
   * seat, everywhere it lists them: the root, every tree node (including the
   * per-world refresh under a `determinize` sampler) and every playout. The
   * other hooks see only what this returns (#1387).
   *
   * Narrow the listing (`listMoves().filter(...)`) to leave a move out of the
   * search entirely, or return the game's own short list of sensible moves
   * without calling `listMoves`, which spares the full enumeration of an
   * action with a large or open-ended set of args. In the moves this hook,
   * `moveOrdering`, `playoutPolicy` and `threatResponseMoves` see, a
   * `chooseElement(s)` pick is the element's id, and a `chooseFrom` value holds
   * the search copy's element itself; build a move the same way. The bot hands
   * its chosen move out, to `hintTargetFromMove` too, with that element as
   * `{ id, className }`. Return only legal moves: the bot can choose any move it
   * is given, so an illegal one can reach the engine as the bot's move.
   *
   * Return no moves to say the seat waits (#1537): at the root the bot makes
   * no move and is asked again when the game changes, or when a
   * `game.stepOpenFor()` read made while listing says the seat's moves have,
   * so a bot can hold out for an action the step clock still refuses. Below
   * the root the seat has no move at that position.
   *
   * @param game - The search's copy of the game at this position
   * @param seat - The seat whose moves are listed, which is not always the bot's
   * @param listMoves - Lists every move the search would otherwise consider, on first call
   * @returns The moves to search for `seat`
   */
  candidateMoves?: (game: Game, seat: number, listMoves: () => BotMove[]) => BotMove[];

  /**
   * Optional function to map the chosen move to its target element for hint and
   * heatmap anchoring. Return an `ElementRef` (id/notation/name) identifying the
   * destination cell so the overlay can highlight the right board element.
   *
   * Defaults to common destination arg-name extraction at the session layer
   * (tries `to`, `destination`, `target`, `square`, `cell`, `position` in order).
   * Provide this override when the game uses non-standard arg names.
   *
   * @param move - The chosen move from the MCTS search, in wire form: a `chooseFrom` element is `{ id, className }`
   * @returns The target element reference, or `undefined` when the move has no target
   */
  hintTargetFromMove?: (move: BotMove) => ElementRef | undefined;

  /**
   * Optional function for dynamic UCT exploration constant based on game state.
   * Called once per move selection (not per tree node) for performance.
   *
   * Default: Math.sqrt(2) ≈ 1.41, theoretically optimal for minimax.
   * Higher values (e.g., 1.8-2.0) favor exploration - better for early game.
   * Lower values (e.g., 0.8-1.0) favor exploitation - better for late game.
   *
   * Example phase-based tuning:
   * - Early game (0-30% filled): C=1.8 (explore diverse strategies)
   * - Mid game (30-70% filled): C=sqrt(2) (balanced)
   * - Late game (70%+ filled): C=1.0 (focus on winning lines)
   *
   * @param game - Current game state
   * @param playerIndex - Which player the bot is (1-indexed position)
   * @returns UCT exploration constant (typical range: 0.5 to 2.0)
   */
  uctConstant?: (game: Game, playerIndex: number) => number;

  /**
   * Sample a world consistent with the searching seat's information set (#73).
   *
   * Declaring this turns the search into information-set MCTS: a fresh world is
   * sampled once per iteration, the tree is keyed by the seat's move history
   * (not by concrete state) so it survives every re-sample, and a move's
   * statistics end up averaged over the worlds the seat might be in.
   *
   * Without it the bot searches only the moves it can resolve from what it can
   * see, and drops the rest (`NotSimulableError`). That stays the default, and
   * a game with no hidden state pays nothing for this hook existing.
   *
   * One cost comes with declaring it, and it is inherent rather than
   * incidental: the root searches the UNION of the moves every sampled world
   * offers rather than a capped sample of one world's.
   *
   * @see DeterminizeSampler for the contract every sampler must keep.
   */
  determinize?: DeterminizeSampler;
}

/**
 * Default bot configuration
 */
export const DEFAULT_CONFIG: BotConfig = {
  iterations: 300,
  playoutDepth: 3,
  async: true,
  timeout: 2000,
};

/**
 * Preset difficulty levels
 *
 * With objectives-based evaluation:
 * - playoutDepth controls how many random moves to simulate before evaluating
 * - Higher playoutDepth helps discover forcing sequences but takes longer
 * - Higher iterations explore more of the search space
 * - Timeout acts as safety net for large branching factors
 */
export const DIFFICULTY_PRESETS = {
  easy: { iterations: 100, playoutDepth: 2, timeout: 1000 },
  medium: { iterations: 300, playoutDepth: 3, timeout: 1500 },
  hard: { iterations: 500, playoutDepth: 4, timeout: 2000, parallel: 2 },
} satisfies Record<string, Partial<BotConfig>>;

/**
 * Difficulty level type
 */
export type DifficultyLevel = keyof typeof DIFFICULTY_PRESETS;
