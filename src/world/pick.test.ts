import { describe, expect, it } from "vitest";
import { Game, Piece, Player, Space } from "../engine/index.js";
import type { ActionDefinition, ElementJSON, GameOptions } from "../engine/index.js";
import { BoardSmithWorldEngine } from "./engine.js";
import { worldAction, type WorldAction } from "./action.js";
import type { StoredPartition } from "./contract.js";
import { MapStore, offerStamp } from "./stored-world.test-helper.js";
import { STAMP as COMMAND_STAMP } from "./village.test-helper.js";
import { TEST_WORLD_ELEMENT_ID_KEY } from "../engine/element/world-element-id-key.test-helper.js";

class Operative extends Piece<FleetGame> {}

class Ship extends Space<FleetGame> {
  hold = 0;
}

class Dock extends Space<FleetGame> {}

class FleetGame extends Game<FleetGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerElements([Dock, Ship, Operative]);
  }

  ship(name: string): Ship {
    const found = this.first(Ship, name);
    if (!found) throw new Error(`the fixture needs ${name} resident`);
    return found;
  }
}

const FLEET = "fleet:1";

const crewCap = (ship: Ship): number => Math.floor(ship.hold / 350);

const deploy = worldAction<FleetGame>("deploy")
  .prompt("Deploy operatives")
  .needs(() => [FLEET])
  .chooseFrom("ship", {
    prompt: "Ship",
    choices: ({ game }) => game.all(Ship).map((ship) => ship.name!),
  })
  .chooseFrom("crew", {
    prompt: "Operatives",
    choices: ({ game }) => game.all(Operative).map((one) => one.name!),
    multiSelect: ({ game, args }) => ({ min: 1, max: crewCap(game.ship(args.ship as string)) }),
  })
  .execute(() => {});

function newGame(): FleetGame {
  return new FleetGame({ playerCount: 2, seed: "fleet", worldMode: true, elementIdKey: TEST_WORLD_ELEMENT_ID_KEY });
}

function genesis(doryOwner?: number): Map<string, StoredPartition> {
  const game = newGame();
  const dock = game.create(Dock, "dock");
  const dory = dock.create(Ship, "dory");
  dory.hold = 700;
  if (doryOwner !== undefined) dory.player = game.players[doryOwner - 1];
  const skiff = dock.create(Ship, "skiff");
  skiff.hold = 350;
  dock.create(Operative, "ash");
  dock.create(Operative, "vale");
  return new Map([
    [FLEET, { parentId: game.id, json: JSON.parse(JSON.stringify(dock.toJSON())) as ElementJSON }],
  ]);
}

const STAMP = offerStamp(1_700_000_000_000);

function newEngine(): BoardSmithWorldEngine {
  return new BoardSmithWorldEngine({
    game: newGame(),
    seats: new Map([["player-a", 1]]),
    store: new MapStore(genesis()),
    actions: [deploy],
    view: () => [FLEET],
  });
}

async function engineFor(action: ActionDefinition, doryOwner?: number) {
  const engine = new BoardSmithWorldEngine({
    game: newGame(),
    seats: new Map([["player-a", 1]]),
    store: new MapStore(genesis(doryOwner)),
    actions: [action],
    view: () => [FLEET],
  });
  await engine.hydrate([FLEET]);
  return engine;
}

async function warmEngine(): Promise<BoardSmithWorldEngine> {
  const engine = newEngine();
  await engine.hydrate([FLEET]);
  return engine;
}

