import { describe, it, expect } from "vitest";
import { worldAction } from "./index.js";
import { offersFor, PARTITION } from "./offer-fixture.test-helper.js";

const endSurvivor = worldAction("endSurvivor")
  .prompt("Careful: end this survivor, scattering everything you carry across the map")
  .destructive()
  .needs(() => [PARTITION])
  .execute(() => {});

const lookAround = worldAction("lookAround")
  .prompt("Look around the sector you are standing in")
  .needs(() => [PARTITION])
  .execute(() => {});

const offers = () => offersFor([endSurvivor, lookAround], "destructive");

describe("a world offer's destructive emphasis (#268)", () => {
  it("carries destructive:true across the wire for the verb that declared it, and nothing for the one that did not", async () => {
    const wire = JSON.parse(JSON.stringify(await offers())) as Array<Record<string, unknown>>;
    const byName = new Map(wire.map((offer) => [offer.name as string, offer]));

    expect(byName.get("endSurvivor")?.destructive).toBe(true);
    expect("destructive" in byName.get("lookAround")!).toBe(false);
  });
});
