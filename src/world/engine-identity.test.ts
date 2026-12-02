import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { build } from "esbuild";
import { describe, expect, it } from "vitest";

import { tempTree } from "../testing/temp-tree.test-helper.js";
import { createWorld } from "./index.js";
import { WorldRefusal } from "./refusals.js";
import { TEST_WORLD_ELEMENT_ID_KEY } from "../engine/element/world-element-id-key.test-helper.js";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..");

async function rulesOnTheirOwnEngine(): Promise<{ gameClass: unknown; world: unknown }> {
  const dir = tempTree("bs-engine-identity-");
  const entry = join(dir, "rules.ts");
  writeFileSync(
    entry,
    [
      `import { Game, Space } from ${JSON.stringify(join(SRC, "engine", "index.ts"))};`,
      `import { worldAction } from ${JSON.stringify(join(SRC, "world", "index.ts"))};`,
      "class Yard extends Space {}",
      "class YardGame extends Game {",
      "  constructor(options: ConstructorParameters<typeof Game>[0]) {",
      "    super(options);",
      "    this.registerElements([Yard]);",
      "  }",
      "}",
      "export const gameDefinition = {",
      "  gameClass: YardGame,",
      "  gameType: 'engine-identity',",
      "  world: {",
      "    maxPlayers: 1,",
      "    actions: [worldAction('look').needs(() => ['yard']).execute(() => {}), worldAction('leave').needs(() => []).execute(() => {})],",
      "    vacate: 'leave',",
      "    view: () => ['yard'],",
      "    genesis: (game: YardGame) => ({ yard: game.create(Yard, 'yard') }),",
      "  },",
      "};",
    ].join("\n"),
  );
  const outfile = join(dir, "rules.mjs");
  await build({
    entryPoints: [entry],
    bundle: true,
    format: "esm",
    platform: "node",
    outfile,
    logLevel: "silent",
  });
  // Dynamic import: the bundle is built above, at run time.
  const module = (await import(pathToFileURL(outfile).href)) as {
    gameDefinition: { gameClass: unknown; world: unknown };
  };
  return module.gameDefinition;
}

// Built at collection time: the esbuild bundle and its import are slow setup with no test timeout (#354, #365).
const definition = await rulesOnTheirOwnEngine();

describe("a world and its rules share one engine (#283)", () => {
  it("refuses rules built on a different copy of the engine, and says why", () => {
    let refusal: unknown;
    try {
      createWorld({
        elementIdKey: TEST_WORLD_ELEMENT_ID_KEY,
        definition: definition as Parameters<typeof createWorld>[0]["definition"],
        seed: "engine-identity",
        seats: new Map([["p1", 1]]),
      });
    } catch (error) {
      refusal = error;
    }

    expect(refusal).toBeInstanceOf(WorldRefusal);
    expect((refusal as WorldRefusal).code).toBe("engine-mismatch");
    expect((refusal as WorldRefusal).message).toMatch(/different copy of the BoardSmith engine/);
    expect((refusal as WorldRefusal).message).toMatch(/one bundle/);
  });
});