describe("#378 — an unbounded cap is not a cap of null on the wire", () => {
  it("omits max entirely rather than sending a number JSON cannot carry", async () => {
    const uncapped = worldAction<FleetGame>("deploy")
      .needs(() => [FLEET])
      .chooseFrom("ship", { choices: ({ game }) => game.all(Ship).map((ship) => ship.name!) })
      .chooseFrom("crew", {
        choices: ({ game }) => game.all(Operative).map((one) => one.name!),
        multiSelect: () => ({ min: 1 }),
      })
      .execute(() => {});
    const engine = await engineFor(uncapped);

    const crew = await engine.resolvePick("player-a", "deploy", "crew", { ship: "dory" }, STAMP);

    // JSON round trip, because Infinity serializes as null.
    const wired = JSON.parse(JSON.stringify(crew)) as { multiSelect?: Record<string, unknown> };
    expect(wired.multiSelect).toEqual({ min: 1 });
    expect(Object.keys(wired.multiSelect!)).not.toContain("max");
  });

  it("still carries a cap the game DID give, unchanged", async () => {
    const engine = await warmEngine();

    const pick = await engine.resolvePick(
      "player-a",
      "deploy",
      "crew",
      { ship: "dory" },
      STAMP,
    );

    expect(JSON.parse(JSON.stringify(pick.multiSelect))).toEqual({ min: 1, max: 2 });
  });
});

describe("#378 — one pick, re-asked with the arguments bound so far", () => {
  it("resolves the cap from the ship the player has chosen", async () => {
    const engine = await warmEngine();

    const dory = await engine.resolvePick("player-a", "deploy", "crew", { ship: "dory" }, STAMP);
    const skiff = await engine.resolvePick("player-a", "deploy", "crew", { ship: "skiff" }, STAMP);

    expect(dory.multiSelect).toEqual({ min: 1, max: 2 });
    expect(skiff.multiSelect).toEqual({ min: 1, max: 1 });
  });

  it("answers the selection's candidates too, evaluated with the same args", async () => {
    const engine = await warmEngine();

    const pick = await engine.resolvePick("player-a", "deploy", "crew", { ship: "dory" }, STAMP);

    expect(pick.choices?.map((choice) => choice.value)).toEqual(["ash", "vale"]);
  });

  it("answers an ELEMENT selection's candidates in the same shape", async () => {
    const engine = await warmEngine();

    const pick = await engine.resolvePick("player-a", "deploy", "ship", {}, STAMP);

    expect(pick.choices?.map((choice) => choice.value)).toEqual(["dory", "skiff"]);
  });

  it("REFUSES an action this world does not offer, naming what it does", async () => {
    const engine = await warmEngine();

    await expect(
      engine.resolvePick("player-a", "nosuchverb", "crew", {}, STAMP),
    ).rejects.toThrow(/nosuchverb/);
  });

  it("REFUSES args carrying a key no pick declares, as the command itself would (#665)", async () => {
    const engine = await warmEngine();
    const refusal = {
      code: "undeclared-arg",
      message: "'deploy' was sent 'bribe', which is not one of its picks. It takes: ship, crew.",
    };

    expect(() =>
      engine.pickPartitions("player-a", "deploy", "crew", { ship: "dory", bribe: 100 }, STAMP.now),
    ).toThrow(expect.objectContaining(refusal));
    await expect(
      engine.resolvePick("player-a", "deploy", "crew", { ship: "dory", bribe: 100 }, STAMP),
    ).rejects.toMatchObject(refusal);
  });

  it("REFUSES a selection the action does not have", async () => {
    const engine = await warmEngine();

    await expect(
      engine.resolvePick("player-a", "deploy", "nosuchpick", {}, STAMP),
    ).rejects.toThrow(/nosuchpick/);
  });

  it("says which partitions re-asking this pick still needs, before running it", async () => {
    const engine = newEngine();

    expect(engine.pickPartitions("player-a", "deploy", "crew", { ship: "dory" }, STAMP.now)).toEqual([FLEET]);

    await engine.hydrate([FLEET]);
    expect(engine.pickPartitions("player-a", "deploy", "crew", { ship: "dory" }, STAMP.now)).toEqual([]);
  });
});

