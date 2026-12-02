import { describe, expect, expectTypeOf, it } from "vitest";
import { BoardSmithWorldEngine } from "./engine.js";
import {
  worldAction,
  worldClockAction,
  type WorldActionContext,
  type WorldNeedsContext,
} from "./action.js";
import { worldBudgets } from "./budgets.js";
import type { ActionDefinition, GameElement } from "../engine/index.js";
import {
  COMMONS,
  Commons,
  Holding,
  OFFER,
  SETTLERS,
  STAMP,
  STANDING_MAX,
  VillageFixture,
  applyThroughWalk as apply,
  holdingId,
  holdingPartition,
  neighboursOf as neighbourSeats,
  newVillageEngine,
  villageGenesis as genesis,
  CountingStore,
  declarationWriter,
  expectBurnSettled,
  expectDeclarationWriteRefused,
  fireThroughWalk,
} from "./village.test-helper.js";
import { TEST_WORLD_ELEMENT_ID_KEY } from "../engine/element/world-element-id-key.test-helper.js";

const arrival = (now: number) => ({ kind: "arrival", now }) as const;


function newEngine(actions: readonly ActionDefinition[] = [gather, tend, settleBurn]) {
  return newVillageEngine(actions);
}

const tend = worldAction<VillageFixture>("tend")
  .prompt("Spend a log putting timber back on a neighbour's land")
  .needs(({ player }) => [holdingPartition(player.seat)])
  .disabled(({ game, player }) =>
    game.holdingOf(player.seat).woodpile < 1 ? "You have no log to spend" : false,
  )
  .chooseElement("neighbour", {
    needs: ({ player }) => neighbourSeats(player.seat).map(holdingPartition),
    elements: ({ game, player }) => neighbourSeats(player.seat).map((s) => game.holdingOf(s)),
    disabled: (holding) => (holding.standing >= 8 ? "Already at full growth" : false),
  })
  .execute(({ neighbour }, ctx) => {
    const own = ctx.game.holdingOf(ctx.player.seat);
    own.woodpile -= 1;
    neighbour.standing += 2;
    ctx.world.emit(holdingPartition(neighbour.seat), { tended: 2 });
  });

const neighbourPick = {
  needs: ({ player }: WorldNeedsContext<VillageFixture>) => neighbourSeats(player.seat).map(holdingPartition),
  elements: ({ game, player }: WorldActionContext<VillageFixture>) =>
    neighbourSeats(player.seat).map((s) => game.holdingOf(s)),
};

const gather = worldAction<VillageFixture>("gather")
  .needs(({ player }) => [holdingPartition(player.seat)])
  .execute((_args, ctx) => {
    const own = ctx.game.holdingOf(ctx.player.seat);
    own.woodpile += own.standing;
    own.standing = 0;
    ctx.world.schedule({ delayMs: 1000, action: "settleBurn", key: `burn:${ctx.player.seat}`, args: { holding: holdingPartition(ctx.player.seat) } });
    ctx.world.emit(holdingPartition(ctx.player.seat), { gathered: own.woodpile });
  });

const settleBurn = worldClockAction<VillageFixture>("settleBurn")
  .prompt("The clock: a slow burn reaching the fire")
  .needs(({ args }) => [COMMONS, String(args.holding)])
  .execute((args, ctx) => {
    const holding = ctx.world.partition(String(args.holding)) as Holding;
    const commons = ctx.world.partition(COMMONS) as Commons;
    commons.embers += holding.woodpile;
    holding.woodpile = 0;
    ctx.world.emit(COMMONS, { embers: commons.embers });
  });







