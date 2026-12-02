import { describe, it, expect } from 'vitest';
import {
  splitAnchoredChoices,
  shouldDeferElementPickToBoard,
  shouldDeferChoicePickToBoard,
  textLengthHint,
  numberRangeHint,
} from './action-panel-helpers.js';
import type { ChoiceWithRefs, EnrichedValidElement } from '../../composables/useActionControllerTypes.js';
import type { ElementRef } from '../../composables/useBoardInteraction.js';

describe('splitAnchoredChoices', () => {
  const notationChoice: ChoiceWithRefs = {
    value: 'a5',
    display: 'a5',
    refs: [{ ref: { notation: 'a5' }, role: 'target' }],
  };
  const anotherNotationChoice: ChoiceWithRefs = {
    value: 'b3',
    display: 'b3',
    refs: [{ ref: { notation: 'b3' }, role: 'target' }],
  };
  const idOnlyChoice: ChoiceWithRefs = {
    value: 'hearts',
    display: 'Hearts',
    refs: [{ ref: { id: 10 }, role: 'highlight' }],
  };
  const noRefChoice: ChoiceWithRefs = {
    value: 'skip',
    display: 'Skip',
  };

  it('returns all choices as primary for non-choice pickType', () => {
    const result = splitAnchoredChoices([notationChoice, idOnlyChoice], 'element');
    expect(result.primary).toHaveLength(2);
    expect(result.anchored).toHaveLength(0);
  });

  it('returns all choices as primary when pickType is undefined', () => {
    const result = splitAnchoredChoices([notationChoice, idOnlyChoice], undefined);
    expect(result.primary).toHaveLength(2);
    expect(result.anchored).toHaveLength(0);
  });

  it('partitions notation-anchored choices into anchored and rest into primary for choice pickType', () => {
    const result = splitAnchoredChoices([notationChoice, idOnlyChoice, noRefChoice], 'choice');
    expect(result.primary).toHaveLength(2);
    expect(result.primary).toContain(idOnlyChoice);
    expect(result.primary).toContain(noRefChoice);
    expect(result.anchored).toHaveLength(1);
    expect(result.anchored[0]).toBe(notationChoice);
  });

  it('anchored choices are never dropped — they appear in the anchored array', () => {
    const result = splitAnchoredChoices([notationChoice, anotherNotationChoice], 'choice');
    expect(result.primary).toHaveLength(0);
    expect(result.anchored).toHaveLength(2);
    expect(result.anchored).toContain(notationChoice);
    expect(result.anchored).toContain(anotherNotationChoice);
  });

  it('returns all choices as primary when no choices are notation-anchored', () => {
    const result = splitAnchoredChoices([idOnlyChoice, noRefChoice], 'choice');
    expect(result.primary).toHaveLength(2);
    expect(result.anchored).toHaveLength(0);
  });

  it('does not count id-only refs as anchored', () => {
    const result = splitAnchoredChoices([idOnlyChoice], 'choice');
    expect(result.anchored).toHaveLength(0);
    expect(result.primary).toHaveLength(1);
  });
});

describe('shouldDeferElementPickToBoard', () => {
  const anchored = (n: number): EnrichedValidElement[] =>
    Array.from({ length: n }, (_, i) => ({ id: i, display: `c${i}`, refs: [{ role: 'target' as const, ref: { id: i, notation: `n${i}` } }] }));
  const offersAll = () => true;

  it('defers an element pick larger than the threshold when every candidate is on the board', () => {
    expect(shouldDeferElementPickToBoard('element', anchored(25), offersAll, 24)).toBe(true);
  });

  it('keeps a pick at the threshold in the panel', () => {
    expect(shouldDeferElementPickToBoard('element', anchored(24), offersAll, 24)).toBe(false);
  });

  it('applies to multi-element picks too', () => {
    expect(shouldDeferElementPickToBoard('elements', anchored(40), offersAll, 24)).toBe(true);
  });

  it('leaves a choice pick to its own rule — its candidates are values, not elements', () => {
    expect(shouldDeferElementPickToBoard('choice', anchored(40), offersAll, 24)).toBe(false);
  });

  it('never defers when a candidate carries no board ref — that one would vanish', () => {
    const mixed = [...anchored(40), { id: 999, display: 'off-board' }];
    expect(shouldDeferElementPickToBoard('element', mixed, offersAll, 24)).toBe(false);
  });

  it('never defers an empty candidate list', () => {
    expect(shouldDeferElementPickToBoard('element', [], offersAll, 0)).toBe(false);
  });

  it('never defers when the board does not offer every candidate', () => {
    const offersAllButOne = (ref: ElementRef) => ref.id !== 7;
    expect(shouldDeferElementPickToBoard('element', anchored(30), offersAllButOne, 24)).toBe(false);
    expect(shouldDeferElementPickToBoard('element', anchored(30), () => false, 24)).toBe(false);
  });
});