describe("#384 — an offer cannot write to the world it is describing", () => {
  const meddle = worldAction<FleetGame>("meddle")
    .needs(() => [FLEET])
    .chooseFrom("ship", {
      choices: ({ world }) => {
        (world.partition(FLEET) as Dock).name = "tampered";
        return ["dory"];
      },
    })
    .execute(() => {});

  const greying = worldAction<FleetGame>("greying")
    .needs(() => [FLEET])
    .disabled(({ world }) => {
      (world.partition(FLEET) as Dock).name = "tampered";
      return false;
    })
    .execute(() => {});

  it("REFUSES a write from a candidate callback, and leaves the world alone", async () => {
    const engine = await engineFor(meddle);

    await expect(engine.offersFor("player-a", STAMP)).rejects.toThrow(
      /A read-only view of this world tried to write/,
    );
    expect(await engine.serializePartitions([FLEET])).toMatchObject({
      [FLEET]: expect.stringContaining('"dock"') as unknown as string,
    });
  });

  it("REFUSES a write from a disabled predicate, which runs before any pick", async () => {
    const engine = await engineFor(greying);

    await expect(engine.offersFor("player-a", STAMP)).rejects.toThrow(
      /A read-only view of this world tried to write/,
    );
  });

  it("REFUSES the same write through a re-asked pick (#378)", async () => {
    const engine = await engineFor(meddle);

    await expect(
      engine.resolvePick("player-a", "meddle", "ship", {}, STAMP),
    ).rejects.toThrow(/A read-only view of this world tried to write/);
  });

  const meddleViaGame = worldAction<FleetGame>("meddleViaGame")
    .needs(() => [FLEET])
    .chooseFrom("ship", {
      choices: ({ game }) => {
        game.ship("dory").hold = 0;
        return ["dory"];
      },
    })
    .execute(() => {});

  const meddlingRule = worldAction<FleetGame>("meddlingRule")
    .needs(() => [FLEET])
    .disabled(({ game }) => {
      game.ship("dory").hold = 0;
      return false;
    })
    .execute(() => {});

  it("REFUSES a write through ctx.game, not only through world.partition", async () => {
    const engine = await engineFor(meddleViaGame);

    await expect(engine.offersFor("player-a", STAMP)).rejects.toThrow(
      /A read-only view of this world tried to write/,
    );
  });

  it("REFUSES a write from the action's own disabled rule", async () => {
    const engine = await engineFor(meddlingRule);

    await expect(engine.offersFor("player-a", STAMP)).rejects.toThrow(
      /A read-only view of this world tried to write/,
    );
  });

  const viaPlayer = (player: Player) => (player.game as FleetGame).ship("dory");

  const meddlingCondition = worldAction<FleetGame>("meddlingCondition")
    .needs(() => [FLEET])
    .condition({
      "may meddle": ({ player }) => {
        viaPlayer(player).hold = 1;
        return true;
      },
    })
    .execute(() => {});

  const meddlingPick = worldAction<FleetGame>("meddlingPick")
    .needs(() => [FLEET])
    .chooseFrom("ship", {
      choices: ({ player }) => {
        viaPlayer(player).hold = 1;
        return ["dory"];
      },
    })
    .execute(() => {});

  const meddlingQuote = worldAction<FleetGame>("meddlingQuote")
    .needs(() => [FLEET])
    .chooseFrom("ship", { choices: () => ["dory"] })
    .quote((_args, { player }) => {
      viaPlayer(player).hold = 1;
      return null;
    })
    .execute(() => {});

  it("REFUSES a write through ctx.player.game from a condition (#794)", async () => {
    const engine = await engineFor(meddlingCondition);

    await expect(engine.offersFor("player-a", STAMP)).rejects.toThrow(
      /A read-only view of this world tried to write/,
    );
    expect(await engine.serializePartitions([FLEET])).toMatchObject({
      [FLEET]: expect.stringContaining('"hold":700') as unknown as string,
    });
  });

  it("REFUSES a write through ctx.player.game from a pick's choices (#794)", async () => {
    const engine = await engineFor(meddlingPick);

    await expect(engine.offersFor("player-a", STAMP)).rejects.toThrow(
      /A read-only view of this world tried to write/,
    );
    await expect(
      engine.resolvePick("player-a", "meddlingPick", "ship", {}, STAMP),
    ).rejects.toThrow(/A read-only view of this world tried to write/);
  });

  it("REFUSES a write through ctx.player.game from a quote (#794)", async () => {
    const engine = await engineFor(meddlingQuote);

    await expect(
      engine.resolveQuote("player-a", "meddlingQuote", { ship: "dory" }, STAMP),
    ).rejects.toThrow(/A read-only view of this world tried to write/);
    expect(await engine.serializePartitions([FLEET])).toMatchObject({
      [FLEET]: expect.stringContaining('"hold":700') as unknown as string,
    });
  });

  const ownedBy = (game: FleetGame, player: Player): string[] => {
    const dory = game.first(Ship, "dory")!;
    if (dory.player !== player) throw new Error("the dory's player is not ctx.player");
    if (player.my(Ship) !== dory) throw new Error("player.my(Ship) is not the dory");
    const mine = player.allMy(Ship).map((ship) => ship.name!);
    const byFinder = game.all(Ship, { player }).map((ship) => ship.name!);
    const byPredicate = game.all(Ship, (ship) => ship.player === player).map((ship) => ship.name!);
    if (byFinder.join() !== mine.join() || byPredicate.join() !== mine.join()) {
      throw new Error(`owner reads disagree: ${mine.join()} / ${byFinder.join()} / ${byPredicate.join()}`);
    }
    return mine;
  };

  const sailMine = worldAction<FleetGame>("sailMine")
    .needs(() => [FLEET])
    .condition({ "owns a ship": ({ game, player }) => ownedBy(game, player).length > 0 })
    .chooseFrom("ship", { choices: ({ game, player }) => ownedBy(game, player) })
    .quote((_args, { game, player }) => [`You own ${ownedBy(game, player).join()}.`])
    .execute(() => {});

  it("still matches an owned element to ctx.player in an offer (#794)", async () => {
    const engine = await engineFor(sailMine, 1);

    const [offer] = await engine.offersFor("player-a", STAMP);

    expect(offer!.name).toBe("sailMine");
    expect(offer!.selections[0]!.choices?.map((choice) => choice.value)).toEqual(["dory"]);
  });

  it("still matches an owned element to ctx.player in a pick and a quote (#794)", async () => {
    const engine = await engineFor(sailMine, 1);

    const pick = await engine.resolvePick("player-a", "sailMine", "ship", {}, STAMP);
    const quote = await engine.resolveQuote("player-a", "sailMine", { ship: "dory" }, STAMP);

    expect(pick.choices?.map((choice) => choice.value)).toEqual(["dory"]);
    expect(quote).toEqual(["You own dory."]);
  });

  it("still lets an offer READ everything its declaration named", async () => {
    const engine = await engineFor(deploy);

    const [offer] = await engine.offersFor("player-a", STAMP);

    expect(offer!.selections.find((pick) => pick.name === "ship")!.choices).toHaveLength(2);
  });
});

