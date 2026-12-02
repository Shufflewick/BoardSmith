import { describe, expect, it } from "vitest";
import { Game, Player, Space } from "../engine/index.js";
import type { ElementJSON, GameOptions } from "../engine/index.js";
import { BoardSmithWorldEngine } from "./engine.js";
import { assertWorldAction, worldAction, worldClockAction } from "./action.js";
import type { StoredPartition } from "./contract.js";
import { MapStore, offerStamp } from "./stored-world.test-helper.js";
import { TEST_WORLD_ELEMENT_ID_KEY } from "../engine/element/world-element-id-key.test-helper.js";

class Empire extends Space<BoostGame> {
  essentia = 16;
  boostUntil = 0;
}

class BoostGame extends Game<BoostGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerElements([Empire]);
  }

  empire(): Empire {
    const found = this.first(Empire, "empire");
    if (!found) throw new Error("the fixture needs the empire resident");
    return found;
  }
}

const EMPIRE = "empire:1";
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const PER_WEEK = 5;

const weeksOf = (weeks: number | undefined): number => (weeks === undefined ? 1 : weeks);

const expiryAfter = (from: number, saved: number, weeks: number): number =>
  Math.max(from, saved) + weeks * WEEK_MS;

const boost = worldAction<BoostGame>("boost")
  .prompt("Purchase boost")
  .needs(() => [EMPIRE])
  .enterNumber("weeks", {
    prompt: "Weeks",
    min: 0,
    integer: true,
    optional: "skip for one week",
  })
  .chooseFrom("resource", { prompt: "Resource", choices: ["food", "storage"] })
  .quote(({ weeks, resource }, { game, world }) => {
    if (resource === undefined) return null;
    const paid = weeksOf(weeks);
    const empire = game.empire();
    const ends = expiryAfter(world.now, empire.boostUntil, paid);
    return [
      `${paid * PER_WEEK} Essentia`,
      paid === 0
        ? "adds no time"
        : `${resource} boosted until ${new Date(ends).toISOString().slice(0, 10)}`,
    ];
  })
  .execute(({ weeks, resource }, { game, world }) => {
    const paid = weeksOf(weeks);
    const empire = game.empire();
    empire.essentia -= paid * PER_WEEK;
    empire.boostUntil = expiryAfter(world.now, empire.boostUntil, paid);
    world.emit(EMPIRE, { resource, weeks: paid }, `Boosted ${resource} for ${paid} week(s).`);
  });

const plainBoost = worldAction<BoostGame>("plain")
  .needs(() => [EMPIRE])
  .enterNumber("weeks", { min: 0, integer: true, optional: true })
  .execute(() => {});

function newGame(): BoostGame {
  return new BoostGame({ playerCount: 2, seed: "boost", worldMode: true, elementIdKey: TEST_WORLD_ELEMENT_ID_KEY });
}

function genesis(boostUntil = 0): Map<string, StoredPartition> {
  const game = newGame();
  const empire = game.create(Empire, "empire");
  empire.essentia = 16;
  empire.boostUntil = boostUntil;
  return new Map([
    [
      EMPIRE,
      { parentId: game.id, json: JSON.parse(JSON.stringify(empire.toJSON())) as ElementJSON },
    ],
  ]);
}

const NOW = Date.UTC(2026, 8, 14);

const STAMP = offerStamp(NOW, [1]);

function newEngine(actions = [boost, plainBoost]): BoardSmithWorldEngine {
  return new BoardSmithWorldEngine({
    game: newGame(),
    seats: new Map([["player-a", 1]]),
    store: new MapStore(genesis()),
    actions,
    view: () => [EMPIRE],
  });
}

async function warmEngine(): Promise<BoardSmithWorldEngine> {
  const engine = newEngine();
  await engine.hydrate([EMPIRE]);
  return engine;
}

