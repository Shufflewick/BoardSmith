import { describe, expect, it } from 'vitest';
import { offers, view } from '../index.js';
import { checkers } from '../examples/checkers.js';
import { jumpPosition, opening, pieceOn, sent, table } from './checkers-table.test-helper.js';

describe('a seat shared by a board and an action panel', () => {
  it('starts a move from the panel and highlights what it may pick first', async () => {
    const game = table(opening());
    await game.open();
    const seat = game.seat(1);
    expect(seat.isTarget(pieceOn(game.state, 'b6'))).toBe(true);
    await seat.start('move');
    expect(seat.making).toMatchObject({ move: 'move', label: 'Move', next: { name: 'piece' } });
    expect(seat.isTarget(pieceOn(game.state, 'b6'))).toBe(true);
    expect(seat.isTarget(pieceOn(game.state, 'a7'))).toBe(false);
  });

  it('starts the move a board pick begins, and shows where it may go next', async () => {
    const game = table(opening());
    await game.open();
    const seat = game.seat(1);
    const piece = pieceOn(game.state, 'b6');
    await seat.pick(piece);
    expect(seat.making).toMatchObject({ move: 'move', picks: { piece }, next: { name: 'path' } });
    expect(seat.isPicked(piece)).toBe(true);
    expect(['a5', 'c5', 'd4'].map((square) => seat.isTarget(square))).toEqual([true, true, false]);
    await seat.pick('a5');
    await game.settled();
    expect(game.state.data.pieces[piece]!.square).toBe('a5');
    expect(seat.making).toBeNull();
    expect(seat.moves.find((offer) => offer.move === 'endTurn')).toMatchObject({ available: true });
  });

  it('shows a multi-jump square by square before it is played, and plays it whole', async () => {
    const game = table(jumpPosition());
    await game.open();
    const seat = game.seat(1);
    await seat.pick('a');
    expect(['e5', 'c3', 'g3'].map((square) => seat.isTarget(square))).toEqual([true, false, false]);
    await seat.pick('e5');
    expect(seat.making).toMatchObject({ path: ['e5'] });
    expect(seat.isPicked('e5')).toBe(true);
    expect(['c3', 'g3'].map((square) => seat.isTarget(square))).toEqual([true, true]);
    expect(game.state.data.pieces['a']!.square).toBe('c7');
    await seat.back();
    expect(seat.making).toMatchObject({ path: [] });
    await seat.pick('e5');
    await seat.pick('g3');
    await game.settled();
    expect(game.state.data.pieces).toEqual({ a: { seat: 1, king: false, square: 'g3' }, c: { seat: 2, king: false, square: 'd4' } });
  });

  it('says why a move cannot be made, and offers nothing to a seat whose turn it is not', async () => {
    const game = table(opening());
    await game.open();
    await game.seat(1).start('endTurn');
    expect(game.seat(1).error).toBe('Move a piece first');
    expect(game.seat(2).isTarget(pieceOn(game.state, 'a3'))).toBe(false);
    await game.seat(2).pick(pieceOn(game.state, 'a3'));
    expect(game.seat(2).making).toBeNull();
  });

  it('drops a half-made move when the table moves on', async () => {
    const game = table(opening());
    await game.open();
    const seat = game.seat(1);
    await seat.pick(pieceOn(game.state, 'b6'));
    expect(seat.making).not.toBeNull();
    await seat.show(sent({ ...view(checkers, game.state, 1), offers: { ...offers(checkers, game.state)[1]!, step: 5 } }));
    expect(seat.making).toBeNull();
  });
});