describe("#393 — a submitted choice that is no longer listed", () => {
  const board = (unavailable?: Parameters<WorldAction<FleetGame>["chooseFrom"]>[1]["unavailable"]) =>
    worldAction<FleetGame>("board")
      .needs(() => [FLEET])
      .chooseFrom("ship", {
        choices: ({ game }) => game.all(Ship).map((ship) => ship.name!),
        unavailable,
      })
      .execute(() => {});

  it("refuses in plain words when the game says nothing", async () => {
    const engine = await engineFor(board());

    await expect(
      engine.applyCommand("player-a", { name: "board", args: { ship: "galleon" } }, COMMAND_STAMP),
    ).rejects.toThrow(
      /^That choice is no longer available\. Things changed while you were choosing, so please choose again\.$/,
    );
  });

  it("refuses in the game's own words, with the world in scope", async () => {
    const engine = await engineFor(
      board((value, { world, player }) => {
        const dock = world.partition(FLEET) as Dock;
        return `The ${String(value)} has left ${dock.name} before seat ${player.seat} could board. Pick another ship.`;
      }),
    );

    await expect(
      engine.applyCommand("player-a", { name: "board", args: { ship: "galleon" } }, COMMAND_STAMP),
    ).rejects.toThrow(/^The galleon has left dock before seat 1 could board\. Pick another ship\.$/);
  });
});