describe('shouldDeferChoicePickToBoard', () => {
  const onTheBoard = (n: number): ChoiceWithRefs[] =>
    Array.from({ length: n }, (_, i) => ({
      value: `s${i}`,
      display: `Space ${i}`,
      refs: [{ ref: { notation: `s${i}` }, role: 'target' as const }],
    }));
  const offersAll = () => true;

  it('defers a choice pick larger than the threshold when every candidate is a board space', () => {
    expect(shouldDeferChoicePickToBoard(onTheBoard(25), offersAll, 24)).toBe(true);
  });

  it('defers at the real threshold, for a pick the size of Windup Warfare\'s placePack', () => {
    expect(shouldDeferChoicePickToBoard(onTheBoard(3720), offersAll)).toBe(true);
  });

  it('keeps a pick at the threshold in the panel', () => {
    expect(shouldDeferChoicePickToBoard(onTheBoard(24), offersAll, 24)).toBe(false);
  });

  it('reads the space a move lands on, not the one it starts from', () => {
    // Every Checkers destination shares its source square, so the target says which space is which.
    const moves: ChoiceWithRefs[] = Array.from({ length: 30 }, (_, i) => ({
      value: { to: `t${i}` },
      display: `t${i}`,
      refs: [
        { ref: { notation: 'from' }, role: 'source' as const },
        { ref: { notation: `t${i}` }, role: 'target' as const },
      ],
    }));
    expect(shouldDeferChoicePickToBoard(moves, offersAll, 24)).toBe(true);
  });

  it('never defers when a candidate carries no board ref — that one would vanish', () => {
    const mixed = [...onTheBoard(40), { value: 'pass', display: 'Pass' }];
    expect(shouldDeferChoicePickToBoard(mixed, offersAll, 24)).toBe(false);
  });

  const onTheirPieces = (n: number): ChoiceWithRefs[] =>
    Array.from({ length: n }, (_, i) => ({
      value: `p${i}`,
      display: `Piece ${i}`,
      refs: [{ ref: { id: 100 + i }, role: 'target' as const }],
    }));

  it('defers a large pick whose every candidate names its own element by id', () => {
    expect(shouldDeferChoicePickToBoard(onTheirPieces(25), offersAll, 24)).toBe(true);
    expect(shouldDeferChoicePickToBoard(onTheirPieces(3720), offersAll)).toBe(true);
  });

  it('defers a large pick that mixes id and notation targets, each unique', () => {
    expect(shouldDeferChoicePickToBoard([...onTheirPieces(20), ...onTheBoard(20)], offersAll, 24)).toBe(true);
  });

  it('never defers when two candidates name one element by id — the board can reach only one of them', () => {
    const shared = [
      ...onTheirPieces(40),
      { value: 'other', display: 'Piece 0 again', refs: [{ ref: { id: 100 }, role: 'target' as const }] },
    ];
    expect(shouldDeferChoicePickToBoard(shared, offersAll, 24)).toBe(false);
  });

  it('reads a ref carrying both an id and a notation by its id, as the board does', () => {
    const stacked: ChoiceWithRefs[] = Array.from({ length: 30 }, (_, i) => ({
      value: `p${i}`,
      display: `Piece ${i}`,
      refs: [{ ref: { id: 100 + i, notation: 'a1' }, role: 'target' as const }],
    }));
    expect(shouldDeferChoicePickToBoard(stacked, offersAll, 24)).toBe(true);
  });

  it('never defers name-only refs — a name does not single out one element', () => {
    const named: ChoiceWithRefs[] = Array.from({ length: 30 }, (_, i) => ({
      value: `n${i}`,
      display: `Named ${i}`,
      refs: [{ ref: { name: `n${i}` }, role: 'target' as const }],
    }));
    expect(shouldDeferChoicePickToBoard(named, offersAll, 24)).toBe(false);
  });

  it('never defers when two candidates land on one space — the board can reach only one of them', () => {
    const shared = [
      ...onTheBoard(40),
      { value: 'other', display: 'Something else on s0', refs: [{ ref: { notation: 's0' }, role: 'target' as const }] },
    ];
    expect(shouldDeferChoicePickToBoard(shared, offersAll, 24)).toBe(false);
  });

  it('never defers an empty candidate list', () => {
    expect(shouldDeferChoicePickToBoard([], offersAll, 0)).toBe(false);
  });

  it('never defers when the board does not offer every candidate', () => {
    const offersAllButOne = (ref: ElementRef) => ref.notation !== 's7';
    expect(shouldDeferChoicePickToBoard(onTheBoard(30), offersAllButOne, 24)).toBe(false);
    expect(shouldDeferChoicePickToBoard(onTheBoard(30), () => false, 24)).toBe(false);
  });
});