describe("a world action's offer", () => {
  it("offers a neighbouring holding by element, not every holding there is", async () => {
    const { engine } = newEngine();
    const offers = await engine.offersFor("p3", OFFER);

    const tendOffer = offers.find((offer) => offer.name === "tend");
    expect(tendOffer).toBeDefined();
    expect(tendOffer!.selections).toHaveLength(1);

    const pick = tendOffer!.selections[0]!;
    expect(pick.type).toBe("element");
    expect(pick.validElements).toHaveLength(2);
  });

  it("leaves the clock's own action out of a seat's offer", async () => {
    const { engine } = newEngine();
    const offers = await engine.offersFor("p1", OFFER);
    expect(offers.map((offer) => offer.name)).toEqual(["gather", "tend"]);
  });

  it("refuses a seat that sends the clock's own action anyway", async () => {
    const { engine } = newEngine();
    await expect(
      apply(engine, "p1", { name: "settleBurn", args: { holding: holdingPartition(1) } }),
    ).rejects.toThrow(/clock at work/);
  });

  it("greys an action out with its reason rather than hiding it", async () => {
    const { engine, game } = newEngine();
    await apply(engine, "p2", { name: "tend", args: { neighbour: await holdingId(engine, game, 3) } });

    const offers = await engine.offersFor("p2", OFFER);
    const tendOffer = offers.find((offer) => offer.name === "tend");
    expect(tendOffer?.disabled).toBe("You have no log to spend");
  });

  it("says why a candidate cannot be taken instead of accepting the click", async () => {
    const { engine, game } = newEngine();
    await apply(engine, "p1", { name: "tend", args: { neighbour: await holdingId(engine, game, 2) } });

    const offers = await engine.offersFor("p3", OFFER);
    const pick = offers.find((offer) => offer.name === "tend")!.selections[0]!;
    const byId = new Map(pick.validElements!.map((element) => [element.id, element.disabled]));
    expect(byId.get(game.holdingOf(2).id)).toBe("Already at full growth");
    expect(byId.get(game.holdingOf(4).id)).toBeUndefined();
  });

  it("still offers a DISABLED action whose every candidate is greyed out, with its reason", async () => {
    const { engine, game } = newEngine();
    await apply(engine, "p3", { name: "tend", args: { neighbour: await holdingId(engine, game, 2) } });
    await apply(engine, "p5", { name: "tend", args: { neighbour: await holdingId(engine, game, 4) } });
    expect(game.holdingOf(2).standing).toBeGreaterThanOrEqual(STANDING_MAX);
    expect(game.holdingOf(4).standing).toBeGreaterThanOrEqual(STANDING_MAX);
    expect(game.holdingOf(3).woodpile).toBe(0);

    const offers = await engine.offersFor("p3", OFFER);
    const tendOffer = offers.find((offer) => offer.name === "tend");
    expect(tendOffer, `The world offered this seat ${JSON.stringify(offers.map((o) => o.name))}.`)
      .toBeDefined();
    expect(tendOffer!.disabled).toBe("You have no log to spend");
    expect(tendOffer!.selections[0]!.validElements).toHaveLength(2);
  });

  it("still drops an ENABLED action whose every candidate is greyed out", async () => {
    const nothingToTake = worldAction<VillageFixture>("nothingToTake")
      .needs(({ player }) => [holdingPartition(player.seat)])
      .chooseElement("neighbour", { ...neighbourPick, disabled: () => "Not this one" })
      .execute(() => {});
    const { engine } = newEngine([nothingToTake]);
    expect((await engine.offersFor("p3", OFFER)).map((offer) => offer.name)).toEqual([]);
  });

  it("hands a selection's prepared value to every disabled call, prepared once per evaluation (#334)", async () => {
    let prepares = 0;
    let disabledCalls = 0;
    const tendTallest = worldAction<VillageFixture>("tendTallest")
      .needs(({ player }) => [holdingPartition(player.seat)])
      .chooseElement("neighbour", {
        ...neighbourPick,
        prepare: ({ game, player }) => {
          prepares++;
          return Math.max(...neighbourSeats(player.seat).map((s) => game.holdingOf(s).standing));
        },
        disabled: (holding, _ctx, tallest) => {
          disabledCalls++;
          return holding.standing < tallest ? "Tend the tallest neighbour" : false;
        },
      })
      .execute(() => {});
    const { engine } = newEngine([tendTallest]);
    const offer = (await engine.offersFor("p3", OFFER)).find((o) => o.name === "tendTallest");
    expect(offer).toBeDefined();
    expect(offer!.selections[0]!.validElements).toHaveLength(2);
    expect(prepares).toBeGreaterThan(0);
    expect(disabledCalls).toBe(prepares * 2);
  });

  it("loads nothing beyond what the seat's own view already names", async () => {
    const { engine, store } = newEngine();
    await engine.hydrate([COMMONS, holdingPartition(4)]);
    store.reads.length = 0;

    await engine.offersFor("p4", OFFER);
    expect(store.reads.sort()).toEqual([holdingPartition(3), holdingPartition(5)]);
  });
});

