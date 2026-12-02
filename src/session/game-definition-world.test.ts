import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { Game, Player, type GameElement } from '../engine/index.js';
import { worldAction } from '../world/index.js';
import type { GameDefinition } from './types.js';

// Links the files this test reads by path, so `--changed` runs it when one alone changes; nothing loads (#1418).
import.meta.glob('./types.ts');

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..');
const types = readFileSync(join(SRC, 'session', 'types.ts'), 'utf-8');

class WorldGame extends Game<WorldGame, Player> {}

const definition: GameDefinition = {
  gameClass: WorldGame,
  gameType: 'gloamhall',
  world: {
    maxPlayers: 40,
    actions: [
      worldAction<WorldGame>('walk')
        .prompt('Walk into another room')
        .needs(() => ['rooms:index'])
        .chooseFrom('to', {
          prompt: 'Where to?',
          needs: () => ['rooms:index'],
          choices: ['hall', 'cellar'],
        })
        .execute(() => {}),
      worldAction<WorldGame>('leave')
        .needs(() => [])
        .execute(() => {}),
    ],
    vacate: 'leave',
    genesis: () => ({}) as Record<string, GameElement>,
    view: () => [] as readonly string[],
  },
};

describe('#304: the round-world shape is gone from GameDefinition', () => {
  const GONE: Array<{ name: string; why: string }> = [
    {
      name: 'resolveAction',
      why: 'A resident world has no round to resolve. `boardsmith validate` already refuses this key in boardsmith.json.',
    },
    {
      name: 'enrolAction',
      why: 'A joiner is seated by the world itself; nothing submits an enrolment action.',
    },
    {
      name: '--kind resolution',
      why: 'The flag was removed (docs/api/engine-contract.json). A type comment is the last place a deleted flag should still be advertised.',
    },
  ];

  it.each(GONE)('src/session/types.ts says nothing about $name', ({ name, why }) => {
    expect(types.includes(name), why).toBe(false);
  });

  it('carries the block a world bundle really exports', () => {
    expect(definition.world).toHaveProperty('actions');
    expect(definition.world).toHaveProperty('genesis');
    expect(definition.world).toHaveProperty('view');
  });

  it('sends the reader to the document that owns the contract', () => {
    expect(
      types,
      'A world author needs to be told where the authoring guide is.',
    ).toContain('docs/persistent-worlds.md');
  });
});

describe('#165: the world block is typed by boardsmith/world', () => {
  it('imports the shape rather than restating it', () => {
    expect(
      /import type \{ WorldDefinition \} from '\.\.\/world\/definition\.js';/.test(types),
      'GameDefinition.world must be typed by the module that runs it. A local copy of the ' +
        'shape is a second authority, free to drift from the runtime that enforces it.',
    ).toBe(true);
    expect(types).toContain('world?: WorldDefinition;');
  });

  it('declares no world shape of its own', () => {
    expect(types).not.toContain('PlatformWorldBlock');
    expect(
      /world\?: Readonly<Record<string, unknown>>/.test(types),
      'An open record here would put the contract back where three games had to hand-copy it.',
    ).toBe(false);
  });
});
