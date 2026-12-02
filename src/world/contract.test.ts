import { describe } from "vitest";
import { WORLD_PARTITION_ID_FLOOR } from "../engine/index.js";
import { assertWorldEngineConformance } from "./engine-conformance.test-helper.js";
import type {
  WorldActionOffer,
  WorldCommand,
  WorldCommandResult,
  WorldCommandStamp,
  WorldDispatchNeeds,
  WorldEngine,
  WorldEventStamp,
  WorldOfferStamp,
  WorldAudienceViews,
  WorldAudienceSeat,
} from "./contract.js";

const PARTITIONS = ["room:1", "room:2"] as const;

const CLOCK_COMMANDS = new Set<string>();

class ReferenceWorldEngine implements WorldEngine {
  private readonly touches = new Map<string, number>(
    PARTITIONS.map((id) => [id, 0]),
  );
  private readonly seen = new Map<string, number>();
  private readonly seats = new Map<string, number>([
    ["player-a", 1],
    ["player-b", 2],
  ]);

  private readonly resident = new Map<string, number>();
  private useClock = 0;

  residency(): readonly { readonly name: string; readonly lastUsed: number }[] {
    return [...this.resident].map(([name, lastUsed]) => ({ name, lastUsed }));
  }

  evict(names: readonly string[]): void {
    for (const name of names) this.resident.delete(name);
  }

  seat(player: string, seat: number): void {
    const held = this.seats.get(player);
    if (held !== undefined && held !== seat) {
      throw new Error(`${player} already plays seat ${held}.`);
    }
    for (const [other, taken] of this.seats) {
      if (taken === seat && other !== player) throw new Error(`${other} already holds seat ${seat}.`);
    }
    this.seats.set(player, seat);
  }

  async applyCommand(
    player: string,
    command: WorldCommand,
    _stamp: WorldCommandStamp,
  ): Promise<WorldCommandResult> {
    if (!this.seats.has(player)) {
      throw new Error(`"${player}" is not in this world.`);
    }
    this.seen.set(player, (this.seen.get(player) ?? 0) + 1);
    if (command.name === "leave") {
      const seat = this.seats.get(player)!;
      this.seats.delete(player);
      return { events: [], dirty: [], schedules: [], vacated: { seat, player } };
    }
    const dirty =
      command.name === "touchAll" ? [...PARTITIONS] : [PARTITIONS[0]];
    this.useClock += 1;
    for (const id of dirty) {
      this.touches.set(id, (this.touches.get(id) ?? 0) + 1);
      this.resident.set(id, this.useClock);
    }
    return {
      events: [{ scope: dirty[0]!, payload: { by: player }, seats: [1] }],
      dirty,
      schedules: [],
    };
  }

  async onEvent(
    event: WorldCommand,
    timing: { due: number; missedCount: number },
    _stamp: WorldEventStamp,
  ): Promise<WorldCommandResult> {
    return {
      events: [{ scope: "world", payload: { at: timing.due, folded: timing.missedCount }, seats: [1] }],
      dirty: [],
      schedules: [],
    };
  }

  commandNeeds(player: string | null, command: WorldCommand): WorldDispatchNeeds {
    if (player !== null && !this.seats.has(player)) {
      throw new Error(`"${player}" is not in this world.`);
    }
    if (player === null && !CLOCK_COMMANDS.has(command.name)) {
      throw new Error(
        `A scheduled event named "${command.name}", which acts for a player, and a due event has ` +
          "no player.",
      );
    }
    const about = command.name === "touchAll" ? [...PARTITIONS] : [PARTITIONS[0]];
    return {
      partitions: about.filter((name) => !this.resident.has(name)),
      seats: [],
      noticeBoxes: [],
    };
  }

  migratePartition(): void {
    throw new Error("the reference world holds no elements to migrate");
  }

  createPartition(): undefined {
    return undefined;
  }

  migrateFinalize(): void {
    throw new Error("the reference world holds no elements to finalize a migration over");
  }

  surveyPartition(): never {
    throw new Error("the reference world holds no elements to survey");
  }

  migrateSources(): never {
    throw new Error("the reference world holds no elements to read an original source from");
  }

  migrateBaseline(): void {
    throw new Error("the reference world migrated no partitions to re-baseline");
  }

  pickPartitions(): readonly string[] {
    return [];
  }

  resolvePick(): Promise<never> {
    throw new Error("the reference world holds no actions to re-ask a pick of");
  }

  quotePartitions(): readonly string[] {
    return [];
  }

  resolveQuote(): Promise<never> {
    throw new Error("the reference world holds no actions that quote a draft");
  }

  nextElementId(): number {
    return WORLD_PARTITION_ID_FLOOR;
  }

  createMigratedPartitions(): Record<string, never> {
    throw new Error("the reference world holds no tree to create partitions in");
  }

  migrateDerive(): Record<string, never> {
    throw new Error("the reference world holds no root to split into new partitions");
  }

  async hydrate(names: readonly string[]): Promise<void> {
    this.useClock += 1;
    for (const name of names) this.resident.set(name, this.useClock);
  }

  viewPartitions(_player: string): readonly string[] {
    return [PARTITIONS[0]];
  }

  async viewsFor(players: readonly string[]): Promise<WorldAudienceViews> {
    const bodies: unknown[] = [];
    const seats: WorldAudienceSeat[] = [];
    for (const player of players) {
      if (!this.seats.has(player)) {
        seats.push({ player, refused: true, failure: new Error(`"${player}" is not in this world.`) });
        continue;
      }
      seats.push({ player, refused: false, at: bodies.length, placeholders: [] });
      bodies.push({ you: player, acted: this.seen.get(player) ?? 0 });
    }
    return { bodies, seats };
  }

  offerPartitions(_player: string): readonly string[] {
    return [];
  }

  async offersFor(
    _player: string,
    _stamp: WorldOfferStamp,
  ): Promise<readonly WorldActionOffer[]> {
    return [
      {
        name: "touch",
        prompt: "Touch a room",
        selections: [
          {
            name: "room",
            type: "choice",
            prompt: "Which room?",
            choices: [
              { value: "room:1", display: "Room 1" },
              { value: "room:2", display: "Room 2" },
            ],
          },
        ],
      },
      { name: "wait", selections: [] },
    ];
  }

  async serializePartitions(dirty: readonly string[]): Promise<Record<string, string>> {
    return Object.fromEntries(
      dirty.map((id) => [id, JSON.stringify({ touches: this.touches.get(id) ?? 0 })]),
    );
  }
}

describe("WorldEngine conformance — the reference engine", () => {
  assertWorldEngineConformance(() => new ReferenceWorldEngine());
});
