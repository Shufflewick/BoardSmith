import type {
  Game,
  GameClass,
  FlowState,
  ActionDefinition,
  Selection,
  FollowUpAction,
} from '../engine/index.js';
import type { GameStateSnapshot, SeatSnapshot } from '../engine/utils/index.js';
import { canSeatAct, dueSeats, availableActionsForSeat, followUpForSeat } from '../engine/index.js';
import { isElement } from '../engine/element/game-element.js';
import { asElementRefs } from '../engine/element/pick-candidates.js';
import { seatIdOf } from '../engine/element/seat-placeholders.js';
import { createSnapshot, createSeatSnapshot } from '../engine/utils/index.js';
import { acceptsSubmission, enumerateActionMoves } from '../engine/utils/enumerate-moves.js';
import { NotSimulableError } from '../engine/errors.js';
import type {
  BotConfig, BotMove, BotMoveStats, MCTSNode, BotStrategy, Objective, ThreatResponse,
  DeterminizeSampler,
} from './types.js';
import { DEFAULT_CONFIG } from './types.js';
import { applyDeterminization } from './determinization.js';
import { restoreSeatCopy } from './search-copy.js';
import { SeededRandom, mintSeed } from '../utils/random.js';
import { isDevMode } from '../utils/dev.js';

const MAX_SAMPLED_ARGS = 20;

// The tree keeps only the wire form, so it never holds a game copy's elements; views exist only for the game's bot hooks (#1813).
type SeatMoves = { moves: BotMove[]; sampled: boolean; views: Map<BotMove, BotMove> };

// A quarter of a 128 MB Workers isolate, leaving room for the live game, root snapshot, search tree and session (#633).
const SAVED_COPY_BUDGET_BYTES = 32 * 1024 * 1024;

type TreeMove = { move: BotMove; player: number };
type SeatStepMove = { move: BotMove; seat: number; before: { randomState: string; sequence: number } };
type SeatScores = (seat: number) => number;

type SearchMoveOutcome = 'made' | 'refused' | 'refusedAfterChanges';

type SearchSteps = { made: number; scored: number; choseAtRandom: boolean; firstFailure?: string; firstRefusal?: string };

function addSearchSteps(total: SearchSteps, sub: SearchSteps): void {
  total.made += sub.made;
  total.scored += sub.scored;
  total.firstFailure ??= sub.firstFailure;
  total.firstRefusal ??= sub.firstRefusal;
  total.choseAtRandom &&= sub.choseAtRandom;
}

// Never name the search copy element, which the live game does not match (#1808); nested elements use seat ids, as the engine matches them (#1793).
function wireChoice(choice: unknown, seat: number): unknown {
  if (isElement(choice)) return asElementRefs(choice, (element) => element.id);
  return asElementRefs(choice, (element) => seatIdOf(element, seat));
}

function hookViews(moves: BotMove[], views: Map<BotMove, BotMove>): BotMove[] {
  return moves.map((move) => {
    const view = views.get(move);
    if (!view) throw new Error(`The bot lost track of how to show the move ${move.action} to the game's bot hooks. This is a BoardSmith bug; please report it with the game that triggered it.`);
    return view;
  });
}

function refuseUnknownActions(game: Game, names: readonly string[]): void {
  const unknown = names.find((name) => !game.getAction(name));
  if (unknown === undefined) return;
  throw new Error(
    `The bot strategy's candidateMoves: listMoves was asked to leave out "${unknown}", which is not an action of this game. ` +
      'Name the action as the game registers it.',
  );
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && Object.getPrototypeOf(v) === Object.prototype;
}

/**
 * MCTS (Monte-Carlo Tree Search) bot, using UCT:
 * 1. SELECT: Walk tree using UCT formula to find promising leaf
 * 2. EXPAND: Try one unexplored action from that leaf
 * 3. PLAYOUT: Random moves until game ends (up to playoutDepth)
 * 4. BACKPROPAGATE: Update win counts up the tree
 */
export class MCTSBot<G extends Game = Game> {
  private game: G;
  private GameClass: GameClass<G>;
  private gameType: string;
  private playerIndex: number;
  private config: BotConfig;
  private botStrategy?: BotStrategy;
  private objectives?: (game: Game, playerIndex: number) => Record<string, Objective>;
  private threatResponseMoves?: (game: Game, playerIndex: number, availableMoves: BotMove[]) => ThreatResponse;
  private playoutPolicy?: (game: Game, playerIndex: number, availableMoves: BotMove[], rng: () => number) => BotMove;
  private moveOrdering?: (game: Game, playerIndex: number, moves: BotMove[]) => BotMove[];
  private candidateMoves?: BotStrategy['candidateMoves'];
  private uctConstant?: (game: Game, playerIndex: number) => number;
  private determinize?: DeterminizeSampler;
  private rng: SeededRandom;
  private seed?: string;
  private cachedUctC: number = Math.sqrt(2);
  private warnedSeededTruncation = false;
  private searchSteps: SearchSteps = { made: 0, scored: 0, choseAtRandom: false };

  private searchGame: G | null = null;
  private rootSnapshot: SeatSnapshot | null = null;
  private savedCopies = new Map<MCTSNode, string>();
  private savedCopyBytes = 0;
  private savedCopyBudget = SAVED_COPY_BUDGET_BYTES;
  private savedCopiesFull = false;
  private resumedRandomState?: string;
  // resumeSimultaneousAction applies each co-decider's move to the live game at once, so without this baseline a later co-decider would see earlier picks.
  private simultaneousBaseline?: G;
  private simultaneousSeatGames = new Map<number, G>();
  // The first move after the baseline starts from the baseline's own position, so its seat's copy is built only when something reads it (#1940).
  private deferredSeatMove?: SeatStepMove;
  private forcedRootMoves?: BotMove[];
  private preferredRootMoves?: BotMove[];
  private raveTable: Map<string, { visits: number; value: number }> = new Map();

