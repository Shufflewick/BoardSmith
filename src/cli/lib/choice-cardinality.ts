import { availableActionsForSeat, type ActionDefinition, type Game, type GameOptions } from '../../engine/index.js';
import { buildActionMetadata } from '../../engine/element/action-metadata.js';
import type { ActionMetadata, MultiSelectBounds, OrderedListBounds } from '../../types/protocol.js';
import { buildActionMenu, levelButtons } from '../../ui/components/auto-ui/action-menu.js';
import { simulateRandomGames } from '../../testing/random-simulation.js';
import { noSeatHasEnabledAction } from '../../sim/play-game.js';
import { createTestWorld, type TestWorld, type TestWorldOptions } from '../../testing/test-world.js';
import { MAX_FLAT_CHOICE_CANDIDATES } from '../../engine/element/action-metadata.js';
import { WorldRefusal, type WorldActionOffer } from '../../world/index.js';
import { SeededRandom } from '../../utils/random.js';
import { simulateReplayCommand } from './replay-command.js';

// Re-exported from the engine so panel, worldBudgets and this audit share one number; boardsmith/world cannot reach src/ui (#170).
export { MAX_FLAT_CHOICE_CANDIDATES } from '../../engine/element/action-metadata.js';

export interface ChoiceStepObservation {
  action: string;
  selection: string;
  candidateCount: number;
  boardAnchored: boolean;
  dependent: boolean;
}

export interface UnboundedChoiceStep {
  action: string;
  selection: string;
  maxCandidates: number;
}

interface ObservableSelection {
  name: string;
  type: string;
  boardRef?: unknown;
  boardRefs?: unknown;
  dependsOn?: unknown;
}

export function observeChoiceStep(
  action: string,
  selection: ObservableSelection,
  candidateCount: number,
): ChoiceStepObservation {
  return {
    action,
    selection: selection.name,
    candidateCount,
    boardAnchored: selection.boardRef !== undefined || selection.boardRefs !== undefined,
    dependent: selection.dependsOn !== undefined,
  };
}

export function findUnboundedChoiceSteps(
  observations: Iterable<ChoiceStepObservation>,
  threshold: number = MAX_FLAT_CHOICE_CANDIDATES,
): UnboundedChoiceStep[] {
  const worst = new Map<string, ChoiceStepObservation>();

  for (const o of observations) {
    const key = `${o.action}\u0000${o.selection}`;
    const seen = worst.get(key);
    if (!seen) {
      worst.set(key, { ...o });
      continue;
    }
    seen.candidateCount = Math.max(seen.candidateCount, o.candidateCount);
    seen.boardAnchored ||= o.boardAnchored;
    seen.dependent ||= o.dependent;
  }

  return [...worst.values()]
    .filter((o) => !o.boardAnchored && !o.dependent && o.candidateCount > threshold)
    .map((o) => ({ action: o.action, selection: o.selection, maxCandidates: o.candidateCount }))
    .sort(
      (a, b) =>
        b.maxCandidates - a.maxCandidates ||
        a.action.localeCompare(b.action) ||
        a.selection.localeCompare(b.selection),
    );
}

// Nine because Lacuna Expanse, Survival of the Fittest and Windup Warfare all fit in nine once grouped (#1622).
export const MAX_LEVEL_BUTTONS = 9;

export interface CrowdedLevel {
  readonly path: readonly string[];
  readonly actions: readonly string[];
}

export interface ChoiceAudit {
  readonly unbounded: UnboundedChoiceStep[];
  readonly crowded: CrowdedLevel[];
}

export function startButtonLevels(
  actions: readonly ActionMetadata[],
  isDisabled: (name: string) => boolean,
): CrowdedLevel[] {
  return levelButtons(buildActionMenu(actions.filter((action) => !isDisabled(action.name))), (action) => !action.destructive)
    .map((level) => ({ path: level.path, actions: level.buttons.map((action) => action.name) }));
}

export function findCrowdedLevels(levels: Iterable<CrowdedLevel>, max: number = MAX_LEVEL_BUTTONS): CrowdedLevel[] {
  const worst = new Map<string, CrowdedLevel>();
  for (const level of levels) {
    if (level.actions.length <= max) continue;
    const key = level.path.join('\u0000');
    if ((worst.get(key)?.actions.length ?? 0) < level.actions.length) worst.set(key, level);
  }
  return [...worst.values()].sort((a, b) => b.actions.length - a.actions.length);
}