describe("#798 — a read answers only for an offered action", () => {
  const hidden = worldAction<FleetGame>("hidden")
    .needs(() => [FLEET])
    .condition({ "never offered": () => false })
    .chooseFrom("ship", { choices: ({ game }) => game.all(Ship).map((ship) => ship.name!) })
    .quote(() => ["secret price"])
    .execute(() => {});

  const greyed = worldAction<FleetGame>("greyed")
    .needs(() => [FLEET])
    .disabled(() => "The dock is closed.")
    .chooseFrom("ship", { choices: ({ game }) => game.all(Ship).map((ship) => ship.name!) })
    .quote(() => ["closed price"])
    .execute(() => {});

  const notOffered = { code: "unknown-command", message: expect.stringContaining('"hidden"') as unknown };

  it("REFUSES a pick and a quote on an action whose condition is false", async () => {
    const engine = await engineFor(hidden);

    expect(await engine.offersFor("player-a", STAMP)).toEqual([]);
    await expect(
      engine.resolvePick("player-a", "hidden", "ship", {}, STAMP),
    ).rejects.toMatchObject(notOffered);
    await expect(
      engine.resolveQuote("player-a", "hidden", { ship: "dory" }, STAMP),
    ).rejects.toMatchObject(notOffered);
  });

  const captains = worldAction<FleetGame>("captains")
    .needs(() => [FLEET])
    .condition({ "seat 1 with a ship": ({ game, player }) => player.seat === 1 && game.all(Ship).length > 0 })
    .chooseFrom("ship", { choices: ({ game }) => game.all(Ship).map((ship) => ship.name!) })
    .quote(() => ["captain's price"])
    .execute(() => {});

  it("decides by the asking seat, against what round zero loaded", async () => {
    // Cold, so the fleet arrives only through the read's own round zero.
    const engine = new BoardSmithWorldEngine({
      game: newGame(),
      seats: new Map([["player-a", 1], ["player-b", 2]]),
      store: new MapStore(genesis()),
      actions: [captains],
      view: () => [FLEET],
    });
    const refused = { code: "unknown-command", message: expect.stringContaining('"captains"') as unknown };

    const pick = await engine.resolvePick("player-a", "captains", "ship", {}, STAMP);
    const quote = await engine.resolveQuote("player-a", "captains", { ship: "dory" }, STAMP);

    expect(pick.choices?.map((choice) => choice.value)).toEqual(["dory", "skiff"]);
    expect(quote).toEqual(["captain's price"]);
    await expect(
      engine.resolvePick("player-b", "captains", "ship", {}, STAMP),
    ).rejects.toMatchObject(refused);
    await expect(
      engine.resolveQuote("player-b", "captains", { ship: "dory" }, STAMP),
    ).rejects.toMatchObject(refused);
  });

  it("still answers a disabled action, which the offer shows greyed with its picks", async () => {
    const engine = await engineFor(greyed);

    const [offer] = await engine.offersFor("player-a", STAMP);
    const pick = await engine.resolvePick("player-a", "greyed", "ship", {}, STAMP);
    const quote = await engine.resolveQuote("player-a", "greyed", { ship: "dory" }, STAMP);

    expect(offer!.disabled).toBe("The dock is closed.");
    expect(pick.choices?.map((choice) => choice.value)).toEqual(
      offer!.selections[0]!.choices?.map((choice) => choice.value),
    );
    expect(quote).toEqual(["closed price"]);
  });
});

