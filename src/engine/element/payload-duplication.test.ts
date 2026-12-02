import { describe, it, expect } from 'vitest';
import { Game, Player, Space } from '../index.js';
import { GAME_ROOT_FIELD_AUDIENCE } from './game.js';
import { createPlayerView, createSnapshot, createSeatSnapshot } from '../utils/snapshot.js';

class LeakGame extends Game<LeakGame, Player> {
  board!: Space<LeakGame>;
  setupBoard(): void {
    this.board = this.create(Space<LeakGame>, 'board');
  }
}

function newGame(playerCount = 3): LeakGame {
  const game = new LeakGame({ playerCount, seed: 'payload-duplication', elementIdKey: '00000000000000a2' });
  game.setupBoard();
  return game;
}

describe('SEC-04: no top-level game field is duplicated into `attributes`', () => {
  it('holds for the game root — the structural invariant, not a field list', () => {
    const game = newGame();
    game.message('public line');
    game.messageTo(1, 'private line');
    game.settings.somethingAuthorish = { nested: true };

    const json = game.toJSON() as unknown as Record<string, unknown> & {
      attributes: Record<string, unknown>;
    };

    const duplicated = Object.keys(json).filter(
      (key) => key !== 'attributes' && key in json.attributes,
    );

    // If this fails, mark the new top-level field 'self-serialized' in GAME_ROOT_FIELD_AUDIENCE.
    expect(duplicated).toEqual([]);
  });

  it('keeps every self-serialized field out of the attribute bag', () => {
    const game = newGame();
    game.message('public line');

    const json = game.toJSON() as unknown as Record<string, unknown> & {
      attributes: Record<string, unknown>;
    };

    for (const [field, audience] of Object.entries(GAME_ROOT_FIELD_AUDIENCE)) {
      if (audience !== 'self-serialized') continue;
      expect(json.attributes[field], `${field} must not be in attributes`).toBeUndefined();
    }

    expect(json.phase).toBeDefined();
    expect(json.settings).toBeDefined();
    expect(json.messages).toBeUndefined();
  });
});

describe('SEC-04: whole-payload leak assertions for messageTo', () => {
  function narratedGame(): LeakGame {
    const game = newGame();
    game.messageTo(1, 'SECRET-FOR-SEAT-1');
    game.messageTo(2, 'SECRET-FOR-SEAT-2');
    game.message('PUBLIC-LINE');
    return game;
  }

  it('keeps the element tree free of the log entirely', () => {
    const tree = JSON.stringify(narratedGame().toJSON());

    expect(tree).not.toContain('SECRET-FOR-SEAT-1');
    expect(tree).not.toContain('SECRET-FOR-SEAT-2');
    expect(tree).not.toContain('PUBLIC-LINE');
  });

  it('withholds a private line from the WHOLE redacted snapshot of an unaddressed seat', () => {
    const seat2 = JSON.stringify(createSeatSnapshot(narratedGame(), 'LeakGame', undefined, {
      forSeat: 2, reseed: 'sandbox',
    }));

    expect(seat2).not.toContain('SECRET-FOR-SEAT-1');
    expect(seat2).toContain('SECRET-FOR-SEAT-2');
    expect(seat2).toContain('PUBLIC-LINE');
  });

  it('withholds every private line from the WHOLE spectator snapshot', () => {
    const spectator = JSON.stringify(createSeatSnapshot(narratedGame(), 'LeakGame', undefined, {
      forSeat: null, reseed: 'sandbox',
    }));

    expect(spectator).not.toContain('SECRET-FOR-SEAT-1');
    expect(spectator).not.toContain('SECRET-FOR-SEAT-2');
    expect(spectator).toContain('PUBLIC-LINE');
  });

  it('withholds a private line from the WHOLE broadcast player view', () => {
    const view = JSON.stringify(createPlayerView(narratedGame(), 2));

    expect(view).not.toContain('SECRET-FOR-SEAT-1');
    expect(view).toContain('SECRET-FOR-SEAT-2');
    expect(view).toContain('PUBLIC-LINE');
  });

  it('does not leak the AUDIENCE either — an unaddressed seat learns of no withheld line', () => {
    const game = newGame();
    game.messageTo(1, 'SECRET-FOR-SEAT-1');
    game.message('PUBLIC-LINE');

    const log = createSeatSnapshot(game, 'LeakGame', undefined, { forSeat: 2, reseed: 'sandbox' }).messageLog;

    expect(log?.map((m) => m.text)).toEqual(['PUBLIC-LINE']);
  });

  it('persists the UNFILTERED log — a saved snapshot must not lose other seats history', () => {
    const snapshot = createSnapshot(narratedGame(), 'LeakGame');

    expect(snapshot.messageLog?.map((m) => m.text)).toEqual([
      'SECRET-FOR-SEAT-1',
      'SECRET-FOR-SEAT-2',
      'PUBLIC-LINE',
    ]);
  });
});