describe("the ordered declaration walk", () => {
  it("asks one round at a time, each answerable against the last", async () => {
    const { engine } = newEngine();
    const command = { name: "tend", args: { neighbour: 0 } };

    const first = engine.commandNeeds("p2", command, arrival(STAMP.now), { declaredActivity: [], declaredNotices: [] }).partitions;
    expect(first).toEqual([holdingPartition(2)]);

    await engine.hydrate(first);
    expect([...engine.commandNeeds("p2", command, arrival(STAMP.now), { declaredActivity: [], declaredNotices: [] }).partitions].sort()).toEqual([
      holdingPartition(1),
      holdingPartition(3),
    ]);
  });

  it("ends when everything the walk named is resident", async () => {
    const { engine } = newEngine();
    const command = { name: "tend", args: { neighbour: 0 } };
    await engine.hydrate([holdingPartition(1), holdingPartition(2), holdingPartition(3)]);
    expect(engine.commandNeeds("p2", command, arrival(STAMP.now), { declaredActivity: [], declaredNotices: [] }).partitions).toEqual([]);
  });

  it("refuses a declaration that tries to write", async () => {
    const { engine } = newEngine([declarationWriter]);

    await expectDeclarationWriteRefused(engine);
  });
});

describe("dispatching a world action", () => {
  it("runs it through the engine's own executor and reports what it dirtied", async () => {
    const { engine, game } = newEngine();
    const target = await holdingId(engine, game, 3);
    const before = game.holdingOf(3).standing;
    const result = await apply(engine, "p2", { name: "tend", args: { neighbour: target } });

    expect(game.holdingOf(2).woodpile).toBe(0);
    expect(game.holdingOf(3).standing).toBe(before + 2);
    expect([...result.dirty].sort()).toEqual([
      holdingPartition(1),
      holdingPartition(2),
      holdingPartition(3),
    ]);
  });

  it("routes what the action emitted to the seats that can see it", async () => {
    const { engine, game } = newEngine();
    const result = await apply(engine, "p2", {
      name: "tend",
      args: { neighbour: await holdingId(engine, game, 3) },
    });
    expect(result.events).toEqual([
      { scope: holdingPartition(3), payload: { tended: 2 }, seats: [3] },
    ]);
  });

  it("leaves the world unchanged when the rules refuse", async () => {
    const { engine, game } = newEngine();
    await apply(engine, "p2", { name: "tend", args: { neighbour: await holdingId(engine, game, 3) } });
    const woodpile = game.holdingOf(2).woodpile;

    const other = await holdingId(engine, game, 1);
    await expect(
      apply(engine, "p2", { name: "tend", args: { neighbour: other } }),
    ).rejects.toThrow(/no log to spend/);
    expect(game.holdingOf(2).woodpile).toBe(woodpile);
  });

  it("refuses a partition the action did not declare", async () => {
    const reacher = worldAction<VillageFixture>("reacher")
      .needs(({ player }) => [holdingPartition(player.seat)])
      .execute((_args, ctx) => {
        ctx.world.partition(COMMONS);
      });
    const { engine } = newEngine([reacher]);
    await expect(apply(engine, "p1", { name: "reacher", args: {} })).rejects.toThrow(
      /did not declare/,
    );
  });
});

describe("the clock", () => {
  it("runs a seatless action with no player and its own arguments", async () => {
    const { engine, game } = newEngine();
    await apply(engine, "p1", { name: "gather", args: {} });
    const banked = game.holdingOf(1).woodpile;
    expect(banked).toBeGreaterThan(0);

    const result = await fireThroughWalk(
      engine,
      { name: "settleBurn", args: { holding: holdingPartition(1) } },
      { due: STAMP.now + 1000, missedCount: 0 },
    );

    expectBurnSettled(game, result, banked);
  });

  it("names the action a schedule wakes for", async () => {
    const { engine } = newEngine();
    const result = await apply(engine, "p1", { name: "gather", args: {} });
    expect(result.schedules).toEqual([
      {
        delayMs: 1000,
        action: "settleBurn",
        key: "burn:1",
        args: { holding: holdingPartition(1) },
      },
    ]);
  });
});