describe('textLengthHint', () => {
  it('states only the maximum when there is no minimum', () => {
    expect(textLengthHint({ maxLength: 1000 })).toBe('up to 1000 characters');
  });

  it('states only the minimum when there is no maximum', () => {
    expect(textLengthHint({ minLength: 10 })).toBe('at least 10 characters');
  });

  it('states the range when the field has both', () => {
    expect(textLengthHint({ minLength: 10, maxLength: 1000 })).toBe('10 to 1000 characters');
  });

  it('says nothing at all when the field is bounded by neither', () => {
    expect(textLengthHint({})).toBeUndefined();
  });

  it('never renders a question mark, which is what the report was about', () => {
    for (const rules of [{ maxLength: 1000 }, { minLength: 10 }, { minLength: 1, maxLength: 2 }]) {
      expect(textLengthHint(rules)).not.toContain('?');
    }
  });

  it('speaks in whole words, because a screen reader reads it aloud', () => {
    expect(textLengthHint({ maxLength: 20 })).toContain('characters');
  });
});

describe('numberRangeHint', () => {
  it('states only the minimum when there is no maximum', () => {
    expect(numberRangeHint({ min: 1, integer: true })).toBe('at least 1, whole numbers');
  });

  it('states only the maximum when there is no minimum', () => {
    expect(numberRangeHint({ max: 10 })).toBe('up to 10');
  });

  it('states the range when the pick has both ends', () => {
    expect(numberRangeHint({ min: 1, max: 10 })).toBe('1 to 10');
  });

  it('states the integer rule on its own when the pick is unbounded', () => {
    expect(numberRangeHint({ integer: true })).toBe('whole numbers');
  });

  it('says nothing at all when there is no rule to state', () => {
    expect(numberRangeHint({})).toBeUndefined();
  });

  it('never renders a question mark, which is what the report was about', () => {
    const rules = [
      { min: 1, integer: true },
      { max: 10 },
      { min: 1, max: 10, integer: true },
      { integer: true },
    ];
    for (const one of rules) expect(numberRangeHint(one)).not.toContain('?');
  });

  it('never says "integer", which is a word for a programmer', () => {
    expect(numberRangeHint({ min: 1, integer: true })).not.toContain('integer');
  });

  it('reads 0 as a bound, because 0 is a number and not an absent one', () => {
    // min 0 is falsy, so a truthiness test instead of `??` would break here.
    expect(numberRangeHint({ min: 0, max: 5 })).toBe('0 to 5');
    expect(numberRangeHint({ max: 0 })).toBe('up to 0');
  });
});
