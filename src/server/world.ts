import { PlayerFacingError } from '../engine/index.js';
import {
  assertSeatWithinWorld,
  isWorldRefusal,
  createWorld,
  planMigration,
  readWorldDefinition,
  worldBudgets,
  worldColorPalette,
  worldRefusal,
  worldSeatCount,
  worldVacateAction,
  type WorldBudgetOverrides,
  type WorldBudgets,
  type WorldDefinition,
  type WorldMigration,
  type WorldRefusalCode,
  type WorldRunner,
  type WorldRunnerHandle,
  type WorldRunnerOptions,
} from '../world/index.js';
import type { WorldApplyRequest, WorldMigrateContext } from '../world/runner.js';
import type { SeatActivityStamp, StoredPartition, WorldOfferStamp } from '../world/contract.js';

type Args<K extends keyof WorldRunnerHandle> = WorldRunnerHandle[K] extends (...args: infer A) => unknown ? A : never;
type Supplied = { partitions: Args<'declareViews'>[1] };
type Picked = { player: string; action: string; args: Args<'declareQuote'>[2] };

/** What every call into a world child carries: who is calling, and what the child needs to build its world. */
export interface WorldChildBase {
  seed: string;
  /** Minted once per host instance: a token the child has not seen drops the world a previous instance left. */
  instance: string;
  seatsVersion: number;
  /** Sent only when the child answered `needsRoster`. */
  seats?: Array<[string, number]>;
  nextElementId?: number;
  elementIdKey: string;
}

/** One call into a world child. The host stores partitions and sends what each call needs; the child holds the live world. */
export type WorldChildRequest = WorldChildBase &
  (
    | { op: 'fingerprint' }
    | { op: 'actions' }
    | { op: 'presence-declaration' }
    | { op: 'referral-declaration' }
    | { op: 'vacate-policy' }
    | { op: 'ordering' }
    | { op: 'seat'; player: string; seat: number }
    | { op: 'unseat'; player: string }
    | { op: 'residency' }
    | { op: 'genesis'; fixture?: string }
    | { op: 'create-partition'; name: string }
    | ({ op: 'view-declare'; players: string[] } & Supplied)
    | { op: 'view'; players: string[] }
    | ({ op: 'offer-declare'; players: string[]; now: number } & Supplied)
    | { op: 'offers'; players: string[]; now: number; presence: number[]; activity: Record<string, SeatActivityStamp | null> }
    | ({ op: 'pick-declare'; selection: string; now: number } & Picked & Supplied)
    | ({ op: 'pick'; selection: string } & Picked & WorldOfferStamp)
    | ({ op: 'quote-declare'; now: number } & Picked & Supplied)
    | ({ op: 'quote' } & Picked & WorldOfferStamp)
    | { op: 'evict'; names: string[] }
    | { op: 'serialize'; dirty: string[] }
    | { op: 'migration-shape'; from: number }
    | { op: 'migration-sources'; page: string[]; digest?: string }
    | ({
        op: 'migrate';
        partitions: Record<string, StoredPartition>;
        events: { action: string; args: Record<string, unknown> }[];
      } & Omit<WorldMigrateContext, 'to'>)
    | ({
        op: 'declare';
        command: Args<'declare'>[0];
        player: string | null;
        when: Args<'declare'>[3];
        declared: Args<'declare'>[4];
      } & Supplied)
    | ({ op: 'apply' } & WorldApplyRequest)
  );

/**
 * A world child's answer. A refusal is an answer, not a throw, so a host can tell the rules saying no from the
 * child dying. `code` is the refusal's own when it has one; a host decides whose fault it is.
 */
export type WorldChildAnswer =
  | { needsRoster: true }
  | { ok: true; result?: unknown }
  | { ok: false; code?: WorldRefusalCode; message: string };

/** The facts only the host knows: the ceilings it runs every world against. */
export interface WorldChildHost {
  budgets: WorldBudgetOverrides;
}