describe("what stops an author writing an O(world) enumeration", () => {
  it("refuses the unbounded element form at construction", () => {
    const searching = worldAction<VillageFixture>("searching")
      .needs(() => [])
      .chooseElement("anything", {} as never)
      .execute(() => {});
    expect(() => newEngine([searching])).toThrow(/names no candidates/);
  });

  it("REFUSES ctx.world.cancel() during an offer, as it does schedule (#177)", async () => {
    const forgetful = worldAction<VillageFixture>("forgetful")
      .needs(() => [])
      .disabled((ctx) => {
        (ctx as unknown as { world: { cancel(key: string): void } }).world.cancel("burn:1");
        return false;
      })
      .execute(() => {});
    const { engine } = newEngine([forgetful]);
    await expect(engine.offersFor("p1", OFFER)).rejects.toThrow(
      /called ctx\.world\.cancel\(\) while the world was deciding what to OFFER/,
    );
  });

  it("refuses a candidate outside what the step declared", async () => {
    const straying = worldAction<VillageFixture>("straying")
      .needs(({ player }) => [holdingPartition(player.seat)])
      .chooseElement("elsewhere", {
        elements: ({ game }) => [game.holdingOf(1), game.holdingOf(2), game.holdingOf(3)],
      })
      .execute(() => {});
    const { engine } = newEngine([straying]);
    await engine.hydrate([holdingPartition(1), holdingPartition(2), holdingPartition(3)]);
    await expect(engine.offersFor("p1", OFFER)).rejects.toThrow(/did not declare/);
  });

  it("refuses a selection past this host's candidate budget", async () => {
    const roster = worldAction<VillageFixture>("roster")
      .needs(({ player }) => [holdingPartition(player.seat)])
      .chooseElement("anybody", {
        needs: ({ player }) => neighbourSeats(player.seat).map(holdingPartition),
        elements: ({ game, player }) => neighbourSeats(player.seat).map((s) => game.holdingOf(s)),
      })
      .execute(() => {});
    const game = new VillageFixture({ playerCount: SETTLERS, seed: "village", worldMode: true, elementIdKey: TEST_WORLD_ELEMENT_ID_KEY });
    const engine = new BoardSmithWorldEngine({
      game,
      seats: new Map([["p1", 1]]),
      store: new CountingStore(genesis()),
      actions: [roster],
      view: () => [],
      // Steps under the worldBudgets() floor on purpose: this tests the engine's enforcement, not the validator's.
      budgets: { ...worldBudgets(), maxCandidatesPerSelection: 1 },
    });
    await expect(engine.offersFor("p1", OFFER)).rejects.toThrow(/allows 1 per selection/);
  });

  it("refuses a dependent selection, naming the fix", () => {
    const dependent = worldAction<VillageFixture>("dependent")
      .needs(() => [])
      .chooseElement("first", { elements: ({ game }) => [game.holdingOf(1)] })
      .chooseElement("second", { elements: ({ game }) => [game.holdingOf(2)] })
      .execute(() => {});
    (dependent.selections[1] as { dependsOn?: string }).dependsOn = "first";
    expect(() => newEngine([dependent])).toThrow(/one action per shape/);
  });

  it("refuses a seatless action that asks a question", () => {
    const chatty = worldClockAction<VillageFixture>("chatty");
    const built = chatty.execute(() => {});
    built.selections.push({ type: "choice", name: "who", choices: [] } as never);
    expect(() => newEngine([built])).toThrow(/nobody to ask/);
  });
});

describe("a world action outside a world", () => {
  it("says so rather than reporting a TypeError from inside the library", () => {
    const table = new VillageFixture({ playerCount: 2, seed: "table" });
    table.registerAction(tend);
    expect(() => table.performAction("tend", table.players[0]!, { neighbour: 1 })).toThrow(
      /only exists while a persistent world is running it/,
    );
  });
});

describe("a chain of rounds at one step", () => {
  const INDEX = "commons";

  it("asks the second round with what the first loaded in front of it", async () => {
    const seen: number[] = [];
    const chained = worldAction<VillageFixture>("chained")
      .needs(() => [INDEX])
      .needs(({ game }) => {
        const commons = game.first(Commons, "commons");
        if (commons === undefined) throw new Error("asked before the index was resident");
        seen.push(commons.embers);
        return [holdingPartition(1)];
      })
      .execute((_args, ctx) => {
        ctx.world.partition(holdingPartition(1));
      });

    const { engine } = newEngine([chained]);
    const command = { name: "chained", args: {} };

    expect(engine.commandNeeds("p1", command, arrival(STAMP.now), { declaredActivity: [], declaredNotices: [] }).partitions).toEqual([INDEX]);
    await engine.hydrate([INDEX]);
    expect(engine.commandNeeds("p1", command, arrival(STAMP.now), { declaredActivity: [], declaredNotices: [] }).partitions).toEqual([holdingPartition(1)]);
    await engine.hydrate([holdingPartition(1)]);
    expect(engine.commandNeeds("p1", command, arrival(STAMP.now), { declaredActivity: [], declaredNotices: [] }).partitions).toEqual([]);

    const result = await engine.applyCommand("p1", command, STAMP);
    expect([...result.dirty].sort()).toEqual([INDEX, holdingPartition(1)]);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((embers) => embers === 0)).toBe(true);
  });
});

