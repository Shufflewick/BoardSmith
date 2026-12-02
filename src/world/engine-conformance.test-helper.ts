import { expect, it } from "vitest";
import type { WorldCommandStamp, WorldEngine, WorldEventStamp } from "./contract.js";
import { seatView } from "../engine/element/seat-placeholders.js";
import { viewOne } from "./view-one.test-helper.js";

const arrival = (now: number) => ({ kind: "arrival", now }) as const;


type WorldEngineFactory = () => Promise<WorldEngine> | WorldEngine;

const STAMP: WorldCommandStamp = {
  now: 1_700_000_000_000,
  allowance: { unkeyed: 0, keys: [], worldPending: 0 },
  presence: [],
  activity: { seat: 1, at: null, since: 1_700_000_000_000 },
  declaredActivity: [],
  declaredNotices: [],
};

const CONFORMANCE_PLAYERS = ["player-a", "player-b"] as const;

const residencyOf = (engine: WorldEngine): string[] =>
  engine.residency().map(({ name }) => name).sort();

function askedWithoutLoading(engine: WorldEngine, ask: () => readonly string[]): readonly string[] {
  const resident = residencyOf(engine);
  const named = ask();

  expect(Array.isArray(named)).toBe(true);
  expect(residencyOf(engine)).toEqual(resident);
  return named;
}

