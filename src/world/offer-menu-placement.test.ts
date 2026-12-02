import { describe, it, expect } from "vitest";
import { worldAction } from "./index.js";
import { offersFor, PARTITION } from "./offer-fixture.test-helper.js";

const construct = worldAction("construct")
  .prompt("Construct building")
  .order(10)
  .needs(() => [PARTITION])
  .execute(() => {});

const dumpOre = worldAction("dumpOre")
  .prompt("Dump ore")
  .group("Dump")
  .order(20)
  .needs(() => [PARTITION])
  .execute(() => {});

const renamePlanet = worldAction("renamePlanet")
  .prompt("Rename planet")
  .group("More", "Empire settings")
  .needs(() => [PARTITION])
  .execute(() => {});

const skipMission = worldAction("skipMission")
  .prompt("Skip mission")
  .needs(() => [PARTITION])
  .execute(() => {});

const offers = () =>
  offersFor([construct, dumpOre, renamePlanet, skipMission], "placement");

describe("a world offer's Action Panel menu placement", () => {
  it("carries the group path and the order a world action declared", async () => {
    const byName = new Map((await offers()).map((offer) => [offer.name, offer]));
    expect(byName.get("dumpOre")?.group).toEqual(["Dump"]);
    expect(byName.get("dumpOre")?.order).toBe(20);
    expect(byName.get("renamePlanet")?.group).toEqual(["More", "Empire settings"]);
    expect(byName.get("construct")?.order).toBe(10);
  });

  it("omits both keys for an unplaced action rather than sending an absent one", async () => {
    // Absent, not undefined: an undefined-valued key vanishes in JSON, so only absence is honest.
    const byName = new Map((await offers()).map((offer) => [offer.name, offer]));
    const plain = byName.get("skipMission")!;
    expect("group" in plain).toBe(false);
    expect("order" in plain).toBe(false);
  });

  it("survives the serialization the host relays the offer through", async () => {
    const relayed = JSON.parse(JSON.stringify(await offers())) as Array<{
      name: string;
      group?: string[];
      order?: number;
    }>;
    const byName = new Map(relayed.map((offer) => [offer.name, offer]));
    expect(byName.get("renamePlanet")?.group).toEqual(["More", "Empire settings"]);
    expect(byName.get("dumpOre")?.group).toEqual(["Dump"]);
    expect(byName.get("dumpOre")?.order).toBe(20);
    expect("group" in byName.get("skipMission")!).toBe(false);
  });
});