describe("who may issue what", () => {
  it("refuses a scheduled event that names a seat's own action", async () => {
    const { engine } = newEngine();
    await expect(
      engine.onEvent({ name: "gather", args: {} }, { due: STAMP.now, missedCount: 0 }, {
        allowance: STAMP.allowance,
        presence: [],
        activity: null,
        declaredActivity: [],
        declaredNotices: [],
      }),
    ).rejects.toThrow(/a due event has no player/);
  });
});

describe("#376 — a world action can ask for a GROUP", () => {
  const crew = worldAction<VillageFixture>("crew")
    .prompt("Send a work party")
    .needs(({ player }) => [holdingPartition(player.seat)])
    .chooseFrom("size", {
      prompt: "How big a cart?",
      choices: [1, 2],
    })
    .chooseFrom("hands", {
      prompt: "Who goes?",
      needs: ({ player }) => neighbourSeats(player.seat).map(holdingPartition),
      choices: ({ player }) => neighbourSeats(player.seat),
      multiSelect: ({ args }) => ({ min: 1, max: Number(args.size) }),
    })
    .execute(({ hands }, ctx) => {
      ctx.game.holdingOf(ctx.player.seat).woodpile -= hands.length;
    });

  it("resolves a multiSelect choice to an ARRAY of the chosen values", async () => {
    const { engine, game } = newEngine([crew]);
    await engine.hydrate([holdingPartition(1)]);
    const before = game.holdingOf(1).woodpile;

    await apply(engine, "p1", { name: "crew", args: { size: 2, hands: neighbourSeats(1) } });

    expect(game.holdingOf(1).woodpile).toBe(before - 2);

    await expect(
      apply(engine, "p1", { name: "crew", args: { size: 2, hands: [] } }),
    ).rejects.toThrow(/at least 1 choice/);
  });

  it("REFUSES a party larger than the cart the earlier pick named", async () => {
    const { engine } = newEngine([crew]);
    await engine.hydrate([holdingPartition(1)]);

    await expect(
      apply(engine, "p1", { name: "crew", args: { size: 1, hands: neighbourSeats(1) } }),
    ).rejects.toThrow(/at most 1 choice/);
  });

  it("puts multiSelect on the SELECTION the engine reads", () => {
    const selection = crew.selections.find((s) => s.name === "hands");

    expect(selection).toBeDefined();
    expect((selection as { multiSelect?: unknown }).multiSelect).toBeTypeOf("function");
  });

  it("offers chooseElements, which the repeat refusal already told authors to use", async () => {
    const gang = worldAction<VillageFixture>("gang")
      .needs(({ player }) => [holdingPartition(player.seat)])
      .chooseElements("holdings", {
        needs: ({ player }) => neighbourSeats(player.seat).map(holdingPartition),
        elements: ({ game, player }) => neighbourSeats(player.seat).map((s) => game.holdingOf(s)),
        multiSelect: { min: 1, max: 2 },
      })
      .execute(({ holdings }) => {
        for (const holding of holdings) holding.standing += 1;
      });
    const { engine, game } = newEngine([gang]);
    const ids = [];
    for (const seat of neighbourSeats(1)) ids.push(await holdingId(engine, game, seat));
    const before = neighbourSeats(1).map((s) => game.holdingOf(s).standing);

    await apply(engine, "p1", { name: "gang", args: { holdings: ids } });

    expect(neighbourSeats(1).map((s) => game.holdingOf(s).standing)).toEqual(
      before.map((standing) => standing + 1),
    );
  });

  it("still REFUSES dependsOn, because a world offers every candidate at once", () => {
    const dependent = worldAction<VillageFixture>("dependent")
      .needs(({ player }) => [holdingPartition(player.seat)])
      .chooseFrom("which", { choices: [1, 2] })
      .chooseElement("holding", {
        needs: ({ player }) => neighbourSeats(player.seat).map(holdingPartition),
        elements: ({ game, player }) => neighbourSeats(player.seat).map((s) => game.holdingOf(s)),
      })
      .execute(() => {});
    (dependent.selections.find((s) => s.name === "holding") as { dependsOn?: string }).dependsOn =
      "which";

    expect(() => newEngine([dependent])).toThrow(/depends on another selection/);
  });
});