/** One of a world's actions as data, so a host can check what a declaration names without running game code. */
export interface WorldActionFact {
  name: string;
  seatless: boolean;
  selections: { name: string; optional: boolean }[];
}

/** What a host compares between the bundle a world runs and one offered to replace it. */
export interface WorldFingerprint {
  stateVersion: number;
  seatCount: number;
  elementClasses: string[];
  clockActions: string[];
}

type Definition = WorldRunnerOptions['definition'] & { world?: WorldDefinition };

const WORLD_CHILD_OPS: ReadonlySet<string> = new Set<WorldChildRequest['op']>([
  'fingerprint', 'actions', 'presence-declaration', 'referral-declaration', 'vacate-policy', 'ordering', 'seat',
  'unseat', 'residency', 'genesis', 'create-partition', 'view-declare', 'view', 'offer-declare', 'offers',
  'pick-declare', 'pick', 'quote-declare', 'quote', 'evict', 'serialize', 'migration-shape', 'migration-sources',
  'migrate', 'declare', 'apply',
]);

interface SeatRefusal {
  code?: WorldRefusalCode;
  message: string;
}

// A crash's text may name what a seat must not see, so only a refusal's own words reach the seat.
function seatRefusal(error: unknown): SeatRefusal {
  if (isWorldRefusal(error)) return { code: error.code, message: error.message };
  if (error instanceof PlayerFacingError) return { message: error.message };
  console.error('WORLD_OFFER_FAILED:', error);
  return { message: "What you can do here could not be worked out because of an error in the game's rules." };
}

// One seat's failure must not deny the rest of the room the answers the same call computed.
async function perSeat<T>(
  players: readonly string[],
  ask: (player: string) => Promise<T>,
): Promise<{ answers: Array<[string, T]>; refused: Record<string, SeatRefusal> }> {
  const answers: Array<[string, T]> = [];
  const refused: Record<string, SeatRefusal> = {};
  for (const player of players) {
    try {
      answers.push([player, await ask(player)]);
    } catch (error) {
      refused[player] = seatRefusal(error);
    }
  }
  return { answers, refused };
}

/**
 * The world entry point of a world bundle: one call per op, holding the live world between calls for as long as
 * the host keeps this child.
 */
