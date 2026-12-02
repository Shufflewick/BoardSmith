import { describe, it, expect } from 'vitest';
import { Game, Player, Space } from '../index.js';
import { createPlayerView, createSnapshot, createSeatSnapshot } from '../utils/snapshot.js';
import { snapshotTree } from '../utils/index.js';

class LogGame extends Game<LogGame, Player> {
  board!: Space<LogGame>;
  setupBoard(): void {
    this.board = this.create(Space<LogGame>, 'board');
  }
}

function newGame(playerCount = 3): LogGame {
  const game = new LogGame({ playerCount, seed: 'message-audience', elementIdKey: '00000000000000a1' });
  game.setupBoard();
  return game;
}

const payloadMessages = (game: LogGame, seat: number | null): string[] => {
  const snapshot = createSeatSnapshot(game, 'LogGame', undefined, { forSeat: seat, reseed: 'sandbox' });
  if (snapshot.messageLog === undefined) {
    throw new Error(
      'createSnapshot produced no messageLog. The audience gate has moved off this ' +
        'payload — repoint these assertions at wherever the log now ships, do not ' +
        'let them read an absent field as an empty one.',
    );
  }
  return snapshot.messageLog.map((m) => m.text);
};

describe('messageTo: what each seat receives', () => {
  it('gives a public message() to every seat and to the spectator', () => {
    const game = newGame();
    game.message('The round begins');

    expect(payloadMessages(game, 0)).toEqual(['The round begins']);
    expect(payloadMessages(game, 1)).toEqual(['The round begins']);
    expect(payloadMessages(game, null)).toEqual(['The round begins']);
  });

  it('withholds a private message from every seat but the addressed one', () => {
    const game = newGame();
    game.message('The round begins');
    game.messageTo(1, 'You hear footsteps to the north.');

    expect(payloadMessages(game, 1)).toEqual([
      'The round begins',
      'You hear footsteps to the north.',
    ]);
    expect(payloadMessages(game, 0)).toEqual(['The round begins']);
    expect(payloadMessages(game, 2)).toEqual(['The round begins']);
  });

  it('withholds private messages from a spectator, who has no seat', () => {
    const game = newGame();
    game.messageTo(0, 'Only seat 0 knows this');
    expect(payloadMessages(game, null)).toEqual([]);
  });

  it('addresses several seats at once, and only those', () => {
    const game = newGame();
    game.messageTo([0, 2], 'A private exchange');

    expect(payloadMessages(game, 0)).toEqual(['A private exchange']);
    expect(payloadMessages(game, 2)).toEqual(['A private exchange']);
    expect(payloadMessages(game, 1)).toEqual([]);
  });

  it('accepts Player objects as the audience, not just seat numbers', () => {
    const game = newGame();
    const players = game.all(Player as never) as Player[];
    game.messageTo(players[1], 'To the second seat');

    expect(payloadMessages(game, players[1].seat)).toEqual(['To the second seat']);
    expect(payloadMessages(game, players[0].seat)).toEqual([]);
  });

  it('substitutes {{placeholders}} in a private message like a public one', () => {
    const game = newGame();
    const players = game.all(Player as never) as Player[];
    game.messageTo(players[0], '{{thief}} lifts your purse', { thief: players[1] });

    expect(game.getFormattedMessages(players[0].seat)).toEqual([
      `${players[1].name ?? `Player ${players[1].seat}`} lifts your purse`,
    ]);
  });
});

describe('messageTo: the second payload path (createPlayerView)', () => {
  it('scopes createPlayerView messages to the receiving seat', () => {
    const game = newGame();
    game.message('Public line');
    game.messageTo(2, 'Private line');

    const texts = (seat: number) => createPlayerView(game, seat).messages.map((m) => m.text);
    expect(texts(2)).toEqual(['Public line', 'Private line']);
    expect(texts(0)).toEqual(['Public line']);
  });
});

describe('messageTo: the log itself stays whole', () => {
  it('keeps every message in game.messages, unfiltered', () => {
    // Checkpoints and undo restore from this array; filtering it would destroy other seats' history.
    const game = newGame();
    game.message('Public');
    game.messageTo(1, 'Private');

    expect(game.messages.map((m) => m.text)).toEqual(['Public', 'Private']);
    expect(game.messages[1].to).toEqual([1]);
    expect(game.messages[0].to).toBeUndefined();
  });

  it('survives a snapshot round-trip with its audience intact', () => {
    const game = newGame();
    game.messageTo(1, 'Private');

    const snapshot = JSON.parse(JSON.stringify(createSnapshot(game, 'LogGame'))) as ReturnType<
      typeof createSnapshot
    >;
    const restored = newGame();
    restored.loadSerializedState(snapshotTree(snapshot), { messageLog: snapshot.messageLog });

    expect(restored.messages[0].to).toEqual([1]);
    expect(payloadMessages(restored as LogGame, 0)).toEqual([]);
    expect(payloadMessages(restored as LogGame, 1)).toEqual(['Private']);
  });

  it('restores an EMPTY log, never a stale one, when a tree arrives without it', () => {
    const game = newGame();
    game.message('From the first game');

    const other = newGame();
    other.message('Left over from before');
    other.loadSerializedState(JSON.parse(JSON.stringify(game.toJSON())));

    expect(other.messages).toEqual([]);
  });
});

describe('messageTo: refuses an audience nobody is in', () => {
  it('throws on an empty audience rather than writing an unreadable message', () => {
    const game = newGame();
    expect(() => game.messageTo([], 'Nobody sees this')).toThrow(/empty audience/i);
    expect(game.messages).toHaveLength(0);
  });

  it('throws on a non-seat value, naming the offending input', () => {
    const game = newGame();
    expect(() => game.messageTo(-1, 'Bad seat')).toThrow(/invalid seat/i);
    expect(() => game.messageTo(1.5, 'Bad seat')).toThrow(/invalid seat/i);
    expect(game.messages).toHaveLength(0);
  });
});