describe('SEC-05: tutorialProgress is scoped to the receiving seat', () => {
  function taughtGame(): LeakGame {
    const game = newGame();
    game.tutorialProgress.set(1, { stepId: 'STEP-OF-SEAT-1', status: 'running' });
    game.tutorialProgress.set(2, { stepId: 'STEP-OF-SEAT-2', status: 'exited' });
    return game;
  }

  it('gives a seat its own entry and nobody else\'s', () => {
    const seat1 = JSON.stringify(taughtGame().toJSONForPlayer(1));

    expect(seat1).toContain('STEP-OF-SEAT-1');
    expect(seat1).not.toContain('STEP-OF-SEAT-2');
  });

  it('does not tell one seat that another QUIT the tutorial', () => {
    const seat1 = JSON.stringify(taughtGame().toJSONForPlayer(1));
    expect(seat1).not.toContain('exited');
  });

  it('gives the spectator nobody\'s progress at all', () => {
    const spectator = JSON.stringify(taughtGame().toJSONForPlayer(null));

    expect(spectator).not.toContain('STEP-OF-SEAT-1');
    expect(spectator).not.toContain('STEP-OF-SEAT-2');
  });

  it('keeps the AUTHORITATIVE tree complete — restore must not lose a seat\'s progress', () => {
    const full = JSON.stringify(taughtGame().toJSON());

    expect(full).toContain('STEP-OF-SEAT-1');
    expect(full).toContain('STEP-OF-SEAT-2');
  });

  it('leaves the per-seat view restorable and self-consistent', () => {
    const view = taughtGame().toJSONForPlayer(2);
    const restored = newGame();
    restored.loadSerializedState(JSON.parse(JSON.stringify(view)));

    expect(restored.tutorialProgress.get(2)).toEqual({
      stepId: 'STEP-OF-SEAT-2',
      status: 'exited',
    });
    expect(restored.tutorialProgress.has(1)).toBe(false);
  });
});

describe('SEC-06: the game root declares an audience for every engine field', () => {
  function engineRootFields(): string[] {
    const game = new Game({ playerCount: 3, seed: 'sec-06' });
    const unserializable = new Set(
      (game.constructor as unknown as { unserializableAttributes: string[] }).unserializableAttributes,
    );
    return Object.keys(game).filter((k) => !unserializable.has(k) && !k.startsWith('_'));
  }

  it('classifies every engine-owned root field', () => {
    const unclassified = engineRootFields().filter((f) => !(f in GAME_ROOT_FIELD_AUDIENCE));

    // Classify the new field in GAME_ROOT_FIELD_AUDIENCE; do not mark it 'public' without checking.
    expect(unclassified).toEqual([]);
  });

  it('does not classify fields that no longer exist', () => {
    const live = new Set(engineRootFields());
    const stale = Object.keys(GAME_ROOT_FIELD_AUDIENCE).filter((f) => !live.has(f));

    expect(stale).toEqual([]);
  });

  it('serves every `public` field identically to every seat', () => {
    const game = newGame();
    game.tutorialProgress.set(1, { stepId: 'a-step', status: 'running' });

    const attrsFor = (seat: number) =>
      (game.toJSONForPlayer(seat) as unknown as { attributes: Record<string, unknown> }).attributes;
    const [one, two] = [attrsFor(1), attrsFor(2)];

    for (const [field, audience] of Object.entries(GAME_ROOT_FIELD_AUDIENCE)) {
      if (audience !== 'public') continue;
      expect(one[field], `${field} is 'public' but differs between seats`).toEqual(two[field]);
    }
  });

  it('actually narrows every `seat-scoped` field', () => {
    const seeds: Record<string, (g: LeakGame) => void> = {
      tutorialProgress: (g) => {
        g.tutorialProgress.set(1, { stepId: 'seat-one-step', status: 'running' });
        g.tutorialProgress.set(2, { stepId: 'seat-two-step', status: 'completed' });
      },
    };

    for (const [field, audience] of Object.entries(GAME_ROOT_FIELD_AUDIENCE)) {
      if (audience !== 'seat-scoped') continue;

      const seed = seeds[field];
      expect(
        seed,
        `${field} is 'seat-scoped' but has no case here proving it narrows. ` +
          'Add one that seeds differing per-seat data — a scoping claim nothing ' +
          'checks is how SEC-04 and SEC-05 both shipped.',
      ).toBeDefined();

      const game = newGame();
      seed!(game);
      const valueFor = (seat: number | null) =>
        JSON.stringify(
          (game.toJSONForPlayer(seat) as unknown as { attributes: Record<string, unknown> })
            .attributes[field],
        );

      expect(valueFor(1), `${field} is identical for seats 1 and 2 — it is not narrowed`).not.toEqual(
        valueFor(2),
      );
      expect(valueFor(null)).not.toEqual(valueFor(1));
    }
  });
});