describe("#249 — a world action can ask for an ORDERED, REPEATABLE list", () => {
  const stopsSelection = (bounds: { min?: number; max?: number }) =>
    ({
      prompt: "Where to, in what order?",
      needs: ({ player }: { player: { seat: number } }) =>
        neighbourSeats(player.seat).map(holdingPartition),
      choices: ({ player }: { player: { seat: number } }) => neighbourSeats(player.seat),
      orderedList: bounds,
    }) as const;

  const errands = worldAction<VillageFixture>("errands")
    .prompt("Run errands, in order")
    .needs(({ player }) => [holdingPartition(player.seat)])
    .chooseFrom("stops", stopsSelection({ min: 1, max: 3 }))
    .execute(({ stops }, ctx) => {
      const own = ctx.game.holdingOf(ctx.player.seat);
      for (const seat of stops) {
        own.woodpile -= 1;
        ctx.game.holdingOf(seat).standing = Math.min(
          STANDING_MAX,
          ctx.game.holdingOf(seat).standing + 1,
        );
      }
      own.standing = stops.length;
    });

  it("dispatches a REPEATED identity and keeps the order the command carried", async () => {
    const { engine, game } = newEngine([errands]);
    const [first, second] = neighbourSeats(1);
    await engine.hydrate([holdingPartition(1)]);
    const before = game.holdingOf(1).woodpile;

    const seen: number[] = [];
    const watched = worldAction<VillageFixture>("watched")
      .needs(({ player }) => [holdingPartition(player.seat)])
      .chooseFrom("stops", stopsSelection({ min: 1, max: 3 }))
      .execute(({ stops }) => {
        seen.push(...stops);
      });

    const watcher = newEngine([watched]);
    await apply(watcher.engine, "p1", {
      name: "watched",
      args: { stops: [second, first, second] },
    });
    expect(seen).toEqual([second, first, second]);

    await apply(engine, "p1", { name: "errands", args: { stops: [first, first, second] } });
    expect(game.holdingOf(1).woodpile).toBe(before - 3);
    expect(game.holdingOf(1).standing).toBe(3);
  });

  it("REFUSES more ENTRIES than the cap, counting repeats as entries", async () => {
    const { engine } = newEngine([errands]);
    const [first] = neighbourSeats(1);
    await engine.hydrate([holdingPartition(1)]);

    await expect(
      apply(engine, "p1", { name: "errands", args: { stops: [first, first, first, first] } }),
    ).rejects.toThrow(/at most 3 choices/);
  });

  it("checks EVERY occurrence against the world's own candidates", async () => {
    const { engine } = newEngine([errands]);
    const [first] = neighbourSeats(1);
    const stranger = neighbourSeats(1).includes(4) ? 5 : 4;
    await engine.hydrate([holdingPartition(1)]);

    await expect(
      apply(engine, "p1", { name: "errands", args: { stops: [first, stranger, first] } }),
    ).rejects.toThrow(/That choice is no longer available/);
  });

  it("still REFUSES a repeated identity on an ordinary multiSelect", async () => {
    const party = worldAction<VillageFixture>("party")
      .needs(({ player }) => [holdingPartition(player.seat)])
      .chooseFrom("hands", {
        needs: ({ player }) => neighbourSeats(player.seat).map(holdingPartition),
        choices: ({ player }) => neighbourSeats(player.seat),
        multiSelect: { min: 1, max: 3 },
      })
      .execute(() => {});
    const { engine } = newEngine([party]);
    const [first] = neighbourSeats(1);
    await engine.hydrate([holdingPartition(1)]);

    await expect(
      apply(engine, "p1", { name: "party", args: { hands: [first, first] } }),
    ).rejects.toThrow(/duplicate choices/);
  });

  it("carries the ENTRY bounds on the offer, so the panel can build the list", async () => {
    const { engine } = newEngine([errands]);

    const offers = await engine.offersFor("p1", OFFER);
    const pick = offers.find((offer) => offer.name === "errands")!.selections[0]!;

    expect(pick.orderedList).toEqual({ min: 1, max: 3 });
    expect(pick.multiSelect).toBeUndefined();
    expect(pick.choices?.map((choice) => choice.value)).toEqual(neighbourSeats(1));
  });

  it("omits max on an UNBOUNDED list rather than serializing Infinity", async () => {
    const open = worldAction<VillageFixture>("open")
      .needs(({ player }) => [holdingPartition(player.seat)])
      .chooseFrom("stops", stopsSelection({ min: 1 }))
      .execute(() => {});
    const { engine } = newEngine([open]);

    const offers = await engine.offersFor("p1", OFFER);
    const pick = offers.find((offer) => offer.name === "open")!.selections[0]!;

    // JSON.stringify writes Infinity as null, and the panel reads null as a cap of nothing (ShufflewickPub #378).
    expect(JSON.parse(JSON.stringify(pick)).orderedList).toEqual({ min: 1 });
  });

  it("puts orderedList on the SELECTION the engine reads", () => {
    const selection = errands.selections.find((s) => s.name === "stops");

    expect(selection).toBeDefined();
    expect((selection as { orderedList?: unknown }).orderedList).toEqual({ min: 1, max: 3 });
    expect((selection as { multiSelect?: unknown }).multiSelect).toBeUndefined();
  });
});

