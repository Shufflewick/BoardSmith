import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, relative as relativeTo, resolve } from "node:path";

// Links the files this check reads, so `vitest run --changed` runs it when only one changes; nothing loads (#1504).
import.meta.glob(['/src/world/**/*.ts', '!**/*.test.ts']);

const HERE = dirname(fileURLToPath(import.meta.url));

const SOURCES = readdirSync(HERE, { recursive: true, encoding: "utf-8" }).filter(
  (path) =>
    path.endsWith(".ts") && !path.endsWith(".test.ts") && !path.endsWith(".test-helper.ts"),
);

// Comments are stripped because this module's docs discuss Date.now() and must not trip the scan.
function code(relative: string): string {
  return readFileSync(join(HERE, relative), "utf-8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1");
}

const FORBIDDEN_IMPORTS: Array<{ pattern: RegExp; why: string }> = [
  {
    pattern: /from\s+["']node:/,
    why: "a Cloudflare Worker bundle has no Node built-ins, and the platform imports this module inside one",
  },
  {
    pattern: /from\s+["']cloudflare:/,
    why: "`boardsmith dev` imports this module inside a plain Node process, which has no Cloudflare bindings",
  },
  {
    pattern: /from\s+["']ws["']/,
    why: "transport is the host's. A world that opened its own socket could not be driven by a test, let alone by two different hosts",
  },
  {
    pattern: /from\s+["'](fs|path|crypto|http|https|net|worker_threads)["']/,
    why: "a bare Node built-in is the same hazard as a `node:`-prefixed one",
  },
];

const FORBIDDEN_CLOCKS: Array<{ pattern: RegExp; why: string }> = [
  {
    pattern: /\bDate\.now\(/,
    why: "an instant must arrive as an argument -- a command's stamped `arrivedAt` or a scheduled event's own `due` -- or a world drained late computes a different state from one drained on time",
  },
  {
    pattern: /\bnew Date\(\s*\)/,
    why: "same as Date.now(): the wall clock is the host's to read and the world's to be told",
  },
  {
    pattern: /\bperformance\.now\(/,
    why: "a world's decisions may not depend on how fast the machine was running",
  },
  {
    pattern: /\bsetTimeout\(|\bsetInterval\(/,
    why: "a world is woken by its host's alarm or timer, never by one it armed itself -- an isolate that could sleep would keep a world resident for the sake of a wait",
  },
  {
    pattern: /\bMath\.random\(/,
    why: "a world's randomness is the engine's seeded generator, so the same seed rebuilds the same world on every wake",
  },
];

describe("#165: boardsmith/world reaches no environment", () => {
  it("is reading the source tree it thinks it is reading", () => {
    expect(SOURCES.length).toBeGreaterThan(8);
    expect(SOURCES).toContain("index.ts");
  });

  it.each(SOURCES)("%s imports nothing environment-specific", (relative) => {
    const source = code(relative);
    for (const { pattern, why } of FORBIDDEN_IMPORTS) {
      expect(pattern.test(source), `${relative} imports something it may not: ${why}`).toBe(false);
    }
  });

  it.each(SOURCES)("%s reads no clock and rolls no dice of its own", (relative) => {
    const source = code(relative);
    for (const { pattern, why } of FORBIDDEN_CLOCKS) {
      expect(pattern.test(source), `${relative} reaches for a nondeterministic value: ${why}`).toBe(
        false,
      );
    }
  });

  it.each(SOURCES)("%s brings in nothing at runtime but this module and the engine", (relative) => {
    // A type-only import is erased at compile, so only value imports can break the Worker bundle.
    const source = code(relative);
    const imports = [...source.matchAll(/(^|\n)\s*import\s+(type\s+)?([\s\S]*?)from\s+["']([^"']+)["']/g)];
    for (const match of imports) {
      const specifier = match[4]!;
      // host/ is inside this module, so ../x.js from there is local, not foreign.
      const resolved = resolve(dirname(join(HERE, relative)), specifier);
      const fromHere = relativeTo(HERE, resolved);
      const local = fromHere !== "" && !fromHere.startsWith("..");
      const engine = !relativeTo(join(HERE, "..", "engine"), resolved).startsWith("..");
      const erased = match[2] !== undefined || everyBindingIsAType(match[3]!);
      expect(
        local || engine || erased,
        `${relative} imports "${specifier}" for a VALUE. This module may reach the engine and ` +
          "itself at runtime, and nothing else -- every other runtime dependency is a chance for " +
          "something environment-specific to arrive one import away from a file that looks " +
          "clean. A shape it only needs to NAME may come from anywhere, because `import type` " +
          "leaves nothing behind to resolve.",
      ).toBe(true);
    }
  });
});

function everyBindingIsAType(clause: string): boolean {
  const braced = clause.trim();
  if (!braced.startsWith("{") || !braced.endsWith("}")) return false;
  const bindings = braced.slice(1, -1).split(",").map((binding) => binding.trim()).filter(Boolean);
  return bindings.length > 0 && bindings.every((binding) => binding.startsWith("type "));
}
