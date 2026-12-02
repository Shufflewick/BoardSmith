import { Game, Space } from "../engine/index.js";
import { createWorld } from "./index.js";
import type { ActionDefinition } from "../engine/action/types.js";
import type { WorldActionOffer } from "./contract.js";
import { TEST_WORLD_ELEMENT_ID_KEY } from "../engine/element/world-element-id-key.test-helper.js";
import { leaveNothing } from "./departure.test-helper.js";

class FixtureSpace extends Space {}

class FixtureWorld extends Game {
  constructor(options: ConstructorParameters<typeof Game>[0]) {
    super(options);
    this.registerElements([FixtureSpace]);
  }
}

export async function offersFor(
  actions: readonly ActionDefinition[],
  seed: string,
): Promise<readonly WorldActionOffer[]> {
  const { runner } = createWorld({
    elementIdKey: TEST_WORLD_ELEMENT_ID_KEY,
    definition: {
      gameClass: FixtureWorld,
      world: {
        maxPlayers: 1,
        actions: [...actions, leaveNothing],
        vacate: "leave",
        view: () => [PARTITION],
        genesis: (game) => ({ [PARTITION]: game.create(FixtureSpace, PARTITION) }),
      },
    },
    seed,
    seats: new Map([["p1", 1]]),
  });
  await runner.genesis();
  await runner.declareOffers("p1", {}, 1);
  return runner.offersFor("p1", { now: 1, presence: [], activity: null });
}

export const PARTITION = "yard";