describe("#627 — a world action's types say what the engine passes", () => {
  it("types a multiSelect or orderedList validate as the array, and an optional pick as possibly undefined", () => {
    worldAction<VillageFixture>("typed")
      .chooseFrom("set", {
        choices: [1, 2],
        multiSelect: 2,
        validate: (value) => {
          expectTypeOf(value).toEqualTypeOf<number[]>();
          return true;
        },
      })
      .chooseFrom("list", {
        choices: ["a"],
        orderedList: 2,
        validate: (value) => {
          expectTypeOf(value).toEqualTypeOf<string[]>();
          return true;
        },
      })
      .chooseFrom("maybe", { choices: [1], optional: "Not now" })
      .chooseElement("holding", { ...neighbourPick, optional: true })
      .chooseElements("holdings", { ...neighbourPick, optional: true })
      .enterText("note", { optional: true })
      .enterNumber("count", { optional: false })
      .execute((args) => {
        expectTypeOf(args.set).toEqualTypeOf<number[]>();
        expectTypeOf(args.maybe).toEqualTypeOf<number | undefined>();
        expectTypeOf(args.holding).toEqualTypeOf<Holding | undefined>();
        expectTypeOf(args.holdings).toEqualTypeOf<Holding[] | undefined>();
        expectTypeOf(args.note).toEqualTypeOf<string | undefined>();
        expectTypeOf(args.count).toEqualTypeOf<number>();
      });
  });
});