  constructor(
    game: G,
    GameClass: GameClass<G>,
    gameType: string,
    playerIndex: number,
    config: Partial<BotConfig> = {},
    botStrategy?: BotStrategy
  ) {
    this.game = game;
    this.GameClass = GameClass;
    this.gameType = gameType;
    this.playerIndex = playerIndex;
    this.config = { ...DEFAULT_CONFIG, ...config };
    this.botStrategy = botStrategy;
    this.objectives = botStrategy?.objectives;
    this.threatResponseMoves = botStrategy?.threatResponseMoves;
    this.playoutPolicy = botStrategy?.playoutPolicy;
    this.moveOrdering = botStrategy?.moveOrdering;
    this.candidateMoves = botStrategy?.candidateMoves;
    this.uctConstant = botStrategy?.uctConstant;
    this.determinize = botStrategy?.determinize;
    this.seed = this.config.seed;
    this.rng = new SeededRandom(this.config.seed ?? mintSeed());
  }

  /**
   * Why the last {@link play} returned `null`, or `undefined` when it returned
   * a move. Read this to report a stalled seat rather than infer one.
   */
  lastStallReason?: string;

  /**
   * Set when the last {@link play} returned `null` because the game's
   * `candidateMoves` returned no moves for this seat, which says the seat
   * waits. `until` is the host instant, epoch ms, at which a
   * `game.stepOpenFor()` read made while listing those moves answers
   * differently, so a host asks the bot again then; absent when none did.
   */
  lastWait?: { until?: number };

  /**
   * Run MCTS and return the best move, or `null` when this bot's own
   * information state offers nothing to search.
   *
   * `null` is not an error. The search sees only this seat's redacted view,
   * which can leave the seat nothing to search while the real game offers it
   * moves. A `null` stalls that seat alone, and {@link lastStallReason} says
   * why so the host can report it.
   */
  async play(): Promise<BotMove | null> {
    const subSearches = Math.min(this.config.parallel ?? 1, this.config.iterations);
    if (subSearches > 1) return this.playParallel(subSearches);
    const { move } = await this.runSearch();
    this.warnIfStepsWereDropped(this.searchSteps);
    return move;
  }

  /**
   * Run MCTS and return the best move together with per-candidate evaluation stats.
   *
   * Always runs a single search, ignoring `parallel`, because an ensemble of
   * searches loses per-child stats. `stats` may be empty.
   */
  async playWithStats(): Promise<{ move: BotMove | null; stats: BotMoveStats[] }> {
    const { move, root } = await this.runSearch();
    this.warnIfStepsWereDropped(this.searchSteps);
    if (!move || !root) return { move: null, stats: [] };
    const stats: BotMoveStats[] = root.children.map(child => ({
      move: child.parentMove!,
      visits: child.visits,
      value: child.visits > 0 ? child.value / child.visits : 0,
    }));
    return { move, stats };
  }

  private async playParallel(parallelCount: number): Promise<BotMove | null> {
    const iterationsPerSearch = Math.floor(this.config.iterations / parallelCount);
    const deadline = Date.now() + (this.config.timeout ?? 2000);

    const tally = new Map<string, { votes: number; visits: number; move: BotMove }>();
    const entryFor = (move: BotMove) => {
      const key = this.getMoveKey(move);
      let entry = tally.get(key);
      if (!entry) {
        entry = { votes: 0, visits: 0, move };
        tally.set(key, entry);
      }
      return entry;
    };

    const steps: SearchSteps = { made: 0, scored: 0, choseAtRandom: true };

    for (let i = 0; i < parallelCount; i++) {
      // Seeded sub-seeds keep the ensemble reproducible; unseeded bots leave them unseeded so they never warn about a seed nobody set (#329).
      const subConfig: Partial<BotConfig> = {
        ...this.config,
        seed: this.seed === undefined ? undefined : `${this.seed}-parallel-${i}`,
        iterations: iterationsPerSearch,
        timeout: Math.max(0, deadline - Date.now()) / (parallelCount - i),
        parallel: 1,
      };

      const subBot = new MCTSBot(
        this.game,
        this.GameClass,
        this.gameType,
        this.playerIndex,
        subConfig,
        this.botStrategy,
      );

      const { move, root } = await subBot.runSearch();
      if (!move || !root) {
        this.lastStallReason = subBot.lastStallReason;
        this.lastWait = subBot.lastWait;
        return null;
      }

      addSearchSteps(steps, subBot.searchSteps);
      entryFor(move).votes++;
      for (const child of root.children) entryFor(child.parentMove!).visits += child.visits;
    }

    this.warnIfStepsWereDropped(steps);
    const entries = [...tally.values()];
    const mostVotes = Math.max(...entries.map(entry => entry.votes));
    const voted = entries.filter(entry => entry.votes === mostVotes);
    const mostVisits = Math.max(...voted.map(entry => entry.visits));
    return this.rng.pick(voted.filter(entry => entry.visits === mostVisits)).move;
  }