export function describeCrowdedLevel(level: CrowdedLevel): string {
  const where = level.path.length === 0 ? 'The top level' : `The level '${level.path.join(' / ')}'`;
  return (
    `${where} of the Action Panel showed ${level.actions.length} start buttons that are not in a group: ` +
    `${level.actions.join(', ')}. Put some of these actions in a group with .group('<name>') so the level ` +
    `shows ${MAX_LEVEL_BUTTONS} or fewer.`
  );
}

// The panel's metadata runs the game's prompts, which the random policy never reads, so a throw here is reported as the panel's.
function tableLevels(game: Game): CrowdedLevel[] {
  const flowState = game.getFlowState();
  return game.players.flatMap((player) => {
    const names = availableActionsForSeat(flowState, player.seat);
    if (names.length === 0) return [];
    try {
      const refused = game.getDisabledActions(player.seat);
      return startButtonLevels(Object.values(buildActionMetadata(game, player, names)), (name) => name in refused);
    } catch (error) {
      throw new Error(
        `seat ${player.seat}'s Action Panel could not be built, so a player in that seat would see none: ` +
          `${(error as Error).message.replace(/\.$/, '')}`,
      );
    }
  });
}

export type ChoiceCardinalityBackend = 'table' | 'world';

// A world is not told to use dependsOn because a world action that declares one is refused at construction (#323).
export function describeUnboundedChoiceStep(
  step: UnboundedChoiceStep,
  backend: ChoiceCardinalityBackend,
): string {
  const narrow =
    backend === 'table'
      ? `split it with a dependsOn step that narrows the list first.`
      : `ask an earlier question whose answer narrows this list. A world has no dependent steps; ` +
        `the panel re-asks a later question with the earlier answers bound.`;
  return (
    `'${step.action}' step '${step.selection}' offered ${step.maxCandidates} choices at once ` +
    `with nothing shaping them. Anchor it on the board with boardRef so the board draws the ` +
    `candidates, or ${narrow}`
  );
}

interface ChoiceCardinalityAuditOptions {
  seed?: string;
  games?: number;
  players?: number;
  threshold?: number;
  timeout?: number;
  gameOptions?: Record<string, unknown>;
}

export async function auditChoiceCardinality<G extends Game>(
  gameClass: new (options: GameOptions) => G,
  options: ChoiceCardinalityAuditOptions = {},
): Promise<ChoiceAudit> {
  const observations: ChoiceStepObservation[] = [];
  const levels: CrowdedLevel[] = [];
  let panelFault: Error | undefined;

  const results = await simulateRandomGames(gameClass, {
    count: options.games ?? 3,
    playerCounts: [options.players ?? 2],
    seed: options.seed,
    timeout: options.timeout,
    gameOptions: options.gameOptions,
    // No seat with an enabled action means every choice was already counted; whether that is a deadlock is the game's own test's call (#317).
    isResting: (game) =>
      noSeatHasEnabledAction(game)
        ? 'no seat had an enabled action left, after every choice it offered was counted'
        : false,
    onSelectionChoices: ({ action, selection, candidateCount }) => {
      observations.push(observeChoiceStep(action, selection as ObservableSelection, candidateCount));
    },
    onTurn: (game) => {
      if (panelFault !== undefined) return;
      try {
        levels.push(...tableLevels(game));
      } catch (error) {
        panelFault = error as Error;
      }
    },
  });

  // A game the simulator could not play counted no choices, so returning findings would call an unchecked game clean (#306).
  const unplayed = results.games.find((game) => game.crashed || game.stuck);
  if (unplayed) {
    const what = unplayed.crashed ? 'crashed' : 'got stuck';
    throw new Error(
      `the random simulator ${what} after ${unplayed.actionCount} move(s) in the game with seed ${unplayed.seed}: ` +
        `${unplayed.error?.replace(/\.$/, '')}. ` +
        `"${simulateReplayCommand(unplayed, options.gameOptions ?? {}, [])}" shows the same failure`,
    );
  }

  if (panelFault !== undefined) throw panelFault;
  return { unbounded: findUnboundedChoiceSteps(observations, options.threshold), crowded: findCrowdedLevels(levels) };
}