describe("#665 — a seat sends only an action's picks, on every road", () => {
  function peeking() {
    const calls: string[] = [];
    const peek = worldAction<VillageFixture>("peek")
      .needs(({ player }) => {
        calls.push("needs");
        return [holdingPartition(player.seat)];
      })
      .chooseFrom("look", {
        choices: () => {
          calls.push("choices");
          return ["glance", "stare"];
        },
      })
      .quote(() => {
        calls.push("quote");
        return null;
      })
      .execute(() => {
        calls.push("execute");
      });
    return { calls, ...newEngine([peek]) };
  }
  const BRIBED = { look: "glance", bribe: 100 };
  const REFUSAL = {
    code: "undeclared-arg",
    message: "'peek' was sent 'bribe', which is not one of its picks. It takes: look.",
  };

  it("refuses a command's declaration walk before any declaration runs", () => {
    const { engine, calls } = peeking();
    expect(() =>
      engine.commandNeeds("p1", { name: "peek", args: BRIBED }, arrival(STAMP.now), STAMP),
    ).toThrow(expect.objectContaining(REFUSAL));
    expect(calls).toEqual([]);
  });

  it("refuses the command itself as the caller's, before any declaration or handler runs", async () => {
    const { engine, calls } = peeking();
    await engine.hydrate([holdingPartition(1)]);
    await expect(engine.applyCommand("p1", { name: "peek", args: BRIBED }, STAMP)).rejects.toMatchObject(
      REFUSAL,
    );
    expect(calls).toEqual([]);
  });

  it("refuses a quote and a re-asked pick before any declaration, pick or quote runs", async () => {
    const { engine, calls } = peeking();
    await engine.hydrate([holdingPartition(1)]);
    const stamp = { now: STAMP.now, presence: [], activity: STAMP.activity };
    expect(() => engine.quotePartitions("p1", "peek", BRIBED, STAMP.now)).toThrow(
      expect.objectContaining(REFUSAL),
    );
    expect(() => engine.pickPartitions("p1", "peek", "look", BRIBED, STAMP.now)).toThrow(
      expect.objectContaining(REFUSAL),
    );
    await expect(engine.resolveQuote("p1", "peek", BRIBED, stamp)).rejects.toMatchObject(REFUSAL);
    await expect(engine.resolvePick("p1", "peek", "look", BRIBED, stamp)).rejects.toMatchObject(REFUSAL);
    expect(calls).toEqual([]);
  });

  it("still takes a command that sends only its picks", async () => {
    const { engine, calls } = peeking();
    await apply(engine, "p1", { name: "peek", args: { look: "glance" } });
    expect(calls).toContain("execute");
  });

  describe("#1328 — a command missing a required pick is refused before a round reads it", () => {
    function building() {
      const read: unknown[] = [];
      const build = worldAction<VillageFixture>("build")
        .chooseFrom("plot", { choices: () => ["east", "west"] })
        .chooseFrom("note", { choices: () => ["quick"], optional: true })
        .needs(({ player, args }) => {
          read.push(args.plot);
          return [holdingPartition(player.seat)];
        })
        .execute(() => {});
      return { read, ...newEngine([build]) };
    }
    const MISSING = { code: "missing-pick", message: "Missing required selection: plot" };

    it.each([{}, { plot: null }])("refuses the walk for %o before any round reads its args", (args) => {
      const { engine, read } = building();
      expect(() =>
        engine.commandNeeds("p1", { name: "build", args }, arrival(STAMP.now), STAMP),
      ).toThrow(expect.objectContaining(MISSING));
      expect(read).toEqual([]);
    });

    it("refuses the command itself before any round reads its args", async () => {
      const { engine, read } = building();
      await engine.hydrate([holdingPartition(1)]);
      await expect(engine.applyCommand("p1", { name: "build", args: {} }, STAMP)).rejects.toMatchObject(
        MISSING,
      );
      expect(read).toEqual([]);
    });

    it("takes a command that leaves out only an optional pick", async () => {
      const { engine, read } = building();
      await apply(engine, "p1", { name: "build", args: { plot: "east" } });
      expect(read).toContain("east");
    });
  });

  describe("#1338 — a re-asked pick missing an earlier required pick is refused before its round reads it", () => {
    function sizing() {
      const read: unknown[] = [];
      const build = worldAction<VillageFixture>("build")
        .chooseFrom("note", { choices: () => ["quick"], optional: true })
        .chooseFrom("plot", { choices: () => ["east", "west"] })
        .chooseFrom("size", {
          choices: () => ["small", "large"],
          needs: ({ player, args }) => {
            read.push(args.plot);
            return [holdingPartition(player.seat)];
          },
        })
        .execute(() => {});
      return { read, ...newEngine([build]) };
    }
    const MISSING = { code: "missing-pick", message: "Missing required selection: plot" };
    const stamp = { now: STAMP.now, presence: [], activity: STAMP.activity };

    it.each([{}, { plot: null }])("refuses the pick for %o before any round reads its args", async (args) => {
      const { engine, read } = sizing();
      await engine.hydrate([holdingPartition(1)]);
      expect(() => engine.pickPartitions("p1", "build", "size", args, STAMP.now)).toThrow(
        expect.objectContaining(MISSING),
      );
      await expect(engine.resolvePick("p1", "build", "size", args, stamp)).rejects.toMatchObject(MISSING);
      expect(read).toEqual([]);
    });

    it("answers a pick whose earlier picks are bound, an optional one left out", async () => {
      const { engine, read } = sizing();
      await engine.hydrate([holdingPartition(1)]);
      expect(engine.pickPartitions("p1", "build", "size", { plot: "east" }, STAMP.now)).toEqual([]);
      await engine.resolvePick("p1", "build", "size", { plot: "east" }, stamp);
      expect(read).toEqual(["east", "east"]);
    });

    it("does not ask for the asked pick itself or a later one", async () => {
      const { engine } = sizing();
      await engine.hydrate([holdingPartition(1)]);
      expect(engine.pickPartitions("p1", "build", "plot", {}, STAMP.now)).toEqual([]);
      await expect(engine.resolvePick("p1", "build", "plot", {}, stamp)).resolves.toBeDefined();
    });

    it("#1345, #1355 — the offer stops at the first pick, optional or not: a later pick's round and candidates wait for the re-ask", async () => {
      const { engine, read } = sizing();
      await engine.hydrate([holdingPartition(1)]);
      expect(engine.offerPartitions("p1", STAMP.now)).toEqual([]);
      const offer = (await engine.offersFor("p1", OFFER)).find((o) => o.name === "build")!;
      expect(read).toEqual([]);
      expect(offer.selections.map((pick) => [pick.name, pick.choices?.length])).toEqual([
        ["note", 1],
        ["plot", undefined],
        ["size", undefined],
      ]);
    });
  });

  it("leaves a scheduled event's args to the bundle that scheduled them: the clock asks no picks", async () => {
    const { engine } = newEngine();
    const result = await fireThroughWalk(
      engine,
      { name: "settleBurn", args: { holding: holdingPartition(1), note: "the bundle's own" } },
      { due: STAMP.now, missedCount: 0 },
    );
    expect(result.dirty).toContain(COMMONS);
  });
});