  private async runSearch(): Promise<{ move: BotMove | null; root: MCTSNode | null }> {
    // Safe on the live game: these checks read only structural flow state, never an opponent's hidden attributes.
    const liveFlowState = this.game.getFlowState();
    if (!liveFlowState?.awaitingInput) {
      throw new Error('Game is not awaiting input');
    }

    if (!canSeatAct(liveFlowState, this.playerIndex)) {
      throw new Error(`Not bot's turn (player ${this.playerIndex})`);
    }
    this.searchSteps = { made: 0, scored: 0, choseAtRandom: false };

    // Build the redacted sandbox before the search's listings and hooks: run against this.game they would leak opponents' hidden info into the root decision.
    this.rootSnapshot = this.captureSnapshot();
    this.searchGame = this.restoreGame(this.rootSnapshot, this.rootSnapshot.randomState, true);
    this.dropSavedCopies();
    const flowState = this.searchGame.getFlowState() ?? liveFlowState;

    this.cachedUctC = this.uctConstant?.(this.searchGame, this.playerIndex)
      ?? Math.sqrt(2);

    const listing = this.movesFor(this.searchGame, flowState, this.playerIndex, { sample: false });
    const allMoves = listing.moves;
    this.lastWait = undefined;
    if (allMoves.length === 0 && this.candidateMoves && this.listSeatMoves(this.searchGame, flowState, this.playerIndex, { sample: false }).moves.length > 0) {
      this.lastWait = { ...(this.searchGame._reofferAt !== undefined && { until: this.searchGame._reofferAt }) };
      this.lastStallReason =
        `The bot strategy's candidateMoves returned no moves for seat ${this.playerIndex}, so the seat waits ` +
        'until the game changes' + (this.lastWait.until === undefined ? '.' : ' or the step clock says its moves have.');
      return { move: null, root: null };
    }
    if (allMoves.length === 0) {
      this.lastStallReason =
        `Seat ${this.playerIndex} has no move it can search from its own information state. ` +
        `The authoritative game may well offer this seat moves — per-seat redaction can empty ` +
        `the choice list the seat's only action draws from, and the bot searches the redacted ` +
        `view by design. This seat is stalled; the rest of the table is not.`;
      return { move: null, root: null };
    }
    this.lastStallReason = undefined;

    if (allMoves.length === 1 && (!this.determinize || this.realGameOffersOnly(allMoves[0], liveFlowState))) {
      const root = this.createNode(flowState, null, null, allMoves, this.playerIndex, listing.sampled, listing.views);
      return { move: allMoves[0], root };
    }

    let moves: BotMove[];
    this.forcedRootMoves = undefined;
    this.preferredRootMoves = undefined;

    const threatResponse = this.threatResponseMoves?.(this.searchGame, this.playerIndex, hookViews(allMoves, listing.views));
    const listed = threatResponse?.moves.length
      ? this.fromHook(threatResponse.moves, listing.views, this.searchGame, this.playerIndex)
      : undefined;
    if (listed && threatResponse?.urgent) {
      // Kept so the per-world root refresh cannot widen the root back to every move and undo the game's mandatory block (#73).
      this.forcedRootMoves = listed;
      moves = listed;
    } else if (listed) {
      this.preferredRootMoves = listed;
      const listedKeys = new Set(listed.map((move) => this.getMoveKey(move)));
      moves = [...listed, ...this.sampleRootMoves(allMoves).filter((move) => !listedKeys.has(this.getMoveKey(move)))];
    } else {
      moves = this.sampleRootMoves(allMoves);
    }

    this.raveTable.clear();

    const root = this.createNode(flowState, null, null, moves, this.playerIndex, listing.sampled || (!this.forcedRootMoves && moves.length < allMoves.length), listing.views);
    root.untriedMoves = this.preferListedRootMoves(root.untriedMoves);

    const startTime = Date.now();
    const timeout = this.config.timeout ?? 2000;
    let completedIterations = 0;

    for (let i = 0; i < this.config.iterations; i++) {
      if (Date.now() - startTime > timeout) {
        break;
      }
      completedIterations = i + 1;

      const selection = this.selectWithPath(root);

      const child = selection.spoiled ? null : this.expandIncremental(selection.leaf, selection.onTurn);

      const playout = child ? this.playoutIncremental() : null;

      if (child && playout) {
        const { leaf, treeMoves } = selection;
        if (child !== leaf && child.parentMove) {
          treeMoves.push({ move: child.parentMove, player: leaf.currentPlayer });
        }

        this.backpropagate(child, playout.score, playout.playoutMoves, treeMoves);
        this.searchSteps.scored++;
      }
      // Re-sampling per playout, not per move, makes the tree's statistics describe the seat's uncertainty instead of one drawn world (#73).
      if (this.determinize) this.resumeSearchGame(undefined, true);

      // In a Cloudflare Worker Date.now() is frozen during sync work and setTimeout(0) does not advance it; scheduler.wait(0) does, so the timeout can fire.
      if (this.config.async) {
        const sched = (globalThis as { scheduler?: { wait?: (ms: number) => Promise<void> } }).scheduler;
        if (sched?.wait) {
          await sched.wait(0);
        } else {
          const schedule = typeof setImmediate !== 'undefined'
            ? setImmediate
            : (fn: () => void) => setTimeout(fn, 0);
          await new Promise(resolve => schedule(resolve));
        }
      }
    }

    this.warnIfSeededSearchWasTruncated(completedIterations, timeout);
    this.searchSteps.made = completedIterations;
    this.searchSteps.choseAtRandom = root.children.length === 0;

    this.searchGame = null;
    this.rootSnapshot = null;
    this.dropSavedCopies();

    if (root.children.length === 0) {
      return { move: this.rng.pick(moves), root };
    }

    if (this.config.debug) {
      const proven = root.children.filter(c => this.isProven(c)).length;
      const disproven = root.children.filter(c => this.isDisproven(c)).length;
      const unknown = root.children.length - proven - disproven;
      console.log(`[MCTS] Move selection: ${proven} proven, ${disproven} disproven, ${unknown} unknown of ${root.children.length} children`);
    }

    if (this.config.usePNS !== false) {
      const provenWin = root.children.find(c => this.isProven(c) && c.visits >= 5);
      if (provenWin) {
        if (this.config.debug) {
          console.log(`[MCTS] Selecting proven win!`);
        }
        return { move: provenWin.parentMove!, root };
      }

      const allDisproven = root.children.every(c => this.isDisproven(c) && c.visits >= 5);
      if (allDisproven) {
        const best = root.children.reduce((a, b) => a.visits > b.visits ? a : b);
        return { move: best.parentMove!, root };
      }

      const validChildren = root.children.filter(c => !this.isDisproven(c) || c.visits < 5);
      if (validChildren.length > 0) {
        const best = validChildren.reduce((a, b) => a.visits > b.visits ? a : b);
        return { move: best.parentMove!, root };
      }
    }

    const best = root.children.reduce((a, b) =>
      a.visits > b.visits ? a : b
    );

    return { move: best.parentMove!, root };
  }