interface WorldChoiceCardinalityAuditOptions {
  seed?: string;
  seats?: number;
  rounds?: number;
  threshold?: number;
}

type OfferedPick = WorldActionOffer['selections'][number];

interface DraftedMove {
  name: string;
  args: Record<string, unknown>;
}

interface WorldDrive {
  readonly world: TestWorld;
  readonly actions: readonly ActionDefinition[];
  readonly rng: SeededRandom;
  readonly observations: ChoiceStepObservation[];
  readonly levels: CrowdedLevel[];
  readonly undraftable: Set<string>;
  drafted: number;
}

export async function auditWorldChoiceCardinality(
  definition: TestWorldOptions['definition'],
  options: WorldChoiceCardinalityAuditOptions = {},
): Promise<ChoiceAudit> {
  const block = definition.world;
  if (block === undefined) {
    throw new Error('your gameDefinition declares no world block, so there is no world to drive');
  }
  const seed = options.seed ?? 'choice-cardinality';
  const rounds = options.rounds ?? 10;
  const seats = drivenSeats(options.seats ?? 3, block.maxPlayers);

  const world = await createTestWorld({ definition, seed, watching: seats });
  const drive: WorldDrive = {
    world,
    actions: block.actions,
    rng: new SeededRandom(seed),
    observations: [],
    levels: [],
    undraftable: new Set(),
    drafted: 0,
  };
  try {
    for (const seat of seats) await world.arrive(seat);
    for (let round = 0; round < rounds; round++) {
      for (const seat of seats) await driveSeat(drive, seat);
      await world.fireDue();
    }
  } finally {
    await world.close();
  }

  if (drive.drafted === 0) throw nothingDrafted(drive, rounds, seats);
  return { unbounded: findUnboundedChoiceSteps(drive.observations, options.threshold), crowded: findCrowdedLevels(drive.levels) };
}

function drivenSeats(wanted: number, maxPlayers: number): number[] {
  return Array.from({ length: Math.min(wanted, maxPlayers) }, (_, i) => i + 1);
}

function nothingDrafted(drive: WorldDrive, rounds: number, seats: readonly number[]): Error {
  const why = drive.undraftable.size === 0 ? '' : `: ${[...drive.undraftable].join('; ')}`;
  return new Error(
    `no seat was offered an action it could take in ${rounds} round(s) of driving seats ` +
      `${seats.join(', ')}, so there were no choices to count${why}`,
  );
}

async function driveSeat(drive: WorldDrive, seat: number): Promise<void> {
  const moves: DraftedMove[] = [];
  const offers = await offersOf(drive.world, seat);
  const held = new Set(offers.filter((offer) => offer.disabled !== undefined).map((offer) => offer.name));
  drive.levels.push(...startButtonLevels(offers, (name) => held.has(name)));
  for (const offer of offers) {
    if (offer.disabled !== undefined) continue;
    const move = await draftMove(drive, seat, offer);
    if (typeof move === 'string') drive.undraftable.add(move);
    else moves.push(move);
  }
  drive.drafted += moves.length;
  if (moves.length > 0) await takeMove(drive.world, seat, drive.rng.pick(moves));
}

async function offersOf(world: TestWorld, seat: number): Promise<readonly WorldActionOffer[]> {
  try {
    return await world.offersFor(seat);
  } catch (error) {
    throw new Error(
      `driving the world, seat ${seat}'s offers could not be enumerated: ` +
        `${(error as Error).message.replace(/\.$/, '')}`,
    );
  }
}

// Later questions are re-asked with earlier answers bound, since that narrowed list is what a player sees and the command is validated against.
async function draftMove(drive: WorldDrive, seat: number, offer: WorldActionOffer): Promise<DraftedMove | string> {
  const world: TestWorld = drive.world;
  const action = actionNamed(drive.actions, offer.name);
  const args: Record<string, unknown> = {};
  for (const [index, listed] of offer.selections.entries()) {
    const pick = index === 0 ? listed : await world.resolvePick(seat, offer.name, listed.name, args);
    const drawn = drawPick(drive, action, pick);
    if (drawn.ok) args[pick.name] = drawn.answer;
    else if (!pick.optional) return drawn.whyNot;
  }
  return { name: offer.name, args };
}