export function createWorldChild(
  definition: Definition | undefined,
  host: WorldChildHost,
): (request: WorldChildRequest) => Promise<WorldChildAnswer> {
  const budgets: WorldBudgets = worldBudgets(host.budgets);
  let world: WorldRunner | null = null;
  let parentInstance: string | null = null;
  let seatsVersion = -1;
  let seated = new Map<string, number>();

  const readDefinition = (): Definition => {
    if (!definition) throw worldRefusal('bundle-not-a-world', 'Bundle does not export a gameDefinition');
    return definition;
  };
  const declared = (): WorldDefinition => readWorldDefinition(readDefinition());

  function retire(player: string): void {
    if (seated.has(player)) {
      throw worldRefusal(
        'seat-conflict',
        `This world's engine frees a chair only through the world's departure verb, so the live ` +
          `world cannot let "${player}" go here. The host rebuilds it from the stored roster.`,
      );
    }
  }

  function ensureRunner(request: WorldChildBase): WorldRunner {
    if (world !== null) return world;
    world = createWorld({
      definition: readDefinition(),
      seed: request.seed,
      seats: new Map(request.seats ?? []),
      nextElementId: request.nextElementId,
      elementIdKey: request.elementIdKey,
      budgets,
    });
    seated = new Map(request.seats ?? []);
    return world;
  }

  // Constructed rather than read off the live world: a fingerprint is about the rules, and must run no game code.
  function fingerprint(request: WorldChildBase): WorldFingerprint {
    const gameDefinition = readDefinition();
    const block = readWorldDefinition(gameDefinition);
    const seatCount = worldSeatCount(block, budgets);
    const game = new gameDefinition.gameClass({
      playerCount: seatCount,
      seed: request.seed,
      elementIdKey: request.elementIdKey,
      colors: worldColorPalette(seatCount),
      worldMode: true,
    });
    return {
      stateVersion: block.stateVersion ?? 0,
      seatCount,
      elementClasses: [...game._ctx.classRegistry.keys()].sort(),
      clockActions: block.actions.filter((action) => action.world?.seatless === true).map((action) => action.name).sort(),
    };
  }

  function migrationFor(from: number): { to: number; migration: WorldMigration | null } {
    const block = declared();
    const to = block.stateVersion ?? 0;
    const plan = planMigration({ stored: from, declared: to, migration: block.migration });
    if (plan.kind === 'refuse') throw plan.refusal;
    return { to, migration: plan.kind === 'migrate' ? plan.migration : null };
  }

  // Each op is one line of the child's surface, so they stay in one switch rather than spread across the file.
  // fallow-ignore-next-line complexity
  async function run(request: WorldChildRequest, live: WorldRunnerHandle, seatCount: number): Promise<unknown> {
    switch (request.op) {
      case 'fingerprint':
        return fingerprint(request);
      case 'actions':
        return declared().actions.map((action): WorldActionFact => ({
          name: action.name,
          seatless: action.world?.seatless === true,
          selections: action.selections.map((selection) => ({
            name: selection.name,
            optional: selection.optional !== undefined && selection.optional !== false,
          })),
        }));
      case 'presence-declaration':
        return declared().presence ?? null;
      case 'referral-declaration':
        return declared().referral ?? null;
      case 'vacate-policy':
        return worldVacateAction(declared());
      case 'ordering':
        return declared().ordering ?? null;
      case 'seat':
        assertSeatWithinWorld(request.player, request.seat, seatCount);
        live.seat(request.player, request.seat);
        seated.set(request.player, request.seat);
        return { seated: request.player };
      case 'unseat':
        retire(request.player);
        return { unseated: request.player };
      case 'residency':
        return live.residency();
      case 'genesis':
        return request.fixture === undefined ? live.genesis() : live.fixture(request.fixture);
      case 'create-partition':
        return live.createPartition(request.name);
      case 'view-declare':
        return live.declareViews(request.players, request.partitions);
      case 'view':
        return live.viewsFor(request.players);
      case 'offer-declare': {
        const asked = await perSeat(request.players, (player) =>
          live.declareOffers(player, request.partitions, request.now),
        );
        const needs = new Set<string>();
        for (const [, seat] of asked.answers) for (const name of seat.needs) needs.add(name);
        return { needs: [...needs], refused: asked.refused };
      }
      case 'offers': {
        const asked = await perSeat(request.players, (player) =>
          live.offersFor(player, { now: request.now, presence: request.presence, activity: request.activity[player] ?? null }),
        );
        return { offers: Object.fromEntries(asked.answers), refused: asked.refused };
      }
      case 'pick-declare':
        return live.declarePick(request.player, request.action, request.selection, request.args, request.now, request.partitions);
      case 'pick':
        return live.resolvePick(request.player, request.action, request.selection, request.args, request);
      case 'quote-declare':
        return live.declareQuote(request.player, request.action, request.args, request.now, request.partitions);
      case 'quote':
        return live.resolveQuote(request.player, request.action, request.args, request);
      case 'evict':
        live.evict(request.names);
        return { evicted: request.names.length };
      case 'serialize':
        return live.serialize(request.dirty);
      case 'migration-shape': {
        const plan = migrationFor(request.from);
        return { to: plan.to, needed: plan.migration !== null, shape: live.migrationShape() };
      }
      case 'migration-sources':
        return live.migrationSources(request.page, request.digest === undefined ? {} : { digest: request.digest });
      case 'migrate':
        return migrate(request, live);
      case 'declare':
        return live.declare(request.command, request.player, request.partitions, request.when, request.declared);
      case 'apply': {
        const result = await live.apply(request);
        // The engine freed this chair in the dispatch itself.
        if (result.vacated !== undefined) seated.delete(result.vacated.player);
        return result;
      }
    }
  }

  async function migrate(request: Extract<WorldChildRequest, { op: 'migrate' }>, live: WorldRunnerHandle): Promise<unknown> {
    const plan = migrationFor(request.from);
    if (plan.migration === null) return { to: plan.to, partitions: {}, events: [] };
    const migration = plan.migration;
    const survey = request.pass === 'survey';
    const { allNames, runCreate, pass, digest, maxDigestBytes, sources } = request;
    // Only what the host sent: the engine refuses a field a call of this kind must not carry.
    const sent = Object.fromEntries(
      Object.entries({ allNames, runCreate, pass, digest, maxDigestBytes, sources }).filter(([, value]) => value !== undefined),
    );
    const answered = await live.migrateAll(request.partitions, { from: request.from, to: plan.to, ...sent });
    // A page is let go as soon as its bytes are answered, or a paged migration ends with the whole world resident.
    live.evict(survey ? Object.keys(request.partitions) : [...Object.keys(answered.partitions), ...Object.keys(answered.created)]);
    return {
      to: plan.to,
      partitions: answered.partitions,
      created: answered.created,
      nextElementId: answered.nextElementId,
      ...(answered.digest === undefined ? {} : { digest: answered.digest }),
      events: survey
        ? []
        : request.events.map((event) => (migration.event === undefined ? { ...event.args } : migration.event(event))),
    };
  }

  // Every seat is checked against the bundle's ceiling before any is applied, so a refused roster seats nobody.
  function adoptRoster(request: WorldChildRequest, stale: boolean): void {
    if (request.seats !== undefined && request.seats.length > 0) {
      const seatCount = worldSeatCount(declared(), budgets);
      for (const [player, seat] of request.seats) assertSeatWithinWorld(player, seat, seatCount);
    }
    if (!stale) return;
    if (world !== null) {
      const roster = new Map(request.seats);
      for (const player of [...seated.keys()]) {
        if (!roster.has(player)) retire(player);
      }
      for (const [player, seat] of roster) {
        world.runner.seat(player, seat);
        seated.set(player, seat);
      }
    }
    seatsVersion = request.seatsVersion;
  }

  return async (request) => {
    if (parentInstance !== request.instance) {
      parentInstance = request.instance;
      world = null;
      seatsVersion = -1;
    }
    const stale = seatsVersion !== request.seatsVersion || world === null;
    // A fingerprint is about the rules, so a child loaded only to be asked one is not made to seat a roster first.
    if (request.op !== 'fingerprint' && stale && request.seats === undefined) return { needsRoster: true };

    try {
      refuseUnknownOp(request.op);
      if (request.op === 'fingerprint') return { ok: true, result: fingerprint(request) };
      adoptRoster(request, stale);
      const { runner: live, seatCount } = ensureRunner(request);
      const result = await run(request, live, seatCount);
      return result === undefined ? { ok: true } : { ok: true, result };
    } catch (error) {
      return refusalAnswer(error);
    }
  };
}

// The refusal's code crosses with its message; an uncoded throw sends none, and the host decides whose fault it is.
function refusalAnswer(error: unknown): WorldChildAnswer {
  return {
    ok: false,
    ...(isWorldRefusal(error) ? { code: error.code } : {}),
    message: error instanceof Error ? error.message : String(error),
  };
}

function refuseUnknownOp(op: string): void {
  if (WORLD_CHILD_OPS.has(op)) return;
  throw worldRefusal(
    'unknown-child-op',
    `This world bundle does not know the operation "${op}", so the host and the bundle disagree about the world ` +
      'protocol. Rebuild the game with `boardsmith build` and publish it again.',
  );
}