  private selectWithPath(root: MCTSNode): {
    leaf: MCTSNode;
    treeMoves: TreeMove[];
    spoiled: boolean;
    onTurn: boolean;
  } {
    const treeMoves: TreeMove[] = [];
    let node = root;
    if (!this.determinize) {
      const resumed = this.deepestSavedCopy(root);
      node = resumed.node;
      treeMoves.push(...resumed.treeMoves);
      this.resumeSearchGame(resumed.copy);
    }

    let onTurn = this.turnMatchesWorld(node);
    while (onTurn) {
      this.saveCopyOf(node);
      const eligible = this.eligibleChildrenForWorld(node);
      if (node.untriedMoves.length > 0 || eligible.length === 0) break;
      const child = this.selectChild(node, eligible);
      const outcome = this.applyMoveToSearchGame(child);
      if (outcome === 'refusedAfterChanges') return { leaf: node, treeMoves, spoiled: true, onTurn: false };
      if (outcome === 'refused') break;
      treeMoves.push({ move: child.parentMove!, player: node.currentPlayer });
      node = child;
      onTurn = this.turnMatchesWorld(node);
    }
    return { leaf: node, treeMoves, spoiled: false, onTurn };
  }

  // Who moves next is a fact of the world the moves were made in: under a sampler or random moves the same path can pass the turn differently (#421).
  private turnMatchesWorld(node: MCTSNode): boolean {
    const live = this.worldFlowState();
    if (Boolean(live.complete) !== Boolean(node.flowState.complete)) return false;
    if (live.complete) return true;
    if (node.parent === null) return canSeatAct(live, node.currentPlayer);
    const next = this.seatToMove(live);
    return next.seat === node.currentPlayer && (next.moves.length > 0) === (node.allMoves.length > 0);
  }

  private worldFlowState(): FlowState {
    const state = this.searchGame?.getFlowState();
    if (!state) {
      throw new Error(
        'The bot has no game position to search: its search copy of the game has no flow. ' +
          'This is a BoardSmith bug; please report it with the game that triggered it.',
      );
    }
    return state;
  }

  private eligibleChildrenForWorld(node: MCTSNode): MCTSNode[] {
    if (!this.determinize) return node.children;
    const legal = this.refreshNodeForWorld(node);
    const eligible = node.children.filter(
      (child) => child.parentMove && legal.has(this.getMoveKey(child.parentMove)),
    );
    for (const child of eligible) child.availability++;
    return eligible;
  }

  // A forced root is asked of the world move by move, since a random sample of the world's moves may leave a forced move out (#1391).
  private refreshNodeForWorld(node: MCTSNode): Set<string> {
    const live = this.worldFlowState();
    const root = node.parent === null;
    const forced = root ? this.forcedRootMoves : undefined;
    const preferred = root ? (this.preferredRootMoves ?? []) : [];
    const allows = (move: BotMove) => this.worldAllows(live, node.currentPlayer, move);
    const legalMoves = live.complete
      ? []
      : forced
        ? forced.filter(allows)
        : [...preferred.filter(allows), ...this.takeInWorldMoves(node, this.movesFor(this.searchGame!, live, node.currentPlayer, { sample: true }))];
    const legal = new Set(legalMoves.map((move) => this.getMoveKey(move)));

    const explored = new Set(
      node.children.map((child) => this.getMoveKey(child.parentMove!)),
    );
    const untried = node.allMoves.filter((move) => {
      const key = this.getMoveKey(move);
      return legal.has(key) && !explored.has(key) && !node.refusedMoveKeys.has(key);
    });
    node.untriedMoves = root ? this.preferListedRootMoves(untried) : untried;

    return legal;
  }

  private takeInWorldMoves(node: MCTSNode, listing: SeatMoves): BotMove[] {
    node.sampled ||= listing.sampled;
    const known = new Set(node.allMoves.map((move) => this.getMoveKey(move)));
    for (const move of listing.moves) {
      const key = this.getMoveKey(move);
      if (known.has(key)) continue;
      known.add(key);
      node.allMoves.push(move);
    }
    return listing.moves;
  }

  // Proof numbers only set solved children aside: blending them into the score let a count of expanded leaves outweigh the evaluation (#316).
  private selectChild(node: MCTSNode, candidates: MCTSNode[] = node.children): MCTSNode {
    const C = this.cachedUctC;
    const k = 500;
    const usePNS = this.config.usePNS !== false;

    let eligibleChildren = candidates;
    if (usePNS) {
      eligibleChildren = candidates.filter(child => {
        if (child.visits < 5) return true;
        return child.solvedWinners === null || child.solvedWinners.includes(node.currentPlayer);
      });
      if (eligibleChildren.length === 0) {
        eligibleChildren = candidates;
      }
    }

    let best = eligibleChildren[0];
    let bestScore = -Infinity;

    for (const child of eligibleChildren) {
      const visits = child.visits + 1e-6;
      const exploitation = child.value / visits;
      // Under determinization explore against availability, or a move only some worlds offer is starved by moves every world offers (#73).
      const offered = this.determinize ? child.availability : node.visits;
      const exploration = C * Math.sqrt(Math.log(offered + 1) / visits);

      // RAVE blends into the value only; exploration stays whole so one unlucky sample cannot starve a move (#732).
      let value = exploitation;
      if (this.config.useRAVE !== false && child.parentMove) {
        const raveEntry = this.raveTable.get(this.raveKey(child.parentMove, node.currentPlayer));
        if (raveEntry && raveEntry.visits > 0) {
          const beta = Math.sqrt(k / (3 * visits + k));
          value = (1 - beta) * exploitation + beta * raveEntry.value;
        }
      }
      const score = value + exploration;

      if (score > bestScore) {
        bestScore = score;
        best = child;
      }
    }
    return best;
  }

  private applyMoveToSearchGame(node: MCTSNode): SearchMoveOutcome {
    return this.makeSearchMove(node.parentMove!, node.parent!.currentPlayer).outcome;
  }