function actionNamed(actions: readonly ActionDefinition[], name: string): ActionDefinition {
  const action = actions.find((candidate) => candidate.name === name);
  if (action === undefined) {
    throw new Error(`the world offered '${name}', which is not in its gameDefinition.world.actions`);
  }
  return action;
}

function drawPick(
  drive: WorldDrive,
  action: ActionDefinition,
  pick: OfferedPick,
): { ok: true; answer: unknown } | { ok: false; whyNot: string } {
  const question = `'${action.name}' asks for`;
  if (pick.type === 'text') {
    return { ok: false, whyNot: `${question} text input '${pick.name}', which a random driver cannot type` };
  }
  if (pick.type === 'number') {
    const value = drawNumber(pick, drive.rng);
    return value === undefined
      ? { ok: false, whyNot: `${question} number '${pick.name}' without a bounded range to draw from` }
      : { ok: true, answer: value };
  }

  const candidates = enabledCandidates(pick);
  const selection = action.selections.find((candidate) => candidate.name === pick.name);
  if (selection === undefined) {
    throw new Error(`the world offered '${action.name}' question '${pick.name}', which its action does not declare`);
  }
  drive.observations.push(observeChoiceStep(action.name, selection, candidates.length));

  const answer = drawAnswer(pick, candidates, drive.rng);
  return answer === undefined
    ? { ok: false, whyNot: `${question} '${pick.name}', which had too few choices to answer` }
    : { ok: true, answer };
}

function enabledCandidates(pick: OfferedPick): unknown[] {
  if (pick.type === 'choice') {
    return (pick.choices ?? []).filter((choice) => choice.disabled === undefined).map((choice) => choice.value);
  }
  return (pick.validElements ?? []).filter((element) => element.disabled === undefined).map((element) => element.id);
}

function drawNumber(pick: OfferedPick, rng: SeededRandom): number | undefined {
  if (pick.min === undefined || pick.max === undefined) return undefined;
  const lo = pick.integer ? Math.ceil(pick.min) : pick.min;
  const hi = pick.integer ? Math.floor(pick.max) : pick.max;
  if (hi < lo) return undefined;
  return pick.integer ? lo + rng.nextInt(hi - lo + 1) : lo + rng.next() * (hi - lo);
}

function drawAnswer(pick: OfferedPick, candidates: unknown[], rng: SeededRandom): unknown {
  if (pick.orderedList !== undefined) return drawSequence(pick.orderedList, candidates, rng);
  const set = pick.multiSelect ?? (pick.type === 'elements' ? { min: 1 } : undefined);
  if (set !== undefined) return drawSet(set, candidates, rng);
  return candidates.length === 0 ? undefined : rng.pick(candidates);
}

function drawSequence(bounds: OrderedListBounds, candidates: unknown[], rng: SeededRandom): unknown[] | undefined {
  if (candidates.length === 0) return bounds.min <= 0 ? [] : undefined;
  const max = bounds.max ?? Math.max(bounds.min, candidates.length);
  return Array.from({ length: bounds.min + rng.nextInt(max - bounds.min + 1) }, () => rng.pick(candidates));
}

function drawSet(bounds: MultiSelectBounds, candidates: unknown[], rng: SeededRandom): unknown[] | undefined {
  if (candidates.length < bounds.min) return undefined;
  const max = Math.min(bounds.max ?? candidates.length, candidates.length);
  return rng.shuffle(candidates).slice(0, bounds.min + rng.nextInt(max - bounds.min + 1));
}

// A plain Error is the rules refusing a random answer and leaves the world unchanged; any other throw is a fault in the bundle.
async function takeMove(world: TestWorld, seat: number, move: DraftedMove): Promise<void> {
  try {
    await world.take(seat, move.name, move.args);
  } catch (error) {
    if (error instanceof Error && error.constructor === Error) return;
    throw new Error(
      `driving the world, seat ${seat}'s '${move.name}' with ${JSON.stringify(move.args)} ${failureOf(error)}`,
    );
  }
}

function failureOf(error: unknown): string {
  if (!(error instanceof WorldRefusal)) {
    return error instanceof Error ? `threw ${error.name}: ${error.message}` : `threw ${String(error)}`;
  }
  const what = error.code === 'rules-error' ? 'crashed in the game\'s rules' : `was refused by the world (${error.code})`;
  return `${what}: ${error.message.replace(/\.$/, '')}`;
}