describe("#1129 — a command checks the condition before the disabled rule", () => {
  it("refuses as unavailable and never runs the disabled rule", async () => {
    const calls: string[] = [];
    const guarded = worldAction<FleetGame>("guarded")
      .needs(() => [FLEET])
      .condition({ "never offered": () => (calls.push("condition"), false) })
      .disabled(() => {
        calls.push("disabled");
        throw new Error("the disabled rule ran without its condition");
      })
      .execute(() => {});
    const engine = await engineFor(guarded);

    await expect(
      engine.applyCommand("player-a", { name: "guarded", args: {} }, COMMAND_STAMP),
    ).rejects.toThrow(/^Action is not available$/);
    expect(calls).toEqual(["condition"]);
  });
});

describe("#978: a built-in collection keyed by a player or element", () => {
  class LedgerGame extends FleetGame {
    ranks = new Map<Player, string>();
    flagged = new Set<Ship>();
    marks = new WeakMap<Ship, string>();
    commands = new Map<Player, Ship>();
    tallies = new Uint8Array([3, 1, 2]);
  }

  const ledger = () => new LedgerGame({ playerCount: 2, seed: "fleet", worldMode: true, elementIdKey: TEST_WORLD_ELEMENT_ID_KEY });

  async function ledgerEngine(action: ActionDefinition, game = ledger()) {
    const engine = new BoardSmithWorldEngine({
      game,
      seats: new Map([["player-a", 1]]),
      store: new MapStore(genesis()),
      actions: [action],
      view: () => [FLEET],
    });
    await engine.hydrate([FLEET]);
    const dory = game.ship("dory");
    game.ranks.set(game.players[0]!, "captain");
    game.flagged.add(dory);
    game.marks.set(dory, "flagship");
    game.commands.set(game.players[0]!, dory);
    return engine;
  }

  const lookups = (game: LedgerGame, player: Player): string[] => {
    const dory = game.ship("dory");
    return [
      String(game.ranks.get(player)),
      String(game.ranks.has(player)),
      String(game.flagged.has(dory)),
      String(game.marks.get(dory)),
    ];
  };
  const FOUND = ["captain", "true", "true", "flagship"];

  const muster = worldAction<LedgerGame>("muster")
    .needs(() => [FLEET])
    .condition({ "is ranked": ({ game, player }) => game.ranks.has(player) })
    .chooseFrom("ship", {
      choices: ({ game, player }) => [...lookups(game, player), ...game.all(Ship).filter((ship) => game.flagged.has(ship)).map((ship) => ship.name!)],
    })
    .quote((_args, { game, player }) => lookups(game, player))
    .execute(() => {});

  it("finds the entry from an offer's condition and choices", async () => {
    const engine = await ledgerEngine(muster);

    const [offer] = await engine.offersFor("player-a", STAMP);

    expect(offer!.name).toBe("muster");
    expect(offer!.selections[0]!.choices?.map((choice) => choice.value)).toEqual([...FOUND, "dory"]);
  });

  it("finds the entry from a re-asked pick and a quote", async () => {
    const engine = await ledgerEngine(muster);

    const pick = await engine.resolvePick("player-a", "muster", "ship", {}, STAMP);
    const quote = await engine.resolveQuote("player-a", "muster", { ship: "dory" }, STAMP);

    expect(pick.choices?.map((choice) => choice.value)).toEqual([...FOUND, "dory"]);
    expect(quote).toEqual(FOUND);
  });

  const quoting = (name: string, read: (game: LedgerGame, player: Player) => void) =>
    worldAction<LedgerGame>(name)
      .needs(() => [FLEET])
      .chooseFrom("ship", { choices: () => ["dory"] })
      .quote((_args, { game, player }) => {
        read(game, player);
        return null;
      })
      .execute(() => {});

  it("still REFUSES a write to the collection itself", async () => {
    for (const write of [
      (game: LedgerGame, player: Player) => game.ranks.set(player, "mutineer"),
      (game: LedgerGame) => game.flagged.delete(game.ship("dory")),
      (game: LedgerGame) => game.marks.set(game.ship("skiff"), "decoy"),
    ]) {
      const engine = await ledgerEngine(quoting("rewrite", write));
      await expect(
        engine.resolveQuote("player-a", "rewrite", { ship: "dory" }, STAMP),
      ).rejects.toThrow(/cannot call "(set|delete)" on a (Map|Set|WeakMap): it is not one of the built-in reads/);
    }
  });

  it("REFUSES a TypedArray write and a collection method not known to be a read (#1171)", async () => {
    for (const write of [
      (game: LedgerGame) => game.tallies.fill(0),
      (game: LedgerGame) => game.tallies.sort(),
      (game: LedgerGame, player: Player) => (game.ranks as unknown as { stamp(key: Player): void }).stamp(player),
    ]) {
      const game = ledger();
      Object.assign(game.ranks, { stamp(this: Map<Player, string>, key: Player) { this.set(key, "stamped"); } });
      const engine = await ledgerEngine(quoting("rewrite", write), game);
      await expect(
        engine.resolveQuote("player-a", "rewrite", { ship: "dory" }, STAMP),
      ).rejects.toThrow(/cannot call "(fill|sort|stamp)" on a (Uint8Array|Map): it is not one of the built-in reads/);
      expect([...game.tallies]).toEqual([3, 1, 2]);
      expect(game.ranks.get(game.players[0]!)).toBe("captain");
    }
  });

  it("still answers a collection's size, iteration and a TypedArray's reads (#1171)", async () => {
    const engine = await ledgerEngine(
      worldAction<LedgerGame>("count")
        .needs(() => [FLEET])
        .chooseFrom("ship", { choices: () => ["dory"] })
        .quote((_args, { game }) => [
          game.ranks.size, [...game.ranks.values()], game.flagged.size, [...game.flagged].map((ship) => ship.name),
          game.tallies.length, game.tallies.at(-1), [...game.tallies.slice(1)], game.tallies.indexOf(1),
        ].map(String))
        .execute(() => {}),
    );
    expect(await engine.resolveQuote("player-a", "count", { ship: "dory" }, STAMP)).toEqual([
      "1", "captain", "1", "dory", "3", "2", "1,2", "1",
    ]);
  });

  it("keeps forEach's thisArg for a callback that reads this", async () => {
    let seen = "";
    const engine = await ledgerEngine(quoting("tally", (game: LedgerGame) => {
      game.flagged.forEach(function (this: { tag: string }) { seen = this.tag; }, { tag: "kept" });
    }));
    await engine.resolveQuote("player-a", "tally", { ship: "dory" }, STAMP);
    expect(seen).toBe("kept");
  });

  it("hands forEach and iteration read-only entries", async () => {
    for (const write of [
      (game: LedgerGame) => game.flagged.forEach((ship) => { ship.hold = 1; }),
      (game: LedgerGame) => { for (const ship of game.flagged) ship.hold = 1; },
      (game: LedgerGame, player: Player) => { game.commands.get(player)!.hold = 1; },
    ]) {
      const engine = await ledgerEngine(quoting("rewrite", write));
      await expect(
        engine.resolveQuote("player-a", "rewrite", { ship: "dory" }, STAMP),
      ).rejects.toThrow(/A read-only view of this world tried to write/);
      expect(await engine.serializePartitions([FLEET])).toMatchObject({
        [FLEET]: expect.stringContaining('"hold":700') as unknown as string,
      });
    }
  });
});