  // The caller passes the seat the move was listed for; recomputing it here once made a move listed for one seat as another (#522).
  private makeSearchMove(move: BotMove, seat: number): { outcome: SearchMoveOutcome; flowState: FlowState } {
    const game = this.searchGame!;
    this.enterSimultaneousStep(this.worldFlowState());
    const before = { randomState: game.getRandomState(), sequence: game._ctx.sequence };
    let flowState: FlowState;
    try {
      flowState = game.continueFlow(move.action, this.rebindArgs(move.args), seat);
    } catch (error) {
      this.searchSteps.firstFailure ??= error instanceof Error ? error.message : String(error);
      return { outcome: 'refusedAfterChanges', flowState: this.worldFlowState() };
    }
    if (flowState.actionError === undefined) {
      return { outcome: this.makeInSeatGame(move, seat, flowState, before) ? 'made' : 'refusedAfterChanges', flowState };
    }
    if (!flowState.actionPartiallyApplied) {
      this.searchSteps.firstRefusal ??= flowState.actionError;
      return { outcome: 'refused', flowState };
    }
    this.searchSteps.firstFailure ??= flowState.actionError;
    return { outcome: 'refusedAfterChanges', flowState };
  }

  private expandIncremental(node: MCTSNode, onTurn: boolean): MCTSNode | null {
    if (node.untriedMoves.length === 0 || node.flowState.complete || !onTurn) {
      return node;
    }

    const move = node.untriedMoves.shift()!;

    const { outcome, flowState } = this.makeSearchMove(move, node.currentPlayer);
    if (outcome !== 'made') {
      node.refusedMoveKeys.add(this.getMoveKey(move));
      return outcome === 'refused' ? node : null;
    }

    const next = this.seatToMove(flowState);

    const child = this.createNode(flowState, node, move, next.moves, next.seat, next.sampled, next.views);
    node.children.push(child);

    return child;
  }

  private playoutIncremental(): { score: SeatScores; playoutMoves: Array<{ move: BotMove; player: number }> } | null {
    const playoutMoves: Array<{ move: BotMove; player: number }> = [];

    if (!this.searchGame) {
      return { score: () => 0.5, playoutMoves };
    }

    let flowState = this.worldFlowState();
    let depth = 0;

    while (!flowState.complete && depth < this.config.playoutDepth) {
      const { seat: currentPlayer, moves, views } = this.seatToMove(flowState);
      if (moves.length === 0) {
        break;
      }

      let move: BotMove;

      if (this.playoutPolicy) {
        const picked = this.playoutPolicy(this.searchGame, currentPlayer, hookViews(moves, views), () => this.rng.next());
        [move] = this.fromHook([picked], views, this.searchGame, currentPlayer);
      } else {
        move = this.rng.pick(moves);
      }

      const made = this.makeSearchMove(move, currentPlayer);
      if (made.outcome === 'refusedAfterChanges') return null;
      if (made.outcome === 'refused') break;
      flowState = made.flowState;

      playoutMoves.push({ move, player: currentPlayer });
      depth++;
    }

    // No evaluation cache (#315): a key correct for every game must cover the whole board and cost more than the evaluations it saved.
    const score = this.evaluateTerminalFromGame(this.searchGame, flowState);
    return { score, playoutMoves };
  }

  private backpropagate(
    node: MCTSNode | null,
    result: SeatScores,
    playoutMoves: TreeMove[],
    treeMoves: TreeMove[],
  ): void {
    if (this.config.useRAVE !== false) {
      const allMoves = [...treeMoves, ...playoutMoves];
      for (const { move, player } of allMoves) {
        const key = this.raveKey(move, player);

        const moveValue = result(player);

        const entry = this.raveTable.get(key);
        if (entry) {
          entry.visits++;
          entry.value = entry.value + (moveValue - entry.value) / entry.visits;
        } else {
          this.raveTable.set(key, { visits: 1, value: moveValue });
        }
      }
    }

    while (node !== null) {
      node.visits++;
      node.value += result(node.parent?.currentPlayer ?? this.playerIndex);

      if (this.config.usePNS !== false) {
        this.updateSolved(node);
      }

      node = node.parent;
    }
  }

  private deepestSavedCopy(root: MCTSNode): { node: MCTSNode; treeMoves: TreeMove[]; copy?: string } {
    const treeMoves: TreeMove[] = [];
    let node = root;
    let copy: string | undefined;
    while (node.untriedMoves.length === 0 && node.children.length > 0) {
      const child = this.selectChild(node);
      const childCopy = this.savedCopies.get(child);
      if (childCopy === undefined) break;
      treeMoves.push({ move: child.parentMove!, player: node.currentPlayer });
      node = child;
      copy = childCopy;
    }
    return { node, treeMoves, copy };
  }

  // A full restore is the only rollback: element moves splice children directly and property writes are plain assignments, so nothing else undoes a move.
  private resumeSearchGame(copy?: string, sampleWorld = false): void {
    if (!this.rootSnapshot || !this.searchGame) return;
    const rngState = this.searchGame.getRandomState();
    this.searchGame = this.restoreGame(copy === undefined ? this.rootSnapshot : JSON.parse(copy), rngState, sampleWorld);
    this.resumedRandomState = rngState;
    this.startSimultaneousStep(undefined);
  }

  // No copy where a move on the way drew randomness or under a sampler: the next step draws differently, so the position would not stand for this node.
  private saveCopyOf(node: MCTSNode): void {
    if (!this.shouldSaveCopyOf(node)) return;
    const copy = JSON.stringify(createSnapshot(this.searchGame!, this.gameType, [], this.seed));
    // V8 keeps a string of Latin-1 characters at one byte each, and any other at two.
    const bytes = /[^\x00-\xff]/.test(copy) ? copy.length * 2 : copy.length;
    if (this.savedCopyBytes + bytes > this.savedCopyBudget) {
      this.savedCopiesFull = true;
      return;
    }
    this.savedCopies.set(node, copy);
    this.savedCopyBytes += bytes;
  }

