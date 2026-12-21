// These tools run in the author's Node, so engines.node must admit only Nodes each one supports (#612, #2124).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const root = new URL('../', import.meta.url);
const readJson = (path) => JSON.parse(readFileSync(new URL(path, root), 'utf8'));

const TOOLS = ['eslint', 'fallow', 'jscpd', 'jsdom', 'stylelint', 'vite', 'vitest', 'commander', 'ora'];

function satisfies([major, minor], range) {
  return range.split('||').some((raw) => {
    const term = raw.trim();
    const match = /^(\^|>=)(\d+)(?:\.(\d+))?(?:\.\d+)?$/.exec(term);
    if (!match) throw new Error(`node-floor.test.mjs cannot read the engines term "${term}"; teach satisfies() its form.`);
    const [, op, maj, min = '0'] = match;
    const floorMajor = Number(maj);
    const floorMinor = Number(min);
    if (op === '^') return major === floorMajor && minor >= floorMinor;
    return major > floorMajor || (major === floorMajor && minor >= floorMinor);
  });
}

const candidates = [];
for (let major = 16; major <= 30; major++) {
  for (let minor = 0; minor <= 40; minor++) candidates.push([major, minor]);
}

describe("boardsmith's engines.node", () => {
  const ours = readJson('package.json').engines.node;

  for (const tool of TOOLS) {
    it(`admits only Node versions the installed ${tool} supports`, () => {
      const theirs = readJson(`node_modules/${tool}/package.json`).engines.node;
      const unsupported = candidates
        .filter((v) => satisfies(v, ours) && !satisfies(v, theirs))
        .map(([major, minor]) => `${major}.${minor}`);
      expect(unsupported, `engines.node "${ours}" admits Node versions ${tool} (engines "${theirs}") does not support`).toEqual([]);
    });
  }
});