export function assertWorldEngineConformance(makeEngine: WorldEngineFactory): void {
  const [alice, bob] = CONFORMANCE_PLAYERS;

  it("applyCommand reports what changed, not a snapshot", async () => {
    const engine = await makeEngine();
    const result = await engine.applyCommand(alice, { name: "touch", args: {} }, STAMP);

    expect(Array.isArray(result.events)).toBe(true);
    expect(Array.isArray(result.dirty)).toBe(true);
    for (const id of result.dirty) expect(typeof id).toBe("string");
  });

  it("a command that touches ONE thing does not dirty everything", async () => {
    const engine = await makeEngine();
    const all = await engine.serializePartitions(
      (await engine.applyCommand(alice, { name: "touchAll", args: {} }, STAMP)).dirty,
    );
    const one = await engine.applyCommand(alice, { name: "touch", args: {} }, STAMP);

    expect(one.dirty.length).toBeLessThan(Math.max(Object.keys(all).length, 2));
  });

  it("serializePartitions returns ONLY what was asked for", async () => {
    const engine = await makeEngine();
    const { dirty } = await engine.applyCommand(alice, { name: "touch", args: {} }, STAMP);
    const written = await engine.serializePartitions(dirty);

    expect(Object.keys(written).sort()).toEqual([...dirty].sort());
  });

  it("serializing NOTHING writes nothing", async () => {
    const engine = await makeEngine();
    expect(await engine.serializePartitions([])).toEqual({});
  });

  it("SAYS WHAT A VIEW IS ABOUT, WITHOUT LOADING ANYTHING (#95)", async () => {
    const engine = await makeEngine();
    const named = askedWithoutLoading(engine, () => engine.viewPartitions(alice));

    expect([...engine.viewPartitions(alice)]).toEqual([...named]);
  });

  it("SAYS WHAT A COMMAND IS ABOUT, ONE ROUND AT A TIME, FOR A PLAYER AND FOR THE CLOCK (#121, #169)", async () => {
    const engine = await makeEngine();
    const command = { name: "touch", args: {} };

    const named = askedWithoutLoading(
      engine,
      () => engine.commandNeeds(alice, command, arrival(STAMP.now), { declaredActivity: [], declaredNotices: [] }).partitions,
    );

    const walked = new Set<string>(named);
    for (let round = 0; ; round++) {
      const needs = engine.commandNeeds(alice, command, arrival(STAMP.now), { declaredActivity: [], declaredNotices: [] }).partitions;
      if (needs.length === 0) break;
      expect(round, "a command's declaration walk did not end").toBeLessThan(16);
      for (const name of needs) walked.add(name);
      await engine.hydrate(needs);
    }

    const applied = await engine.applyCommand(alice, command, STAMP);
    for (const name of walked) expect(applied.dirty).toContain(name);

    expect(() => engine.commandNeeds(null, command, arrival(STAMP.now), { declaredActivity: [], declaredNotices: [] }).partitions).toThrow(/no player/);
  });

  it("viewsFor answers a whole audience what it answers each of them asked alone (ShufflewickPub #408)", async () => {
    const apart = await makeEngine();
    const one = JSON.stringify(await viewOne(apart, alice));
    const two = JSON.stringify(await viewOne(apart, bob));

    const together = await makeEngine();
    const audience = await together.viewsFor([alice, bob]);

    expect(audience.seats.map((seat) => seat.player)).toEqual([alice, bob]);
    expect(audience.seats.map((seat) => seat.refused)).toEqual([false, false]);
    expect(
      audience.seats.map((seat) =>
        JSON.stringify(seat.refused ? null : seatView(audience.bodies[seat.at], seat.placeholders)),
      ),
    ).toEqual([one, two]);
  });

  it("says which seats may be told in the same bytes, and says it honestly", async () => {
    const engine = await makeEngine();
    const audience = await engine.viewsFor([alice, bob]);

    const encoded = audience.bodies.map((body) => JSON.stringify(body));
    expect(new Set(encoded).size, "no body is repeated in the table").toBe(encoded.length);
    for (const seat of audience.seats) {
      if (seat.refused) continue;
      expect(
        JSON.stringify(await viewOne(engine, seat.player)),
        `${seat.player} was pointed at the body they actually hold`,
      ).toEqual(JSON.stringify(seatView(audience.bodies[seat.at], seat.placeholders)));
    }
  });


  it("viewsFor refuses the seat that cannot be described and answers the rest", async () => {
    const engine = await makeEngine();

    const audience = await engine.viewsFor([alice, "nobody-at-all"]);

    expect(audience.seats.map((seat) => seat.player)).toEqual([alice, "nobody-at-all"]);
    expect(audience.seats.map((seat) => seat.refused)).toEqual([false, true]);
  });

  it("OFFERS THIS SEAT'S ACTIONS, candidates and all, without applying anything (#85, #91, #169)", async () => {
    const engine = await makeEngine();
    const before = JSON.stringify(await viewOne(engine, alice));

    for (let round = 0; ; round++) {
      const needs = engine.offerPartitions(alice, STAMP.now);
      if (needs.length === 0) break;
      expect(round, "an offer's declaration walk did not end").toBeLessThan(16);
      await engine.hydrate(needs);
    }

    const offers = await engine.offersFor(alice, {
      now: STAMP.now,
      presence: [],
      activity: STAMP.activity,
    });
    expect(offers.length).toBeGreaterThan(0);
    const names = offers.map((offer) => offer.name);
    expect([...names]).toEqual([...names].sort());

    let questionsAsked = 0;
    for (const offer of offers) {
      expect(offer.name).not.toBe("");
      expect(Array.isArray(offer.selections)).toBe(true);
      if (offer.disabled !== undefined) expect(offer.disabled.length).toBeGreaterThan(0);

      for (const pick of offer.selections) {
        questionsAsked += 1;
        expect(pick.name).not.toBe("");
        expect(["choice", "element", "elements", "number", "text"]).toContain(pick.type);
        if (pick.type === "choice") {
          expect(Array.isArray(pick.choices)).toBe(true);
          expect(pick.choices!.length).toBeGreaterThan(0);
        }
        if (pick.type === "element" || pick.type === "elements") {
          expect(Array.isArray(pick.validElements)).toBe(true);
          expect(pick.validElements!.length).toBeGreaterThan(0);
        }
      }
    }
    expect(questionsAsked).toBeGreaterThan(0);

    expect(JSON.stringify(await viewOne(engine, alice))).toEqual(before);
  });

  it("onEvent runs at its SCHEDULED due, not the wall clock", async () => {
    const engine = await makeEngine();
    const early = await engine.onEvent(
      { name: "tick", args: {} },
      { due: 1_000, missedCount: 0 },
      { allowance: { unkeyed: 0, keys: [], worldPending: 0 }, presence: [], activity: null, declaredActivity: [], declaredNotices: [] },
    );
    const late = await engine.onEvent(
      { name: "tick", args: {} },
      { due: 1_000, missedCount: 0 },
      { allowance: { unkeyed: 0, keys: [], worldPending: 0 }, presence: [], activity: null, declaredActivity: [], declaredNotices: [] },
    );

    expect(late.events).toEqual(early.events);
  });

  it("onEvent accepts a COALESCED catch-up rather than demanding a replay", async () => {
    const eventStamp: WorldEventStamp = {
      allowance: { unkeyed: 0, keys: [], worldPending: 0 },
      presence: [],
      activity: STAMP.activity,
      declaredActivity: [],
      declaredNotices: [],
    };
    const single = await (await makeEngine()).onEvent(
      { name: "tick", args: {} },
      { due: 5_000, missedCount: 0 },
      eventStamp,
    );
    const coalesced = await (await makeEngine()).onEvent(
      { name: "tick", args: {} },
      { due: 5_000, missedCount: 68 },
      eventStamp,
    );

    expect(JSON.stringify(coalesced.events)).not.toEqual(
      JSON.stringify(single.events),
    );

    expect(coalesced.events.length).toBe(single.events.length);
  });

  it("SEATS A PLAYER WHO ARRIVES AFTER THE WORLD IS RUNNING", async () => {
    const engine = await makeEngine();
    const latecomer = "player-c";

    await expect(
      engine.applyCommand(latecomer, { name: "touch", args: {} }, STAMP),
    ).rejects.toThrow();

    engine.seat(latecomer, 3);
    const result = await engine.applyCommand(latecomer, { name: "touch", args: {} }, STAMP);
    expect(Array.isArray(result.dirty)).toBe(true);
  });

  it("re-seating a player in the seat they already hold is free; moving them is refused", async () => {
    const engine = await makeEngine();
    engine.seat("player-d", 4);
    expect(() => engine.seat("player-d", 4)).not.toThrow();
    expect(() => engine.seat("player-d", 5)).toThrow();
  });

  it("refuses a seat another player holds until they depart (#796, ShufflewickPub #813)", async () => {
    const engine = await makeEngine();
    engine.seat("player-d", 4);
    expect(() => engine.seat("player-e", 4)).toThrow();
    const departed = await engine.applyCommand("player-d", { name: "leave", args: {} }, STAMP);
    expect(departed.vacated).toEqual({ seat: 4, player: "player-d" });
    expect(() => engine.seat("player-e", 4)).not.toThrow();
  });

  it("reports NO ending for a command that did not declare one", async () => {
    const engine = await makeEngine();
    const result = await engine.applyCommand(alice, { name: "touch", args: {} }, STAMP);
    expect(result.ending).toBeUndefined();
  });

  it("reports residency in a form eviction can order", async () => {
    const engine = await makeEngine();
    await engine.applyCommand(alice, { name: "touch", args: {} }, STAMP);

    const residency = engine.residency();
    expect(residency.length).toBeGreaterThan(0);
    for (const partition of residency) {
      expect(typeof partition.name).toBe("string");
      expect(typeof partition.lastUsed).toBe("number");
    }
  });

  it("evicts what it is asked to, and ignores what it does not hold", async () => {
    const engine = await makeEngine();
    await engine.applyCommand(alice, { name: "touch", args: {} }, STAMP);

    const held = engine.residency().map((p) => p.name);
    engine.evict(held);
    expect(engine.residency().map((p) => p.name)).toEqual([]);

    expect(() => engine.evict(["nothing:here"])).not.toThrow();
  });

  it("holds state ACROSS commands -- it is a resident instance, not a function", async () => {
    const engine = await makeEngine();
    const before = JSON.stringify(await viewOne(engine, alice));
    await engine.applyCommand(alice, { name: "touch", args: {} }, STAMP);
    const after = JSON.stringify(await viewOne(engine, alice));

    expect(after).not.toEqual(before);
  });
}