  private shouldSaveCopyOf(node: MCTSNode): boolean {
    if (this.determinize || this.savedCopiesFull || node.parent === null || this.savedCopies.has(node)) return false;
    if (this.searchGame!.getRandomState() !== this.resumedRandomState) return false;
    const flow = this.worldFlowState();
    return !flow.complete && !flow.awaitingPlayers?.length;
  }

  private dropSavedCopies(): void {
    this.savedCopies.clear();
    this.savedCopyBytes = 0;
    this.savedCopiesFull = false;
  }

  private sampleWorld(game: Game): void {
    if (!this.determinize) return;
    applyDeterminization(
      game,
      this.playerIndex,
      this.determinize,
      () => this.rng.next(),
    );
  }

  // Stored tree moves hold elements from an earlier search game; passing one to the flow would splice a foreign object in and duplicate its id.
  private rebindArgs(args: Record<string, unknown>, game: G | null = this.searchGame): Record<string, unknown> {
    if (!game) return args;
    const rebind = (v: unknown): unknown => {
      if (isElement(v)) return game.getElementById(v.id) ?? v;
      if (Array.isArray(v)) return v.map(rebind);
      if (isPlainObject(v)) {
        return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, rebind(x)]));
      }
      return v;
    };
    return Object.fromEntries(Object.entries(args).map(([k, v]) => [k, rebind(v)]));
  }

  private raveKey(move: BotMove, player: number): string {
    return `${player}:${this.getMoveKey(move)}`;
  }

  // Elements are keyed by id, not subtree, so a move keeps one key in every sampled world (#876).
  private getMoveKey(move: BotMove): string {
    const keyOf = (v: unknown): unknown => {
      if (isElement(v)) return { elementId: v.id };
      if (Array.isArray(v)) return v.map(keyOf);
      if (isPlainObject(v)) {
        return Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, x]) => [k, keyOf(x)]));
      }
      return v;
    };
    return `${move.action}:${JSON.stringify(keyOf(move.args))}`;
  }

  private seatToMove(flowState: FlowState): { seat: number } & SeatMoves {
    const due = flowState.complete ? [] : dueSeats(flowState);
    for (const seat of due) {
      const listing = this.movesFor(this.searchGame!, flowState, seat, { sample: true });
      if (listing.moves.length > 0) return { seat, ...listing };
    }
    return { seat: this.playerIndex, moves: [], sampled: false, views: new Map() };
  }

  private movesFor(game: G, flowState: FlowState, seat: number, options: { sample: boolean }): SeatMoves {
    const enumerationGame: G = this.inPlayedSimultaneousStep(flowState)
      ? this.seatGameInStep(seat) ?? this.simultaneousBaseline!
      : game;
    const listings = new Map<string, SeatMoves>();
    const list = (except: readonly string[] = []): SeatMoves => {
      const key = JSON.stringify([...except].sort());
      let listing = listings.get(key);
      if (!listing) {
        refuseUnknownActions(enumerationGame, except);
        listing = this.listSeatMoves(enumerationGame, flowState, seat, options, except);
        listings.set(key, listing);
      }
      return listing;
    };
    if (!this.candidateMoves) return list();

    // Every listing goes through the game's candidateMoves; an empty list means the seat waits here (#1387, #1537).
    const picked = this.candidateMoves(enumerationGame, seat, (listOptions) => {
      const listing = list(listOptions?.except);
      return hookViews(listing.moves, listing.views);
    });
    const listed = [...listings.values()];
    const views = listed.length === 1 ? listed[0].views : new Map(listed.flatMap((listing) => [...listing.views]));
    return { moves: this.fromHook(picked, views, enumerationGame, seat), sampled: listed.some((listing) => listing.sampled), views };
  }

  // One sampled world offering a single move says nothing about the others (#73), but the real game's list is the seat's own: its action panel shows it (#1930).
  private realGameOffersOnly(move: BotMove, liveFlowState: FlowState): boolean {
    const real = this.listSeatMoves(this.game, liveFlowState, this.playerIndex, { sample: false }).moves;
    return real.length === 1 && this.getMoveKey(real[0]) === this.getMoveKey(move);
  }

  private listSeatMoves(enumerationGame: G, flowState: FlowState, seat: number, options: { sample: boolean }, except: readonly string[] = []): SeatMoves {
    // Player and action definitions must come from the same game instance the args are enumerated against: their closures are bound to it.
    const player = enumerationGame.getPlayer(seat);
    if (!player) {
      throw new Error(
        `The bot was asked for the moves of seat ${seat}, which this game does not have. ` +
          'This is a BoardSmith bug; please report it with the game that triggered it.',
      );
    }

    const moves: BotMove[] = [];
    const views = new Map<BotMove, BotMove>();
    let sampled = false;
    const add = (actionDef: ActionDefinition, followUp?: FollowUpAction) => {
      const sampleAboveBudget = { count: MAX_SAMPLED_ARGS, random: this.rng, onSampled: () => { sampled = true; } };
      const listed = enumerateActionMoves(enumerationGame, actionDef, player, { followUp, sampleAboveBudget })
        .map((args) => {
          const move = { action: actionDef.name, args: this.serializeArgs(args, actionDef.selections, (choice) => wireChoice(choice, seat)) };
          views.set(move, { action: actionDef.name, args: this.serializeArgs(args, actionDef.selections, (choice) => choice) });
          return move;
        });
      const cut = options.sample && listed.length > MAX_SAMPLED_ARGS;
      sampled ||= cut;
      moves.push(...(cut ? this.rng.shuffle(listed).slice(0, MAX_SAMPLED_ARGS) : listed));
    };

    for (const actionName of availableActionsForSeat(flowState, seat)) {
      const actionDef = enumerationGame.getAction(actionName);
      if (actionDef && !except.includes(actionName)) add(actionDef);
    }
    const followUp = followUpForSeat(flowState, seat);
    const followUpDef = followUp && !except.includes(followUp.action) && enumerationGame.getAction(followUp.action);
    if (followUp && followUpDef) add(followUpDef, followUp);

    return { moves, sampled, views };
  }

  private worldAllows(flowState: FlowState, seat: number, move: BotMove): boolean {
    const game = this.searchGame!;
    const action = game.getAction(move.action);
    const player = game.getPlayer(seat);
    const offered = availableActionsForSeat(flowState, seat).includes(move.action)
      || followUpForSeat(flowState, seat)?.action === move.action;
    if (!action || !player || !offered || game.getActionRefusalReason(action, player)) return false;
    try {
      return acceptsSubmission(game, move.action, seat, this.rebindArgs(move.args));
    } catch (error) {
      if (error instanceof NotSimulableError) return false;
      throw error;
    }
  }

  private preferListedRootMoves(moves: BotMove[]): BotMove[] {
    if (!this.preferredRootMoves) return moves;
    const rankOf = new Map(this.preferredRootMoves.map((move, at) => [this.getMoveKey(move), at]));
    return moves
      .map((move) => ({ move, rank: rankOf.get(this.getMoveKey(move)) ?? rankOf.size }))
      .sort((a, b) => a.rank - b.rank)
      .map(({ move }) => move);
  }

  private sampleRootMoves(moves: BotMove[]): BotMove[] {
    return moves.length > MAX_SAMPLED_ARGS ? this.rng.shuffle(moves).slice(0, MAX_SAMPLED_ARGS) : moves;
  }

  private enterSimultaneousStep(flowState: FlowState): void {
    if (this.inPlayedSimultaneousStep(flowState)) return;
    this.startSimultaneousStep(flowState.awaitingPlayers?.length ? this.cloneSearchGame(this.searchGame!) : undefined);
  }

  private startSimultaneousStep(baseline: G | undefined): void {
    this.simultaneousBaseline = baseline;
    this.simultaneousSeatGames.clear();
    this.deferredSeatMove = undefined;
  }

  private inPlayedSimultaneousStep(flowState: FlowState): boolean {
    return Boolean(flowState.awaitingPlayers?.length && flowState.moveCount && this.simultaneousBaseline);
  }

  // A draw from state another seat changed in the step (a shared deck) can differ from the world's, so the world may refuse later moves listed here.
  private makeInSeatGame(move: BotMove, seat: number, flowState: FlowState, before: SeatStepMove['before']): boolean {
    if (!this.inPlayedSimultaneousStep(flowState)) return true;
    if (this.simultaneousSeatGames.size === 0 && !this.deferredSeatMove) {
      this.deferredSeatMove = { move, seat, before };
      return true;
    }
    const seatGame = this.seatGameInStep(seat) ?? this.cloneSearchGame(this.simultaneousBaseline!);
    this.simultaneousSeatGames.set(seat, seatGame);
    const failure = this.playInSeatGame(seatGame, { move, seat, before });
    if (failure === undefined) return true;
    this.searchSteps.firstFailure ??= failure;
    return false;
  }

  private seatGameInStep(seat: number): G | undefined {
    const deferred = this.deferredSeatMove;
    if (deferred?.seat === seat) {
      this.deferredSeatMove = undefined;
      const seatGame = this.cloneSearchGame(this.simultaneousBaseline!);
      this.simultaneousSeatGames.set(seat, seatGame);
      const failure = this.playInSeatGame(seatGame, deferred);
      if (failure !== undefined) {
        throw new Error(
          `The bot's copy of seat ${seat}'s game refused a move its search game accepted from the same position: ${failure}. ` +
            'This is a BoardSmith bug; please report it with the game that triggered it.',
        );
      }
    }
    return this.simultaneousSeatGames.get(seat);
  }

  private playInSeatGame(seatGame: G, { move, seat, before }: SeatStepMove): string | undefined {
    seatGame.setRandomState(before.randomState);
    seatGame._ctx.sequence = before.sequence;
    try {
      return seatGame.continueFlow(move.action, this.rebindArgs(move.args, seatGame), seat).actionError;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  }

  private cloneSearchGame(game: G): G {
    const snapshot = createSnapshot(game, this.gameType, [], this.seed);
    return this.restoreGame(snapshot);
  }

  private fromHook(picked: BotMove[], views: Map<BotMove, BotMove>, game: Game, seat: number): BotMove[] {
    const shownAs = new Map([...views].map(([move, view]) => [view, move]));
    return picked.map((view) => {
      const known = shownAs.get(view);
      if (known) return known;
      const selections = game.getAction(view.action)?.selections ?? [];
      const move = { action: view.action, args: this.serializeArgs(view.args, selections, (choice) => wireChoice(choice, seat)) };
      views.set(move, view);
      return move;
    });
  }

  private serializeChoice(choice: unknown, selection: Selection, chooseFromValue: (choice: unknown) => unknown): unknown {
    if (selection.type === 'element' || selection.type === 'elements') {
      return isElement(choice) ? choice.id : choice;
    }
    return chooseFromValue(choice);
  }

  // chooseElement picks stay bare numeric ids on purpose (#685): game bot hooks and the hint and heatmap fallbacks read them as numbers. Do not merge.
  private serializeArgs(
    args: Record<string, unknown>,
    selections: Selection[],
    chooseFromValue: (choice: unknown) => unknown,
  ): Record<string, unknown> {
    const serialized: Record<string, unknown> = {};

    for (const [key, value] of Object.entries(args)) {
      const selection = selections.find(s => s.name === key);
      if (!selection) {
        serialized[key] = value;
        continue;
      }

      if (Array.isArray(value)) {
        serialized[key] = value.map(v => this.serializeChoice(v, selection, chooseFromValue));
      } else {
        serialized[key] = this.serializeChoice(value, selection, chooseFromValue);
      }
    }

    return serialized;
  }

  // Redacted per-seat view so the search never sees hidden info, reseeded so it samples chance instead of reading the real game's next draws (#776).
  private captureSnapshot(): SeatSnapshot {
    return createSeatSnapshot(this.game, this.gameType, this.seed, { forSeat: this.playerIndex, reseed: String(this.rng.next()) });
  }

  private restoreGame(snapshot: GameStateSnapshot, randomState = snapshot.randomState, sampleWorld = false): G {
    return restoreSeatCopy(this.GameClass, snapshot, this.playerIndex, randomState, sampleWorld ? (game) => this.sampleWorld(game) : undefined);
  }

  private createNode(
    flowState: FlowState,
    parent: MCTSNode | null,
    parentMove: BotMove | null,
    allMoves: BotMove[],
    currentPlayer: number,
    sampled: boolean,
    views: Map<BotMove, BotMove>,
  ): MCTSNode {
    let untriedMoves: BotMove[];
    if (this.moveOrdering && this.searchGame) {
      const ordered = this.moveOrdering(this.searchGame, this.playerIndex, hookViews(allMoves, views));
      untriedMoves = this.fromHook(ordered, views, this.searchGame, currentPlayer);
    } else {
      untriedMoves = [...allMoves];
    }

    return {
      flowState,
      parent,
      parentMove,
      children: [],
      allMoves: allMoves,
      untriedMoves,
      visits: 0,
      value: 0,
      // Not flowState.currentPlayer, which a simultaneous step never advances (#321, #522).
      currentPlayer,
      solvedWinners: this.terminalWinners(flowState),
      sampled,
      availability: 0,
      refusedMoveKeys: new Set(),
    };
  }

  private terminalWinners(flowState: FlowState): readonly number[] | null {
    if (!flowState.complete || !this.searchGame || this.determinize) return null;
    if (this.searchGame.getRandomState() !== this.resumedRandomState) return null;
    if (this.searchGame.isDraw()) return null;
    return this.searchGame.getWinners().map(p => p.seat);
  }

  private isProven(node: MCTSNode): boolean {
    return node.solvedWinners?.includes(this.playerIndex) === true;
  }

  private isDisproven(node: MCTSNode): boolean {
    return node.solvedWinners !== null && !node.solvedWinners.includes(this.playerIndex);
  }

  private updateSolved(node: MCTSNode): void {
    if (node.children.length === 0) return;
    const solved = node.children.filter(c => c.solvedWinners !== null);
    const wins = solved.filter(c => c.solvedWinners!.includes(node.currentPlayer));
    const allSolved = !node.sampled && node.untriedMoves.length === 0 && solved.length === node.children.length;
    const taken = wins.length > 0 ? wins : allSolved ? solved : [];
    const agree = taken.length > 0 && (taken.every(c => this.isProven(c)) || !taken.some(c => this.isProven(c)));
    node.solvedWinners = agree
      ? taken[0].solvedWinners!.filter(seat => taken.every(c => c.solvedWinners!.includes(seat)))
      : null;
  }

  private evaluateTerminalFromGame(game: Game, flowState: FlowState): SeatScores {
    if (!flowState.complete) {
      if (this.objectives) {
        const objectives = this.objectives(game, this.playerIndex);
        let totalScore = 0;
        let maxPossibleScore = 0;
        let minPossibleScore = 0;

        for (const [name, obj] of Object.entries(objectives)) {
          if (obj.weight > 0) {
            maxPossibleScore += obj.weight;
          } else {
            minPossibleScore += obj.weight;
          }
          const achieved = obj.checker(game, this.playerIndex);
          totalScore += obj.weight * achieved;
        }

        const scoreRange = maxPossibleScore - minPossibleScore;
        if (scoreRange === 0) return () => 0.5;

        const normalized = (totalScore - minPossibleScore) / scoreRange;
        const result = 0.1 + normalized * 0.8;

        return seat => this.botStrategy?.sharedObjectives || seat === this.playerIndex ? result : 1 - result;
      }
      return () => 0.5;
    }

    if (game.isDraw()) return () => 0.5;
    const winners = game.getWinners().map(p => p.seat);
    return seat => winners.includes(seat) ? 1 : 0;
  }

  // timeout is wall-clock, so a truncated seeded search is not reproducible across machines or load; warn rather than stay silent.
  private warnIfSeededSearchWasTruncated(completedIterations: number, timeout: number): void {
    if (this.warnedSeededTruncation) return;
    if (this.seed === undefined) return;
    if (completedIterations >= this.config.iterations) return;

    this.warnedSeededTruncation = true;
    console.warn(
      `[BoardSmith] MCTS bot (seed "${this.seed}") ran ${completedIterations} of `
      + `${this.config.iterations} requested iterations before hitting its ${timeout}ms `
      + 'timeout, so this move is NOT reproducible — the same seed will pick a different '
      + 'move on a faster/slower machine. Pass `timeout: Infinity` to bound the search by '
      + 'iterations alone, or lower `iterations` so the search finishes within the timeout.',
    );
  }

  private warnIfStepsWereDropped({ made, scored, choseAtRandom, firstFailure, firstRefusal }: SearchSteps): void {
    const dropped = made - scored;
    if (!isDevMode() || made === 0) return;
    if (dropped * 2 < made) {
      if (choseAtRandom && firstRefusal !== undefined) {
        console.warn(
          `[BoardSmith] MCTS bot for seat ${this.playerIndex}: the game refused every move the bot tried, `
          + 'so the bot chose its move at random. The first refusal said:\n\n'
          + `  ${firstRefusal}\n\n`
          + 'The game offered these moves and then refused them when they were made. When an action\'s '
          + '`execute` returns `success: false` for a choice it offers, move that rule into the action\'s '
          + '`validate` or its choices, so the move is never offered.',
        );
      }
      return;
    }
    console.warn(
      `[BoardSmith] MCTS bot for seat ${this.playerIndex}: ${dropped} of ${made} search steps were thrown away, `
      + 'because a move changed the game and then failed. The first one failed with:\n\n'
      + `  ${firstFailure}\n\n`
      + (choseAtRandom ? 'No move at the root could be played through, so the bot chose its move at random.\n\n' : '')
      + 'When the game reads state this seat cannot see (an opponent\'s hand, a face-down deck), declare a '
      + '`determinize` sampler in the game\'s bot strategy so the search can play those moves in a supposed '
      + 'world. See docs/bot-system.md, "Determinization".',
    );
  }
}