describe("a draft is quoted by the game that will charge for it", () => {
  it("prices the number the player has typed but not yet submitted", async () => {
    const engine = await warmEngine();

    const quote = await engine.resolveQuote(
      "player-a",
      "boost",
      { resource: "storage", weeks: 2 },
      STAMP,
    );

    expect(quote).toEqual(["10 Essentia", "storage boosted until 2026-09-28"]);
  });

  it("re-prices when the draft moves, because it is a function of the draft", async () => {
    const engine = await warmEngine();

    const two = await engine.resolveQuote("player-a", "boost", { resource: "storage", weeks: 2 }, STAMP);
    const three = await engine.resolveQuote("player-a", "boost", { resource: "storage", weeks: 3 }, STAMP);

    expect(two![0]).toBe("10 Essentia");
    expect(three![0]).toBe("15 Essentia");
  });

  it("quotes an OMITTED quantity as the game's own default, not as zero", async () => {
    const engine = await warmEngine();

    const quote = await engine.resolveQuote("player-a", "boost", { resource: "storage" }, STAMP);

    expect(quote).toEqual(["5 Essentia", "storage boosted until 2026-09-21"]);
  });

  it("quotes ZERO as zero, which is a different answer from omitting it", async () => {
    const engine = await warmEngine();

    const quote = await engine.resolveQuote(
      "player-a",
      "boost",
      { resource: "storage", weeks: 0 },
      STAMP,
    );

    expect(quote).toEqual(["0 Essentia", "adds no time"]);
  });

  it("extends a saturated expiry from the saved one, so the preview is truthful", async () => {
    const warmed = new BoardSmithWorldEngine({
      game: newGame(),
      seats: new Map([["player-a", 1]]),
      store: new MapStore(genesis(NOW + 2 * WEEK_MS)),
      actions: [boost, plainBoost],
      view: () => [EMPIRE],
    });
    await warmed.hydrate([EMPIRE]);

    const quote = await warmed.resolveQuote(
      "player-a",
      "boost",
      { resource: "storage", weeks: 1 },
      STAMP,
    );

    expect(quote).toEqual(["5 Essentia", "storage boosted until 2026-10-05"]);
  });

  it("says nothing at all while the draft has nothing to price", async () => {
    const engine = await warmEngine();

    expect(await engine.resolveQuote("player-a", "boost", {}, STAMP)).toBeNull();
  });

  it("tells a seat's offer that this action quotes, so the panel knows to ask", async () => {
    const engine = await warmEngine();

    const offers = await engine.offersFor("player-a", STAMP);

    expect(offers.find((offer) => offer.name === "boost")!.quote).toBe(true);
    expect(offers.find((offer) => offer.name === "plain")!.quote).toBeUndefined();
  });

  it("says which partitions a quote needs resident before it can be answered", async () => {
    const engine = newEngine();

    expect(engine.quotePartitions("player-a", "boost", { resource: "storage" }, NOW)).toEqual([
      EMPIRE,
    ]);

    await engine.hydrate([EMPIRE]);
    expect(engine.quotePartitions("player-a", "boost", { resource: "storage" }, NOW)).toEqual([]);
  });

  it("REFUSES a draft carrying a key no pick declares, as the command itself would (#665)", async () => {
    const engine = await warmEngine();
    const refusal = {
      code: "undeclared-arg",
      message: "'boost' was sent 'bribe', which is not one of its picks. It takes: weeks, resource.",
    };

    expect(() =>
      engine.quotePartitions("player-a", "boost", { resource: "storage", bribe: 100 }, NOW),
    ).toThrow(expect.objectContaining(refusal));
    await expect(
      engine.resolveQuote("player-a", "boost", { resource: "storage", bribe: 100 }, STAMP),
    ).rejects.toMatchObject(refusal);
  });

  it("REFUSES to quote an action that declares no quote, rather than inventing one", async () => {
    const engine = await warmEngine();

    await expect(
      engine.resolveQuote("player-a", "plain", { weeks: 2 }, STAMP),
    ).rejects.toThrow(/"plain"/);
  });

  it("REFUSES an action this world does not offer at all", async () => {
    const engine = await warmEngine();

    await expect(engine.resolveQuote("player-a", "nosuchverb", {}, STAMP)).rejects.toThrow(
      /nosuchverb/,
    );
  });
});

describe("quoting a draft changes nothing about the world", () => {
  it("leaves the owner's bytes identical, so drafting is not a transaction", async () => {
    const engine = await warmEngine();
    const before = await engine.serializePartitions([EMPIRE]);

    await engine.resolveQuote("player-a", "boost", { resource: "storage", weeks: 2 }, STAMP);
    await engine.resolveQuote("player-a", "boost", { resource: "storage", weeks: 9 }, STAMP);

    const after = await engine.serializePartitions([EMPIRE]);
    expect(after).toEqual(before);
    expect(after[EMPIRE]).toContain('"essentia":16');
    expect(after[EMPIRE]).toContain('"boostUntil":0');
  });

  it("REFUSES a quote that writes, rather than reverting it at the next hibernation", async () => {
    const meddling = worldAction<BoostGame>("meddle")
      .needs(() => [EMPIRE])
      .chooseFrom("resource", { choices: ["food"] })
      .quote((_args, { world }) => {
        (world.partition(EMPIRE) as Empire).essentia = 9999;
        return ["free"];
      })
      .execute(() => {});
    const engine = newEngine([meddling]);
    await engine.hydrate([EMPIRE]);

    await expect(
      engine.resolveQuote("player-a", "meddle", { resource: "food" }, STAMP),
    ).rejects.toThrow(/read/i);
  });
});

describe("a quote belongs to a seat's own action", () => {
  it("REFUSES one declared on the world's own clock, which nobody is watching", () => {
    const tick = worldClockAction<BoostGame>("tick")
      .needs(() => [EMPIRE])
      .execute(() => {});
    // Hand-built, because the clock's builder offers no .quote() at all.
    (tick.world as { quote?: unknown }).quote = () => ["nobody sees this"];

    expect(() => assertWorldAction(tick)).toThrow(/clock/i);
  });
});
