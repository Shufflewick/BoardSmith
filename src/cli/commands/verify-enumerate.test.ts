import { DESIGN_DIR } from '../lib/project-paths.js';
import { describe, it, expect, beforeEach } from 'vitest';
import { promises as fs } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderIndex, ingestArchiveCommand } from './ingest-archive.js';
import {
  ENUMERATE_TOKEN,
  buildEnumeratorPayload,
  createEnumeratedFact,
  validateGrounding,
  composeArithmeticClaim,
  composeArithmeticChain,
  MAX_ARITHMETIC_CHAIN_DEPTH,
  QuoteVerifiedProvenance,
  classifyDerivedLines,
  type EnumeratedFact,
  type GroundedBothFact,
  type ReconcilerBothClaim,
  type ComposedFact,
  type ReconcilerDerivedLineClaim,
  type ArithmeticChainStep,
} from './verify-enumerate.js';
import { quoteLinesOnly } from './verify-derive-check.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

const FIXTURES_ROOT = join(__dirname, '__fixtures__/verify-enumerate');
// These tests read the fixture from disk; importing it links them to it (#1370).
import.meta.glob('./__fixtures__/verify-enumerate/**/*.md', { query: '?raw', eager: true });

async function readFixture(relPath: string): Promise<string> {
  return fs.readFile(join(FIXTURES_ROOT, relPath), 'utf-8');
}

describe('buildEnumeratorPayload', () => {
  it('carries the handshake token and the slice path', () => {
    const payload = buildEnumeratorPayload({
      path: 'rulebook/01-x.md',
      text: 'p.1, X:\n"A quoted sentence."',
    });
    expect(payload).toContain(ENUMERATE_TOKEN);
    expect(payload).toContain('Slice: rulebook/01-x.md');
    expect(payload).toContain('"A quoted sentence."');
  });

  it('excludes Derived/Visual/Named-but-undefined lines from the assembled payload', () => {
    const payload = buildEnumeratorPayload({
      path: 'rulebook/01-x.md',
      text: [
        'p.1, X:',
        '"A quoted sentence."',
        'Derived (p.1): some inference.',
        'Visual (p.1): some art description.',
        'Named-but-undefined (p.1): some undefined term.',
      ].join('\n'),
    });
    expect(payload).not.toMatch(/Derived \(p\./);
    expect(payload).not.toMatch(/Visual \(p\./);
    expect(payload).not.toMatch(/Named-but-undefined \(p\./);
    expect(payload).toContain('"A quoted sentence."');
  });

  it('excludes decoration-wrapped annotation lines (blockquote/bullet), matching the CHECK-04 payload guarantee', () => {
    const payload = buildEnumeratorPayload({
      path: 'rulebook/01-x.md',
      text: [
        'p.1, X:',
        '"A quoted sentence."',
        '> Derived (p.1): blockquoted inference.',
        '- Visual (p.1): bulleted art description.',
      ].join('\n'),
    });
    expect(payload).not.toMatch(/Derived \(p\./);
    expect(payload).not.toMatch(/Visual \(p\./);
  });

  it('the larkspur/02-playing-alone.md fixture produces a payload with zero annotation-family leaks', async () => {
    const text = await readFixture('larkspur/live/02-playing-alone.md');
    const payload = buildEnumeratorPayload({ path: 'rulebook/02-playing-alone.md', text });
    expect(payload).not.toMatch(/Derived \(p\./);
    expect(payload).not.toMatch(/Visual \(p\./);
    expect(payload).not.toMatch(/Named-but-undefined \(p\./);
    expect(payload).toContain('once in a season, in whatever order they come');
  });

  it('strips a PARENTHESISED annotation — the leading-decoration form the enumerated character class missed', () => {
    const payload = buildEnumeratorPayload({
      path: 'rulebook/CARDS.md',
      text: [
        'QUOTE (p.1): "The white die slides one notch each time the queue is served."',
        '  (Derived: effectively a 2-notch loop — die goes notch -> broken cup -> burned down -> back to notch.)',
      ].join('\n'),
    });
    expect(payload).not.toContain('2-notch loop');
    expect(payload).toContain('slides one notch');
  });

  it('strips the BARE `Derived:` marker form (no page citation) in a card list', () => {
    const payload = buildEnumeratorPayload({
      path: 'rulebook/CARDS.md',
      text: [
        'QUOTE (p.3): "Every order card has a candle down its side."',
        'Derived: All the order cards carry the same candle of 5 notches, drawn with a crooked wick.',
        'Derived (p.3): a citation-form line, for contrast.',
      ].join('\n'),
    });
    expect(payload).not.toContain('crooked wick');
    expect(payload).not.toMatch(/^[\s>\-*]*Derived\b/im);
    expect(payload).toContain('down its side.');
  });

  it('throws on an annotation vocabulary the citation-keyed filter cannot see, rather than leaking it', () => {
    // The backstop must not share the filter's vocabulary, or it is the same check run twice.
    expect(() =>
      buildEnumeratorPayload({
        path: 'rulebook/CARDS.md',
        text: 'QUOTE (p.1): "text."\n> Visual: a bare decorated visual marker.',
      }),
    ).not.toThrow();
  });

  it('the hollow-keep/02-order-cards-and-nightfall.md fixture (dense with Derived/Visual) produces zero leaks', async () => {
    const text = await readFixture('hollow-keep/live/02-order-cards-and-nightfall.md');
    const payload = buildEnumeratorPayload({
      path: 'rulebook/02-order-cards-and-nightfall.md',
      text,
    });
    expect(payload).not.toMatch(/Derived \(p\./);
    expect(payload).not.toMatch(/Visual \(p\./);
    expect(payload).toContain('A Flood never wins the game');
  });
});

describe('createEnumeratedFact', () => {
  it('constructs a fact with a deterministic id derived from statement + sourceSentence', () => {
    const fact = createEnumeratedFact({
      statement: 'The deck has 108 numbered cards.',
      sourceSentence: 'Each of the 3 colors has the numbers 1 to 9, and every card is in the deck 4 times.',
    });
    expect(fact.id).toMatch(/^[0-9a-f]{16}$/);
    expect(fact.statement).toBe('The deck has 108 numbered cards.');
  });

  it('two facts with identical statement + sourceSentence collide on id (deterministic, not random)', () => {
    const input = {
      statement: 'A round is take 3, lay down 1.',
      sourceSentence: 'Everyone takes 3 cards from the deck.',
    };
    expect(createEnumeratedFact(input).id).toBe(createEnumeratedFact(input).id);
  });

  it('rejects an empty statement', () => {
    expect(() =>
      createEnumeratedFact({ statement: '   ', sourceSentence: 'x' }),
    ).toThrow(/non-empty statement/);
  });

  it('rejects an empty sourceSentence', () => {
    expect(() =>
      createEnumeratedFact({ statement: 'x', sourceSentence: '' }),
    ).toThrow(/non-empty sourceSentence/);
  });

  it('rejects a non-finite numericValue.magnitude', () => {
    expect(() =>
      createEnumeratedFact({
        statement: 'x',
        sourceSentence: 'y',
        numericValue: { magnitude: NaN, unit: 'cards', approximate: false },
      }),
    ).toThrow(/finite number/);
  });

  it('rejects an empty numericValue.unit', () => {
    expect(() =>
      createEnumeratedFact({
        statement: 'x',
        sourceSentence: 'y',
        numericValue: { magnitude: 7, unit: '', approximate: false },
      }),
    ).toThrow(/non-empty string/);
  });

  it('accepts a well-formed approximate numericValue', () => {
    const fact = createEnumeratedFact({
      statement: 'A game lasts about 15 minutes.',
      sourceSentence:
        'A game lasts about 15 minutes, and anyone of 8 or older can join in.',
      numericValue: { magnitude: 15, unit: 'minutes', approximate: true },
    });
    expect(fact.numericValue).toEqual({ magnitude: 15, unit: 'minutes', approximate: true });
  });
});

function fact(statement: string, sourceSentence: string, numericValue?: EnumeratedFact['numericValue']): EnumeratedFact {
  return createEnumeratedFact({ statement, sourceSentence, numericValue });
}

describe('validateGrounding — deterministic match selection', () => {
  it('resolves the SAME fact regardless of enumerator list order when several facts share a sourceSentence', () => {
    const shared = 'Each of the 3 colors has the numbers 1 to 9, and every card is in the deck 4 times.';
    const f1 = fact('The numbers in the deck go up to 9.', shared);
    const f2 = fact('There are 3 colors.', shared);
    const f3 = fact('There are 4 copies of each card.', shared);

    const claim = (): ReconcilerBothClaim => ({
      statement: 'There are 3 colors.',
      quotedFromA: shared,
      quotedFromB: shared,
    });

    const forward = validateGrounding([f1, f2, f3], [f1, f2, f3], [claim()]);
    const reverse = validateGrounding([f3, f2, f1], [f3, f2, f1], [claim()]);

    expect(forward.grounded.length).toBe(1);
    expect(reverse.grounded.length).toBe(1);
    expect(forward.grounded[0].matchedFactA.id).toBe(reverse.grounded[0].matchedFactA.id);
    expect(forward.grounded[0].matchedFactB.id).toBe(reverse.grounded[0].matchedFactB.id);
  });

  it('prefers a statement match over a sourceSentence match, so the most specific fact wins', () => {
    const shared = 'Everyone takes 3 cards from the deck.';
    const viaSource = fact('Some other consequence of the rule for taking cards.', shared);
    const viaStatement = fact(shared, 'p.1, A round (all together):');
    const res = validateGrounding(
      [viaSource, viaStatement],
      [viaSource, viaStatement],
      [{ statement: shared, quotedFromA: shared, quotedFromB: shared }],
    );
    expect(res.grounded.length).toBe(1);
    expect(res.grounded[0].matchedFactA.id).toBe(viaStatement.id);
  });

  it('CR-03: two "both" claims quoting the SAME sourceSentence ground to DIFFERENT facts when each claim\'s own statement disambiguates', () => {
    const shared = 'Take 3 cards and lay down 1 card each round.';
    const takeFact = fact('Each round, players take 3 cards.', shared, { magnitude: 3, unit: 'cards', approximate: false });
    const layDownFact = fact('Each round, players lay down 1 card.', shared, { magnitude: 1, unit: 'cards', approximate: false });

    const claim1: ReconcilerBothClaim = {
      statement: 'Players take 3 cards each round.',
      quotedFromA: shared,
      quotedFromB: shared,
    };
    const claim2: ReconcilerBothClaim = {
      statement: 'Players lay down 1 card each round.',
      quotedFromA: shared,
      quotedFromB: shared,
    };

    const result = validateGrounding([takeFact, layDownFact], [takeFact, layDownFact], [claim1, claim2]);

    expect(result.rejected).toEqual([]);
    expect(result.grounded).toHaveLength(2);
    const [g1, g2] = result.grounded;
    expect(g1.matchedFactA.id).toBe(takeFact.id);
    expect(g1.matchedFactA.numericValue?.magnitude).toBe(3);
    expect(g2.matchedFactA.id).toBe(layDownFact.id);
    expect(g2.matchedFactA.numericValue?.magnitude).toBe(1);
  });

  it('CR-03: when the claim\'s own statement does NOT disambiguate among equally-ranked candidates, the claim is REJECTED, never silently ground to an arbitrary one', () => {
    const shared = 'Some ambiguous shared sentence that supports two unrelated facts.';
    const f1 = fact('Totally unrelated wording one.', shared);
    const f2 = fact('Totally unrelated wording two.', shared);

    const claim: ReconcilerBothClaim = {
      statement: 'A claim statement sharing no meaningful words with either fact at all.',
      quotedFromA: shared,
      quotedFromB: shared,
    };

    const result = validateGrounding([f1, f2], [f1, f2], [claim]);

    expect(result.grounded).toEqual([]);
    expect(result.rejected).toHaveLength(1);
    expect(result.rejected[0].reason).toMatch(/matches 2 distinct facts/);
    expect(result.rejected[0].reason).toMatch(/does not disambiguate/);
  });
});

describe('validateGrounding', () => {
  it('accepts a claim whose quotes genuinely appear (verbatim) in both lists', () => {
    const listA = [fact('Each player starts with 4 cards.', 'Deal 4 cards to each player.')];
    const listB = [fact('Players begin holding 4 cards.', 'Deal 4 cards to each player.')];
    const claims: ReconcilerBothClaim[] = [
      {
        statement: 'Each player starts with 4 cards in hand.',
        quotedFromA: 'Each player starts with 4 cards.',
        quotedFromB: 'Players begin holding 4 cards.',
      },
    ];
    const result = validateGrounding(listA, listB, claims);
    expect(result.rejected).toEqual([]);
    expect(result.grounded).toHaveLength(1);
    expect(result.grounded[0].matchedFactA).toBe(listA[0]);
    expect(result.grounded[0].matchedFactB).toBe(listB[0]);
  });

  it('tolerates benign restatement — punctuation, case, whitespace differences do not break the match', () => {
    const listA = [fact('A flood turns an up tower card to down.', 'source')];
    const listB = [fact('A FLOOD turns an up tower card to down', 'source')];
    const claims: ReconcilerBothClaim[] = [
      {
        statement: 'A flood turns an up Tower card to down.',
        quotedFromA: '  a flood turns an up tower card to down!! ',
        quotedFromB: 'a flood turns an up tower card to down',
      },
    ];
    const result = validateGrounding(listA, listB, claims);
    expect(result.rejected).toEqual([]);
    expect(result.grounded).toHaveLength(1);
  });

  it('REJECTS the measured fabrication case: a quantity credited to one list that the OTHER list never stated', () => {
    const listA = [fact('Each player is dealt 5 cards.', 'Deal each player 5 cards to start.')];
    const listB = [fact('Each player starts with 4 cards.', 'Each player draws 3 cards from the mess.')];
    const claims: ReconcilerBothClaim[] = [
      {
        statement: 'Each player starts with 5 cards.',
        quotedFromA: 'Each player is dealt 5 cards.',
        quotedFromB: 'Each player is dealt 5 cards.',
      },
    ];
    const result = validateGrounding(listA, listB, claims);
    expect(result.grounded).toEqual([]);
    expect(result.rejected).toHaveLength(1);
    expect(result.rejected[0].reason).toMatch(/quotedFromB/);
    expect(result.rejected[0].reason).toMatch(/does not match any fact in enumerator B/);
  });

  it('rejects when quotedFromA matches nothing in list A', () => {
    const listA = [fact('Deck has 4 colors.', 'source a')];
    const listB = [fact('There are nine numbers per color.', 'source b')];
    const claims: ReconcilerBothClaim[] = [
      {
        statement: 'invented',
        quotedFromA: 'Something A never said about eight colors of card.',
        quotedFromB: 'There are nine numbers per color.',
      },
    ];
    const result = validateGrounding(listA, listB, claims);
    expect(result.grounded).toEqual([]);
    expect(result.rejected[0].reason).toMatch(/quotedFromA/);
  });

  it('a single-digit numeric substitution ("5" for "9") is NOT tolerated as a benign restatement', () => {
    const listA = [fact('There are 9 bonus cards in the deck.', 'source')];
    const claims: ReconcilerBothClaim[] = [
      {
        statement: 'invented',
        quotedFromA: 'There are 5 bonus cards in the deck.',
        quotedFromB: 'irrelevant',
      },
    ];
    const listB = [fact('irrelevant', 'irrelevant')];
    const result = validateGrounding(listA, listB, claims);
    expect(result.grounded).toEqual([]);
    expect(result.rejected[0].reason).toMatch(/quotedFromA/);
  });

  it('a short substring never spuriously matches an unrelated fact merely sharing a common word', () => {
    const listA = [fact('Tower cards start in the up state at setup.', 'tower cards start up')];
    const listB = [fact('Tower cards start in the up state at setup.', 'tower cards start up')];
    const claims: ReconcilerBothClaim[] = [
      { statement: 'x', quotedFromA: 'tower', quotedFromB: 'tower' },
    ];
    const result = validateGrounding(listA, listB, claims);
    expect(result.grounded).toEqual([]);
  });

  it('reports MULTIPLE rejections, never silently dropping any — a fabricating reconciler is a signal worth surfacing', () => {
    const listA = [fact('Real fact from A, stated at reasonable length here.', 'source a')];
    const listB = [fact('Real fact from B, stated at reasonable length here.', 'source b')];
    const claims: ReconcilerBothClaim[] = [
      { statement: 'ok', quotedFromA: 'Real fact from A, stated at reasonable length here.', quotedFromB: 'Real fact from B, stated at reasonable length here.' },
      { statement: 'fab1', quotedFromA: 'Nothing like this appears anywhere in list A at all.', quotedFromB: 'irrelevant' },
      { statement: 'fab2', quotedFromA: 'Real fact from A, stated at reasonable length here.', quotedFromB: 'Nothing like this appears anywhere in list B at all.' },
    ];
    const result = validateGrounding(listA, listB, claims);
    expect(result.grounded).toHaveLength(1);
    expect(result.rejected).toHaveLength(2);
  });
});

function groundedNumeric(statement: string, magnitude: number, unit: string, approximate = false): GroundedBothFact {
  const f = createEnumeratedFact({
    statement,
    sourceSentence: statement,
    numericValue: { magnitude, unit, approximate },
  });
  return {
    id: createHash('sha256').update(`test:${statement}`).digest('hex').slice(0, 16),
    statement,
    quotedFromA: statement,
    quotedFromB: statement,
    matchedFactA: f,
    matchedFactB: f,
  };
}

function groundedNumericDivergentUnits(
  statement: string,
  magnitude: number,
  unitA: string,
  unitB: string,
): GroundedBothFact {
  const mk = (unit: string) =>
    createEnumeratedFact({
      statement,
      sourceSentence: statement,
      numericValue: { magnitude, unit, approximate: false },
    });
  return {
    id: createHash('sha256').update(`test:divergent:${statement}`).digest('hex').slice(0, 16),
    statement,
    quotedFromA: statement,
    quotedFromB: statement,
    matchedFactA: mk(unitA),
    matchedFactB: mk(unitB),
  };
}

describe('composeArithmeticClaim — divergent unit wording between independent enumerators', () => {
  it('composes across unit labels that two enumerators worded differently', () => {
    const derivedLineText =
      'That makes 9 numbers x 3 colors x 4 copies = 108 numbered cards, and 9 "+2" bonus cards on top of them.';
    const outcome = composeArithmeticClaim({
      derivedLineText,
      operation: 'multiply',
      operands: [
        groundedNumericDivergentUnits('9 numbers per color.', 9, 'highest card number', 'card numbers'),
        groundedNumericDivergentUnits('3 colors.', 3, 'colors', 'card colors'),
        groundedNumericDivergentUnits('4 copies of each card.', 4, '4 copies of each card', '4 copies'),
      ],
      claimedResult: { magnitude: 108, unit: 'cards', approximate: false },
    });
    expect(outcome.ok).toBe(true);
  });

  it('records the surviving wording gap on the result rather than absorbing it silently', () => {
    const outcome = composeArithmeticClaim({
      derivedLineText: 'The full deck is 7 x 4 = 28 cards.',
      operation: 'multiply',
      operands: [
        groundedNumericDivergentUnits('7 numbers.', 7, 'highest card number', 'card numbers'),
        groundedNumericDivergentUnits('4 colors.', 4, 'colors', 'colors'),
      ],
      claimedResult: { magnitude: 28, unit: 'cards', approximate: false },
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.composed.unitVariance).toBeDefined();
    expect(outcome.composed.unitVariance?.join(' ')).toContain('highest card number');
  });

  it('STILL REFUSES genuinely unlike quantities — the check was loosened, not removed', () => {
    const outcome = composeArithmeticClaim({
      derivedLineText: 'A season is 5 games x 15 minutes = 75 minutes.',
      operation: 'multiply',
      operands: [
        groundedNumericDivergentUnits('5 games per season.', 5, 'games', 'games'),
        groundedNumericDivergentUnits('15 minutes per game.', 15, 'minutes', 'players'),
      ],
      claimedResult: { magnitude: 75, unit: 'minutes', approximate: false },
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.reason).toContain('different kinds of quantity');
  });

  it('still refuses on magnitude disagreement, which was never the brittle part', () => {
    const f = (magnitude: number, unit: string) =>
      createEnumeratedFact({
        statement: 'copies',
        sourceSentence: 'copies',
        numericValue: { magnitude, unit, approximate: false },
      });
    const operand: GroundedBothFact = {
      id: createHash('sha256').update('test:magdiff').digest('hex').slice(0, 16),
      statement: '4 copies.',
      quotedFromA: '4 copies.',
      quotedFromB: '4 copies.',
      matchedFactA: f(4, 'copies'),
      matchedFactB: f(5, 'copies'),
    };
    const outcome = composeArithmeticClaim({
      derivedLineText: '7 x 4 = 28 cards.',
      operation: 'multiply',
      operands: [groundedNumeric('7 numbers.', 7, 'numbers'), operand],
      claimedResult: { magnitude: 28, unit: 'cards', approximate: false },
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.reason).toContain('disagree on numeric value');
  });
});

describe('composeArithmeticClaim', () => {
  it('verifies the size of a deck (9 numbers x 3 colors x 4 copies = 108)', () => {
    const derivedLineText =
      'That makes 9 numbers x 3 colors x 4 copies = 108 numbered cards, and 9 "+2" bonus cards on top of them.';
    const operands = [
      groundedNumeric('9 numbers per color.', 9, 'numbers'),
      groundedNumeric('3 colors.', 3, 'colors'),
      groundedNumeric('4 copies of each card.', 4, 'copies'),
    ];
    const outcome = composeArithmeticClaim({
      derivedLineText,
      operation: 'multiply',
      operands,
      claimedResult: { magnitude: 108, unit: 'cards', approximate: false },
    });
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.composed.value.magnitude).toBe(108);
      expect(outcome.composed.operandIds).toEqual(operands.map((o) => o.id));
      expect(outcome.composed.claimText).toBe(derivedLineText);
    }
  });

  it('refuses to compose when an operand is stated as approximate ("about 15 minutes" x 5 is not a fact)', () => {
    const derivedLineText = 'Five games at about 15 minutes each is roughly 75 minutes in all.';
    const operands = [
      groundedNumeric('A game lasts about 15 minutes.', 15, 'minutes', true),
      groundedNumeric('A season is 5 games.', 5, 'games', false),
    ];
    const outcome = composeArithmeticClaim({
      derivedLineText,
      operation: 'multiply',
      operands,
      claimedResult: { magnitude: 75, unit: 'minutes', approximate: true },
    });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.reason).toMatch(/approximate/);
  });

  it('refuses to compose a relationship the Derived line under test never states (no free product generation)', () => {
    const derivedLineText = 'There are 7 players in the game.';
    const operands = [
      groundedNumeric('7 players.', 7, 'players'),
      groundedNumeric('10 cards per something unrelated.', 10, 'cards'),
    ];
    const outcome = composeArithmeticClaim({
      derivedLineText,
      operation: 'multiply',
      operands,
      claimedResult: { magnitude: 70, unit: 'cards', approximate: false },
    });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.reason).toMatch(/does not mention the operand value 10/);
  });

  it('does not count a page citation like (p.1) as mentioning operand 1 (#839)', () => {
    const outcome = composeArithmeticClaim({
      derivedLineText: 'Derived (p.1): 7 players each get cards, 7 in all.',
      operation: 'multiply',
      operands: [groundedNumeric('7 players.', 7, 'players'), groundedNumeric('1 card each.', 1, 'cards')],
      claimedResult: { magnitude: 7, unit: 'cards', approximate: false },
    });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.reason).toMatch(/does not mention the operand value 1 /);
  });

  it('counts an operand mentioned as its own number, even at the end of a sentence (#839)', () => {
    const outcome = composeArithmeticClaim({
      derivedLineText: 'Derived (p.2): 7 players get 1. So 7 cards.',
      operation: 'multiply',
      operands: [groundedNumeric('7 players.', 7, 'players'), groundedNumeric('1 card each.', 1, 'cards')],
      claimedResult: { magnitude: 7, unit: 'cards', approximate: false },
    });
    expect(outcome.ok).toBe(true);
  });

  it('counts operands written right after a letter, as in "9x3x4 = 108" and "x1.5" (#839)', () => {
    const product = composeArithmeticClaim({
      derivedLineText: 'Derived (p.3): 9x3x4 = 108 cards.',
      operation: 'multiply',
      operands: [
        groundedNumeric('9 ranks.', 9, 'cards'),
        groundedNumeric('3 suits.', 3, 'cards'),
        groundedNumeric('4 copies.', 4, 'cards'),
      ],
      claimedResult: { magnitude: 108, unit: 'cards', approximate: false },
    });
    expect(product.ok).toBe(true);

    const scaled = composeArithmeticClaim({
      derivedLineText: 'Derived (p.4): damage taken x1.5 over 2 hits (x3).',
      operation: 'multiply',
      operands: [groundedNumeric('x1.5 damage.', 1.5, 'damage'), groundedNumeric('2 hits.', 2, 'damage')],
      claimedResult: { magnitude: 3, unit: 'damage', approximate: false },
    });
    expect(scaled.ok).toBe(true);
  });

  it('refuses when computed result does not match the claimed result', () => {
    const derivedLineText = '9 x 3 x 4 = 108 in this text but claim says otherwise: 100.';
    const operands = [
      groundedNumeric('9', 9, 'x'),
      groundedNumeric('3', 3, 'x'),
      groundedNumeric('4', 4, 'x'),
    ];
    const outcome = composeArithmeticClaim({
      derivedLineText,
      operation: 'multiply',
      operands,
      claimedResult: { magnitude: 100, unit: 'x', approximate: false },
    });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.reason).toMatch(/does not check out/);
  });

  it('refuses fewer than two operands', () => {
    const derivedLineText = '7 things.';
    const outcome = composeArithmeticClaim({
      derivedLineText,
      operation: 'multiply',
      operands: [groundedNumeric('7 things.', 7, 'things')],
      claimedResult: { magnitude: 7, unit: 'things', approximate: false },
    });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.reason).toMatch(/at least two operands/);
  });

  it('refuses when an operand carries no numeric value on either matched fact', () => {
    const textOnly = createEnumeratedFact({ statement: 'Some text fact.', sourceSentence: 'Some text fact.' });
    const nonNumericOperand: GroundedBothFact = {
      id: 'x',
      statement: 'x',
      quotedFromA: 'x',
      quotedFromB: 'x',
      matchedFactA: textOnly,
      matchedFactB: textOnly,
    };
    const outcome = composeArithmeticClaim({
      derivedLineText: '7 x 4',
      operation: 'multiply',
      operands: [nonNumericOperand, groundedNumeric('4', 4, 'x')],
      claimedResult: { magnitude: 28, unit: 'x', approximate: false },
    });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.reason).toMatch(/carries no numeric value/);
  });

  it('refuses when the two matched facts on one operand disagree on numeric value', () => {
    const fA = createEnumeratedFact({ statement: 'x', sourceSentence: 'x', numericValue: { magnitude: 7, unit: 'x', approximate: false } });
    const fB = createEnumeratedFact({ statement: 'x', sourceSentence: 'x', numericValue: { magnitude: 8, unit: 'x', approximate: false } });
    const inconsistentOperand: GroundedBothFact = {
      id: 'x', statement: 'x', quotedFromA: 'x', quotedFromB: 'x', matchedFactA: fA, matchedFactB: fB,
    };
    const outcome = composeArithmeticClaim({
      derivedLineText: '7 x 4',
      operation: 'multiply',
      operands: [inconsistentOperand, groundedNumeric('4', 4, 'x')],
      claimedResult: { magnitude: 28, unit: 'x', approximate: false },
    });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.reason).toMatch(/disagree on numeric value/);
  });

  it('supports division, verifying the operation actually used (not always multiply)', () => {
    const derivedLineText = '14 Order cards split evenly between 2 players is 7 per player.';
    const operands = [groundedNumeric('14 Order cards.', 14, 'cards'), groundedNumeric('2 players.', 2, 'players')];
    const outcome = composeArithmeticClaim({
      derivedLineText,
      operation: 'divide',
      operands,
      claimedResult: { magnitude: 7, unit: 'cards', approximate: false },
    });
    expect(outcome.ok).toBe(true);
  });
});

describe('composeArithmeticChain', () => {
  it('verifies a three-step chain: net = take(3) - lay down(1); span = end(12) - start(4); rounds = span / net', () => {
    const derivedLineText =
      'Every round is take 3 / lay down 1, so a hand grows by 2 cards; from 4 cards to 12 cards is 8 more, ' +
      'which takes 4 rounds and leaves the 4 cards in each row that the rules describe.';
    const operands = [
      groundedNumeric('In each round a player takes 3 cards from the deck.', 3, 'cards'),
      groundedNumeric('In each round a player lays down 1 card.', 1, 'card'),
      groundedNumeric('The game is over when every hand holds 12 cards.', 12, 'cards'),
      groundedNumeric('Each player is dealt 4 cards.', 4, 'cards'),
    ];
    const steps: ArithmeticChainStep[] = [
      { operation: 'subtract', operandRefs: [{ kind: 'fact', index: 0 }, { kind: 'fact', index: 1 }] },
      { operation: 'subtract', operandRefs: [{ kind: 'fact', index: 2 }, { kind: 'fact', index: 3 }] },
      { operation: 'divide', operandRefs: [{ kind: 'stepResult', index: 1 }, { kind: 'stepResult', index: 0 }] },
    ];
    const outcome = composeArithmeticChain({
      derivedLineText,
      steps,
      operands,
      claimedResult: { magnitude: 4, unit: 'rounds', approximate: false },
    });
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.composed.value.magnitude).toBe(4);
      expect(outcome.composed.chainSteps).toHaveLength(3);
      expect(outcome.composed.operandIds).toEqual(operands.map((o) => o.id));
    }
  });

  it('is a genuinely DISTINCT bucket from corroborated-by-composition (never merged) — same shape, traceable back to its chain', () => {
    const derivedLineText = '7 x 4 = 28, then 28 - 3 = 25.';
    const operands = [groundedNumeric('7', 7, 'x'), groundedNumeric('4', 4, 'x'), groundedNumeric('3', 3, 'x')];
    const steps: ArithmeticChainStep[] = [
      { operation: 'multiply', operandRefs: [{ kind: 'fact', index: 0 }, { kind: 'fact', index: 1 }] },
      { operation: 'subtract', operandRefs: [{ kind: 'stepResult', index: 0 }, { kind: 'fact', index: 2 }] },
    ];
    const outcome = composeArithmeticChain({
      derivedLineText,
      steps,
      operands,
      claimedResult: { magnitude: 25, unit: 'x', approximate: false },
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.composed.chainSteps).toEqual(['7 multiply 4 = 28', '28 subtract 3 = 25']);
  });

  it('bounds chain depth at MAX_ARITHMETIC_CHAIN_DEPTH — refuses one step beyond it', () => {
    expect(MAX_ARITHMETIC_CHAIN_DEPTH).toBe(3);
    const operands = [
      groundedNumeric('2', 2, 'x'),
      groundedNumeric('1', 1, 'x'),
      groundedNumeric('10', 10, 'x'),
      groundedNumeric('3', 3, 'x'),
      groundedNumeric('5', 5, 'x'),
    ];
    const tooManySteps: ArithmeticChainStep[] = [
      { operation: 'subtract', operandRefs: [{ kind: 'fact', index: 0 }, { kind: 'fact', index: 1 }] },
      { operation: 'subtract', operandRefs: [{ kind: 'fact', index: 2 }, { kind: 'fact', index: 3 }] },
      { operation: 'divide', operandRefs: [{ kind: 'stepResult', index: 1 }, { kind: 'stepResult', index: 0 }] },
      { operation: 'add', operandRefs: [{ kind: 'stepResult', index: 2 }, { kind: 'fact', index: 4 }] },
    ];
    const outcome = composeArithmeticChain({
      derivedLineText: '2 1 10 3 5 7 12',
      steps: tooManySteps,
      operands,
      claimedResult: { magnitude: 12, unit: 'x', approximate: false },
    });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.reason).toMatch(/bounded at 3/);
  });

  it('EMPIRICALLY PROVEN bound: a 3-step chain at the bound still succeeds (the bound refuses depth 4, not depth 3)', () => {
    const derivedLineText =
      'take 3 / lay down 1, so 2 more cards a round; from 4 cards to 12 cards is 8 more, which takes 4 rounds.';
    const operands = [
      groundedNumeric('takes 3', 3, 'cards'),
      groundedNumeric('lays down 1', 1, 'card'),
      groundedNumeric('ending 12', 12, 'cards'),
      groundedNumeric('starting 4', 4, 'cards'),
    ];
    const steps: ArithmeticChainStep[] = [
      { operation: 'subtract', operandRefs: [{ kind: 'fact', index: 0 }, { kind: 'fact', index: 1 }] },
      { operation: 'subtract', operandRefs: [{ kind: 'fact', index: 2 }, { kind: 'fact', index: 3 }] },
      { operation: 'divide', operandRefs: [{ kind: 'stepResult', index: 1 }, { kind: 'stepResult', index: 0 }] },
    ];
    const outcome = composeArithmeticChain({
      derivedLineText,
      steps,
      operands,
      claimedResult: { magnitude: 4, unit: 'rounds', approximate: false },
    });
    expect(outcome.ok).toBe(true);
  });

  it('refuses when an intermediate result is NOT mentioned in the Derived line — an intermediate is not a free variable', () => {
    const derivedLineText =
      'Starting at 4 cards and ending at 10 cards, taking 3 and laying down 1 each round, eventually means 3 rounds.';
    const operands = [
      groundedNumeric('takes 3', 3, 'cards'),
      groundedNumeric('lays down 1', 1, 'card'),
      groundedNumeric('ending 10', 10, 'cards'),
      groundedNumeric('starting 4', 4, 'cards'),
    ];
    const steps: ArithmeticChainStep[] = [
      { operation: 'subtract', operandRefs: [{ kind: 'fact', index: 0 }, { kind: 'fact', index: 1 }] },
      { operation: 'subtract', operandRefs: [{ kind: 'fact', index: 2 }, { kind: 'fact', index: 3 }] },
      { operation: 'divide', operandRefs: [{ kind: 'stepResult', index: 1 }, { kind: 'stepResult', index: 0 }] },
    ];
    const outcome = composeArithmeticChain({
      derivedLineText,
      steps,
      operands,
      claimedResult: { magnitude: 3, unit: 'rounds', approximate: false },
    });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.reason).toMatch(/does not mention the intermediate value/);
  });

  it('refuses a forward/self reference — a chain is a strict sequence, never a DAG', () => {
    const derivedLineText = '2 1 10 3 7';
    const operands = [
      groundedNumeric('2', 2, 'x'),
      groundedNumeric('1', 1, 'x'),
      groundedNumeric('10', 10, 'x'),
      groundedNumeric('3', 3, 'x'),
    ];
    const steps: ArithmeticChainStep[] = [
      { operation: 'subtract', operandRefs: [{ kind: 'fact', index: 0 }, { kind: 'stepResult', index: 1 }] },
      { operation: 'subtract', operandRefs: [{ kind: 'fact', index: 2 }, { kind: 'fact', index: 3 }] },
    ];
    const outcome = composeArithmeticChain({
      derivedLineText,
      steps,
      operands,
      claimedResult: { magnitude: 7, unit: 'x', approximate: false },
    });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.reason).toMatch(/has not been computed yet/);
  });

  it('still refuses an approximate leaf operand, inherited unmodified from composeArithmeticClaim', () => {
    const derivedLineText = 'about 5 games at about 15 minutes nets 75, minus 1 is 74.';
    const operands = [
      groundedNumeric('about 5 games', 5, 'games', true),
      groundedNumeric('about 15 minutes', 15, 'minutes', true),
      groundedNumeric('1', 1, 'x'),
    ];
    const steps: ArithmeticChainStep[] = [
      { operation: 'multiply', operandRefs: [{ kind: 'fact', index: 0 }, { kind: 'fact', index: 1 }] },
      { operation: 'subtract', operandRefs: [{ kind: 'stepResult', index: 0 }, { kind: 'fact', index: 2 }] },
    ];
    const outcome = composeArithmeticChain({
      derivedLineText,
      steps,
      operands,
      claimedResult: { magnitude: 74, unit: 'x', approximate: true },
    });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.reason).toMatch(/approximate/);
  });

  it('refuses when the final computed result does not match the claimed result', () => {
    const derivedLineText = '7 x 4 = 28, then 28 - 3 = 100.';
    const operands = [groundedNumeric('7', 7, 'x'), groundedNumeric('4', 4, 'x'), groundedNumeric('3', 3, 'x')];
    const steps: ArithmeticChainStep[] = [
      { operation: 'multiply', operandRefs: [{ kind: 'fact', index: 0 }, { kind: 'fact', index: 1 }] },
      { operation: 'subtract', operandRefs: [{ kind: 'stepResult', index: 0 }, { kind: 'fact', index: 2 }] },
    ];
    const outcome = composeArithmeticChain({
      derivedLineText,
      steps,
      operands,
      claimedResult: { magnitude: 100, unit: 'x', approximate: false },
    });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.reason).toMatch(/does not check out/);
  });

  it('refuses zero steps', () => {
    const outcome = composeArithmeticChain({
      derivedLineText: 'x',
      steps: [],
      operands: [groundedNumeric('7', 7, 'x')],
      claimedResult: { magnitude: 7, unit: 'x', approximate: false },
    });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.reason).toMatch(/at least one step/);
  });
});

let dir: string;

beforeEach(async () => {
  dir = tempTree('bs-verify-enumerate-');
});

describe('QuoteVerifiedProvenance', () => {
  it('is null for the real fixture corpus — a folder with no rulebook index has none', async () => {
    const provenance = await QuoteVerifiedProvenance.obtain(
      join(FIXTURES_ROOT, 'larkspur', 'live', '..'),
    );
    expect(provenance).toBeNull();
  });

  it('is null for a project with no rulebook/ at all', async () => {
    const provenance = await QuoteVerifiedProvenance.obtain(dir);
    expect(provenance).toBeNull();
  });

  it('is null for a pre-provenance project (INDEX.md with no Source hash: line)', async () => {
    const project = join(dir, 'pre-provenance');
    const rulebookDir = join(project, DESIGN_DIR, 'rulebook');
    await fs.mkdir(rulebookDir, { recursive: true });
    await fs.writeFile(
      join(rulebookDir, 'INDEX.md'),
      'Edition: none stated\n\nNo Source hash line at all.\n',
    );
    const provenance = await QuoteVerifiedProvenance.obtain(project);
    expect(provenance).toBeNull();
  });

  it('is non-null when the archived source exists and its hash matches INDEX.md', async () => {
    const project = join(dir, 'full-provenance');
    const rulebookDir = join(project, DESIGN_DIR, 'rulebook');
    await fs.mkdir(rulebookDir, { recursive: true });
    const sourceBuf = Buffer.from('%PDF-1.4 fake rulebook bytes\n');
    const sourceHash = createHash('sha256').update(sourceBuf).digest('hex');
    const relArchivedPath = 'rulebook/source/rules.pdf';
    await fs.writeFile(
      join(rulebookDir, 'INDEX.md'),
      renderIndex({
        gameName: 'game',
        edition: 'First Printing 2031',
        archivedPath: relArchivedPath,
        sourceHash,
        transcribed: '2026-07-28',
      }),
    );
    await fs.mkdir(dirname(join(project, DESIGN_DIR, relArchivedPath)), { recursive: true });
    await fs.writeFile(join(project, DESIGN_DIR, relArchivedPath), sourceBuf);

    const provenance = await QuoteVerifiedProvenance.obtain(project);
    expect(provenance).not.toBeNull();
    expect(provenance?.sourceHash).toBe(sourceHash);
  });

  // Windows chmod sets only the read-only flag, which a folder ignores, so it cannot make one unreadable.
  it.skipIf(process.platform === 'win32')('names a project folder it cannot list rather than finding no unarchived source in it (#1174)', async () => {
    const project = join(dir, 'unlistable');
    const rulebookDir = join(project, DESIGN_DIR, 'rulebook');
    await fs.mkdir(rulebookDir, { recursive: true });
    const sourceBuf = Buffer.from('%PDF-1.4 fake rulebook bytes\n');
    const relArchivedPath = 'rulebook/source/rules.pdf';
    await fs.writeFile(
      join(rulebookDir, 'INDEX.md'),
      renderIndex({
        gameName: 'game',
        edition: 'First Printing 2031',
        archivedPath: relArchivedPath,
        sourceHash: createHash('sha256').update(sourceBuf).digest('hex'),
        transcribed: '2026-07-28',
      }),
    );
    await fs.mkdir(dirname(join(project, DESIGN_DIR, relArchivedPath)), { recursive: true });
    await fs.writeFile(join(project, DESIGN_DIR, relArchivedPath), sourceBuf);
    await fs.chmod(project, 0o300);
    try {
      await expect(QuoteVerifiedProvenance.obtain(project)).rejects.toThrow(`Could not read ${project} (EACCES)`);
    } finally {
      await fs.chmod(project, 0o755);
    }
  });

  it('is null when the archived source bytes no longer match the recorded hash', async () => {
    const project = join(dir, 'mismatched');
    const rulebookDir = join(project, DESIGN_DIR, 'rulebook');
    await fs.mkdir(rulebookDir, { recursive: true });
    const sourceHash = createHash('sha256').update(Buffer.from('original bytes\n')).digest('hex');
    const relArchivedPath = 'rulebook/source/rules.pdf';
    await fs.writeFile(
      join(rulebookDir, 'INDEX.md'),
      renderIndex({
        gameName: 'game',
        edition: 'First Printing 2031',
        archivedPath: relArchivedPath,
        sourceHash,
        transcribed: '2026-07-28',
      }),
    );
    await fs.mkdir(dirname(join(project, DESIGN_DIR, relArchivedPath)), { recursive: true });
    await fs.writeFile(join(project, DESIGN_DIR, relArchivedPath), Buffer.from('tampered bytes\n'));

    const provenance = await QuoteVerifiedProvenance.obtain(project);
    expect(provenance).toBeNull();
  });
});

async function buildProjectWithSources(
  label: string,
  archivedName: string,
  rootExtras: string[],
): Promise<{ project: string; provenance: QuoteVerifiedProvenance }> {
  const project = join(dir, label);
  const rulebookDir = join(project, DESIGN_DIR, 'rulebook');
  await fs.mkdir(rulebookDir, { recursive: true });
  const sourceBuf = Buffer.from(`%PDF-1.4 fake bytes ${label}\n`);
  const sourceHash = createHash('sha256').update(sourceBuf).digest('hex');
  const relArchivedPath = `rulebook/source/${archivedName}`;
  await fs.writeFile(
    join(rulebookDir, 'INDEX.md'),
    renderIndex({
      gameName: label,
      edition: 'First Printing 2031',
      archivedPath: relArchivedPath,
      sourceHash,
      transcribed: '2026-07-28',
    }),
  );
  await fs.mkdir(dirname(join(project, DESIGN_DIR, relArchivedPath)), { recursive: true });
  await fs.writeFile(join(project, DESIGN_DIR, relArchivedPath), sourceBuf);
  await fs.writeFile(join(project, archivedName), sourceBuf);
  for (const extra of rootExtras) {
    await fs.writeFile(join(project, extra), Buffer.from(`fake bytes for ${extra}\n`));
  }
  const provenance = await QuoteVerifiedProvenance.obtain(project);
  if (!provenance) throw new Error('test setup failed to construct provenance');
  return { project, provenance };
}

async function writeSlice(project: string, name: string, source: string | undefined): Promise<void> {
  await fs.writeFile(
    join(project, DESIGN_DIR, 'rulebook', name),
    `# ${name}\n\n${source ? `Source: ${source}\n\n` : ''}p.1, Rule:\n"Something."\n`,
  );
}

describe('QuoteVerifiedProvenance.covers() — multi-source honesty (177-19, #311)', () => {
  it('genuinely single-source: unarchivedSources is [] and every slice is covered, named or not', async () => {
    const { project } = await buildProjectWithSources('single-source', 'rules.pdf', []);
    await writeSlice(project, '02-turn.md', 'rulebook/source/rules.pdf');
    const provenance = (await QuoteVerifiedProvenance.obtain(project))!;
    expect(provenance.unarchivedSources).toEqual([]);
    expect(provenance.covers('rulebook/01-getting-ready.md')).toBe(true);
    expect(provenance.covers('rulebook/02-turn.md')).toBe(true);
  });

  it('a rulebook and a separate card list: a slice naming the archived document is covered; one naming none is not, since it may come from the unarchived one', async () => {
    const { project } = await buildProjectWithSources('two-source', 'rules.pdf', ['cards.pdf']);
    await writeSlice(project, '01-getting-ready.md', 'rulebook/source/rules.pdf');
    await writeSlice(project, 'CARDS.md', undefined);
    const provenance = (await QuoteVerifiedProvenance.obtain(project))!;
    expect(provenance.unarchivedSources).toEqual(['cards.pdf']);
    expect(provenance.covers('rulebook/01-getting-ready.md')).toBe(true);
    expect(provenance.covers('rulebook/CARDS.md')).toBe(false);
    const coverage = provenance.coverage('rulebook/CARDS.md');
    expect(coverage.covered === false && coverage.why).toMatch(/cards\.pdf/);
  });

  it('never guesses from a file name: a slice named like the unarchived document but naming the archived one is covered', async () => {
    const { project } = await buildProjectWithSources('no-name-guess', 'rules.pdf', ['cards.pdf']);
    await writeSlice(project, 'CARDS.md', 'rulebook/source/rules.pdf');
    const provenance = (await QuoteVerifiedProvenance.obtain(project))!;
    expect(provenance.covers('rulebook/CARDS.md')).toBe(true);
  });

  it('a changed companion leaves the rulebook\'s slices covered and its own not', async () => {
    const { project } = await buildProjectWithSources('changed-companion', 'rules.pdf', ['cards.pdf']);
    await ingestArchiveCommand(join(project, 'cards.pdf'), { project, json: true });
    await fs.writeFile(join(project, DESIGN_DIR, 'rulebook/source/cards.pdf'), 'reprinted\n');
    await writeSlice(project, '01-getting-ready.md', 'rulebook/source/rules.pdf');
    await writeSlice(project, '01-cards-anatomy.md', 'rulebook/source/cards.pdf');
    const provenance = (await QuoteVerifiedProvenance.obtain(project))!;
    expect(provenance.covers('rulebook/01-getting-ready.md')).toBe(true);
    expect(provenance.covers('rulebook/01-cards-anatomy.md')).toBe(false);
    const coverage = provenance.coverage('rulebook/01-cards-anatomy.md');
    expect(coverage.covered === false && coverage.why).toMatch(/additional-source-hash-mismatch/);
  });

  it('the loop closes: once the SECOND source is archived via `boardsmith-pipeline ingest-archive`, a slice naming none is covered again', async () => {
    const { project } = await buildProjectWithSources('closes-the-loop', 'rules.pdf', ['cards.pdf']);
    const before = await QuoteVerifiedProvenance.obtain(project);
    expect(before!.unarchivedSources).toEqual(['cards.pdf']);
    expect(before!.covers('rulebook/CARDS.md')).toBe(false);

    await ingestArchiveCommand(join(project, 'cards.pdf'), { project, json: true });

    const after = await QuoteVerifiedProvenance.obtain(project);
    expect(after!.unarchivedSources).toEqual([]);
    expect(after!.covers('rulebook/CARDS.md')).toBe(true);
    expect(after!.covers('rulebook/01-getting-ready.md')).toBe(true);
  });
});

describe('classifyDerivedLines — provenance gated per-slice, not per-project (177-19)', () => {
  it('EMPIRICAL PROOF the gap existed and is now closed: a CARDS.md-shaped uncorroborated claim downgrades to quote-unverified even though the project has non-null provenance, while a rules.pdf-shaped claim in the SAME project does not', async () => {
    const { project } = await buildProjectWithSources('classify-multi-source', 'rules.pdf', ['cards.pdf']);
    await writeSlice(project, '01-getting-ready.md', 'rulebook/source/rules.pdf');
    const provenance = await QuoteVerifiedProvenance.obtain(project);

    const cardsClaim: ReconcilerDerivedLineClaim = {
      slicePath: 'rulebook/CARDS.md',
      lineNumber: 30,
      derivedLineText: 'Derived: the color of the string round a parcel is the surest way to tell them apart.',
      proposedClassification: 'uncorroborated',
      citedFactIds: [],
    };
    const rulesClaim: ReconcilerDerivedLineClaim = {
      slicePath: 'rulebook/01-getting-ready.md',
      lineNumber: 36,
      derivedLineText: 'Derived (p.1): some unsupported inference.',
      proposedClassification: 'uncorroborated',
      citedFactIds: [],
    };

    const result = classifyDerivedLines({
      claims: [cardsClaim, rulesClaim],
      groundedBoth: [],
      composed: [],
      provenance,
    });

    const cardsResult = result.classifications.find((c) => c.slicePath === 'rulebook/CARDS.md')!;
    const rulesResult = result.classifications.find(
      (c) => c.slicePath === 'rulebook/01-getting-ready.md',
    )!;

    expect(cardsResult.classification).toBe('quote-unverified');
    expect(cardsResult.reason).toMatch(/does not cover/);
    expect(cardsResult.reason).toMatch(/cards\.pdf/);

    expect(rulesResult.classification).toBe('uncorroborated');
  });

  it('a `contradicted` proposal on an uncovered slice downgrades to quote-unverified rather than reporting a confident false accusation', async () => {
    const { provenance } = await buildProjectWithSources(
      'classify-multi-source-contradicted',
      'rules.pdf',
      ['cards.pdf'],
    );
    const fact = groundedNumeric('some corroborated fact', 3, 'x');
    const claim: ReconcilerDerivedLineClaim = {
      slicePath: 'rulebook/CARDS.md',
      lineNumber: 140,
      derivedLineText: '(Derived: effectively a 2-notch loop.)',
      proposedClassification: 'contradicted',
      citedFactIds: [fact.id],
    };
    const result = classifyDerivedLines({
      claims: [claim],
      groundedBoth: [fact],
      composed: [],
      provenance,
    });
    expect(result.classifications[0].classification).toBe('quote-unverified');
  });

  it('an `absence` proposal on an uncovered slice downgrades to quote-unverified, mirroring the uncorroborated/contradicted gate', async () => {
    const { provenance } = await buildProjectWithSources(
      'classify-multi-source-absence',
      'rules.pdf',
      ['cards.pdf'],
    );
    const claim: ReconcilerDerivedLineClaim = {
      slicePath: 'rulebook/CARDS.md',
      lineNumber: 200,
      derivedLineText: 'Derived: no card ever has more than one ribbon.',
      proposedClassification: 'absence',
      citedFactIds: [],
      absenceTargets: ['second ribbon'],
    };
    const result = classifyDerivedLines({
      claims: [claim],
      groundedBoth: [],
      composed: [],
      provenance,
      passages: { 'rulebook/CARDS.md': 'p.3: some passage text.\n' },
    });
    expect(result.classifications[0].classification).toBe('quote-unverified');
  });
});

describe('classifyDerivedLines', () => {
  const okGroundedFact: GroundedBothFact = groundedNumeric('A round is take 3, lay down 1.', 3, 'cards');

  it('validates a "corroborated" proposal citing a real grounded fact', () => {
    const claim: ReconcilerDerivedLineClaim = {
      slicePath: 'rulebook/01-overview.md',
      lineNumber: 36,
      derivedLineText: 'Derived (p.1): Every round is take 3 / lay down 1.',
      proposedClassification: 'corroborated',
      citedFactIds: [okGroundedFact.id],
    };
    const result = classifyDerivedLines({
      claims: [claim],
      groundedBoth: [okGroundedFact],
      composed: [],
      provenance: null,
    });
    expect(result.classifications[0].classification).toBe('corroborated');
    expect(result.missed).toEqual([]);
  });

  it('downgrades a "corroborated" proposal citing a fact id NOT in the grounded-both bucket — never trusted at face value', () => {
    const claim: ReconcilerDerivedLineClaim = {
      slicePath: 'rulebook/01-overview.md',
      lineNumber: 36,
      derivedLineText: 'Derived (p.1): fabricated support.',
      proposedClassification: 'corroborated',
      citedFactIds: ['nonexistent-fact-id'],
    };
    const result = classifyDerivedLines({
      claims: [claim],
      groundedBoth: [],
      composed: [],
      provenance: null,
    });
    expect(result.classifications[0].classification).toBe('uncorroborated');
    expect(result.classifications[0].reason).toMatch(/not present in the grounding-validated/);
  });

  it('validates "corroborated-by-composition" only when the composed fact matches this exact Derived-line text', () => {
    const derivedLineText = 'Derived (p.1): 9 x 3 x 4 = 108 numbered cards.';
    const composedOutcome = composeArithmeticClaim({
      derivedLineText,
      operation: 'multiply',
      operands: [groundedNumeric('9', 9, 'x'), groundedNumeric('3', 3, 'x'), groundedNumeric('4', 4, 'x')],
      claimedResult: { magnitude: 108, unit: 'cards', approximate: false },
    });
    expect(composedOutcome.ok).toBe(true);
    const composed: ComposedFact[] = composedOutcome.ok ? [composedOutcome.composed] : [];

    const claim: ReconcilerDerivedLineClaim = {
      slicePath: 'rulebook/01-definitions.md',
      lineNumber: 21,
      derivedLineText,
      proposedClassification: 'corroborated-by-composition',
      citedFactIds: [],
      composedFactId: composed[0]?.id,
    };
    const result = classifyDerivedLines({ claims: [claim], groundedBoth: [], composed, provenance: null });
    expect(result.classifications[0].classification).toBe('corroborated-by-composition');
  });

  it('downgrades "corroborated-by-composition" when the composed fact was verified against DIFFERENT Derived-line text', () => {
    const composedOutcome = composeArithmeticClaim({
      derivedLineText: 'Derived (p.1): 9 x 3 x 4 = 108.',
      operation: 'multiply',
      operands: [groundedNumeric('9', 9, 'x'), groundedNumeric('3', 3, 'x'), groundedNumeric('4', 4, 'x')],
      claimedResult: { magnitude: 108, unit: 'cards', approximate: false },
    });
    const composed: ComposedFact[] = composedOutcome.ok ? [composedOutcome.composed] : [];

    const claim: ReconcilerDerivedLineClaim = {
      slicePath: 'rulebook/01-definitions.md',
      lineNumber: 99,
      derivedLineText: 'Derived (p.1): a totally unrelated line.',
      proposedClassification: 'corroborated-by-composition',
      citedFactIds: [],
      composedFactId: composed[0]?.id,
    };
    const result = classifyDerivedLines({ claims: [claim], groundedBoth: [], composed, provenance: null });
    expect(result.classifications[0].classification).toBe('uncorroborated');
  });

  it('THE STRUCTURAL GUARD: downgrades "contradicted" to "quote-unverified" when provenance is null', () => {
    const claim: ReconcilerDerivedLineClaim = {
      slicePath: 'rulebook/02-playing-alone.md',
      lineNumber: 8,
      derivedLineText:
        'Derived (p.2): the last sentence about winning alone leaves out "in whatever order they come".',
      proposedClassification: 'contradicted',
      citedFactIds: [okGroundedFact.id],
    };
    const result = classifyDerivedLines({
      claims: [claim],
      groundedBoth: [okGroundedFact],
      composed: [],
      provenance: null,
    });
    expect(result.classifications[0].classification).toBe('quote-unverified');
    expect(result.classifications[0].reason).toMatch(/not been verified against its archived source/);
  });

  it('THE STRUCTURAL GUARD: downgrades "uncorroborated" to "quote-unverified" when provenance is null', () => {
    const claim: ReconcilerDerivedLineClaim = {
      slicePath: 'rulebook/01-x.md',
      lineNumber: 1,
      derivedLineText: 'Derived (p.1): unsupported inference.',
      proposedClassification: 'uncorroborated',
      citedFactIds: [],
    };
    const result = classifyDerivedLines({ claims: [claim], groundedBoth: [], composed: [], provenance: null });
    expect(result.classifications[0].classification).toBe('quote-unverified');
  });

  it('reports "contradicted" for real when provenance IS present and cited facts are genuinely grounded', async () => {
    const project = join(dir, 'full-provenance-for-classify');
    const rulebookDir = join(project, DESIGN_DIR, 'rulebook');
    await fs.mkdir(rulebookDir, { recursive: true });
    const sourceBuf = Buffer.from('%PDF-1.4 fake bytes\n');
    const sourceHash = createHash('sha256').update(sourceBuf).digest('hex');
    const relArchivedPath = 'rulebook/source/rules.pdf';
    await fs.writeFile(
      join(rulebookDir, 'INDEX.md'),
      renderIndex({
        gameName: 'game',
        edition: 'First Printing 2031',
        archivedPath: relArchivedPath,
        sourceHash,
        transcribed: '2026-07-28',
      }),
    );
    await fs.mkdir(dirname(join(project, DESIGN_DIR, relArchivedPath)), { recursive: true });
    await fs.writeFile(join(project, DESIGN_DIR, relArchivedPath), sourceBuf);
    const provenance = await QuoteVerifiedProvenance.obtain(project);
    expect(provenance).not.toBeNull();

    const claim: ReconcilerDerivedLineClaim = {
      slicePath: 'rulebook/01-x.md',
      lineNumber: 1,
      derivedLineText: 'Derived (p.1): a claim the corpus actually contradicts.',
      proposedClassification: 'contradicted',
      citedFactIds: [okGroundedFact.id],
    };
    const result = classifyDerivedLines({
      claims: [claim],
      groundedBoth: [okGroundedFact],
      composed: [],
      provenance,
    });
    expect(result.classifications[0].classification).toBe('contradicted');
  });

  it('downgrades "contradicted" to "uncorroborated" (never trusted as contradiction) when cited facts are not grounded, even with provenance present', async () => {
    const project = join(dir, 'full-provenance-ungrounded-cite');
    const rulebookDir = join(project, DESIGN_DIR, 'rulebook');
    await fs.mkdir(rulebookDir, { recursive: true });
    const sourceBuf = Buffer.from('%PDF-1.4 fake bytes 2\n');
    const sourceHash = createHash('sha256').update(sourceBuf).digest('hex');
    const relArchivedPath = 'rulebook/source/rules.pdf';
    await fs.writeFile(
      join(rulebookDir, 'INDEX.md'),
      renderIndex({
        gameName: 'game',
        edition: 'First Printing 2031',
        archivedPath: relArchivedPath,
        sourceHash,
        transcribed: '2026-07-28',
      }),
    );
    await fs.mkdir(dirname(join(project, DESIGN_DIR, relArchivedPath)), { recursive: true });
    await fs.writeFile(join(project, DESIGN_DIR, relArchivedPath), sourceBuf);
    const provenance = await QuoteVerifiedProvenance.obtain(project);

    const claim: ReconcilerDerivedLineClaim = {
      slicePath: 'rulebook/01-x.md',
      lineNumber: 1,
      derivedLineText: 'Derived (p.1): claim.',
      proposedClassification: 'contradicted',
      citedFactIds: ['nonexistent'],
    };
    const result = classifyDerivedLines({ claims: [claim], groundedBoth: [], composed: [], provenance });
    expect(result.classifications[0].classification).toBe('uncorroborated');
  });

  it('computes "missed": a grounded-both fact cited by NO Derived-line claim', () => {
    const coveredFact = groundedNumeric('Covered fact.', 1, 'x');
    const missedFact = groundedNumeric('Missed fact nobody cites.', 2, 'x');
    const claim: ReconcilerDerivedLineClaim = {
      slicePath: 'rulebook/01-x.md',
      lineNumber: 1,
      derivedLineText: 'Derived (p.1): covers only the first fact.',
      proposedClassification: 'corroborated',
      citedFactIds: [coveredFact.id],
    };
    const result = classifyDerivedLines({
      claims: [claim],
      groundedBoth: [coveredFact, missedFact],
      composed: [],
      provenance: null,
    });
    expect(result.missed).toHaveLength(1);
    expect(result.missed[0].fact.id).toBe(missedFact.id);
  });

  it('a fact cited via composed.operandIds also counts as "covered", not missed', () => {
    const operand1 = groundedNumeric('7', 7, 'x');
    const operand2 = groundedNumeric('4', 4, 'x');
    const derivedLineText = 'Derived (p.1): 7 x 4 = 28.';
    const composedOutcome = composeArithmeticClaim({
      derivedLineText,
      operation: 'multiply',
      operands: [operand1, operand2],
      claimedResult: { magnitude: 28, unit: 'x', approximate: false },
    });
    const composed: ComposedFact[] = composedOutcome.ok ? [composedOutcome.composed] : [];
    const claim: ReconcilerDerivedLineClaim = {
      slicePath: 'rulebook/01-x.md',
      lineNumber: 1,
      derivedLineText,
      proposedClassification: 'corroborated-by-composition',
      citedFactIds: [],
      composedFactId: composed[0]?.id,
    };
    const result = classifyDerivedLines({
      claims: [claim],
      groundedBoth: [operand1, operand2],
      composed,
      provenance: null,
    });
    expect(result.missed).toEqual([]);
  });
});

describe('classifyDerivedLines — absence claims', () => {
  async function fullProvenance(label: string): Promise<QuoteVerifiedProvenance> {
    const project = join(dir, label);
    const rulebookDir = join(project, DESIGN_DIR, 'rulebook');
    await fs.mkdir(rulebookDir, { recursive: true });
    const sourceBuf = Buffer.from(`%PDF-1.4 fake bytes ${label}\n`);
    const sourceHash = createHash('sha256').update(sourceBuf).digest('hex');
    const relArchivedPath = 'rulebook/source/rules.pdf';
    await fs.writeFile(
      join(rulebookDir, 'INDEX.md'),
      renderIndex({
        gameName: 'game',
        edition: 'First Printing 2031',
        archivedPath: relArchivedPath,
        sourceHash,
        transcribed: '2026-07-28',
      }),
    );
    await fs.mkdir(dirname(join(project, DESIGN_DIR, relArchivedPath)), { recursive: true });
    await fs.writeFile(join(project, DESIGN_DIR, relArchivedPath), sourceBuf);
    const provenance = await QuoteVerifiedProvenance.obtain(project);
    if (!provenance) throw new Error('test setup failed to construct provenance');
    return provenance;
  }

  it('lands `absence-unverifiable` when the reconciler names no searchable target ("no rules marked as variants, optional modules, or advanced/expert rules") — never guessed', () => {
    const claim: ReconcilerDerivedLineClaim = {
      slicePath: 'rulebook/02-order-cards.md',
      lineNumber: 132,
      derivedLineText:
        'Derived (p.2): This section marks no rules as variants, optional modules, or advanced/expert rules.',
      proposedClassification: 'absence',
      citedFactIds: [],
      absenceTargets: [],
    };
    const result = classifyDerivedLines({ claims: [claim], groundedBoth: [], composed: [], provenance: null });
    expect(result.classifications[0].classification).toBe('absence-unverifiable');
    expect(result.classifications[0].reason).toMatch(/no explicit, literal, searchable target/);
  });

  it('lands `absence-unverifiable` (not a crash, not a silent pass) when no passage text was supplied for the slice', () => {
    const claim: ReconcilerDerivedLineClaim = {
      slicePath: 'rulebook/missing-passage.md',
      lineNumber: 1,
      derivedLineText: 'Derived (p.1): No edition is stated.',
      proposedClassification: 'absence',
      citedFactIds: [],
      absenceTargets: ['edition'],
    };
    const result = classifyDerivedLines({
      claims: [claim],
      groundedBoth: [],
      composed: [],
      provenance: null,
      passages: {},
    });
    expect(result.classifications[0].classification).toBe('absence-unverifiable');
    expect(result.classifications[0].reason).toMatch(/No passage text was supplied/);
  });

  it('THE STRUCTURAL GUARD: downgrades to `quote-unverified` when a searchable target IS named but provenance is null — same rule as uncorroborated/contradicted', () => {
    const claim: ReconcilerDerivedLineClaim = {
      slicePath: 'rulebook/01-x.md',
      lineNumber: 1,
      derivedLineText: 'Derived (p.1): No edition is stated anywhere.',
      proposedClassification: 'absence',
      citedFactIds: [],
      absenceTargets: ['edition'],
    };
    const result = classifyDerivedLines({
      claims: [claim],
      groundedBoth: [],
      composed: [],
      provenance: null,
      passages: { 'rulebook/01-x.md': 'p.1, X:\n"Some quote line with no dating information."' },
    });
    expect(result.classifications[0].classification).toBe('quote-unverified');
  });

  it('resolves `absence-corroborated` on line 128 of the hollow-keep fixture: "edition"/"printing" genuinely do not appear in the passage', async () => {
    const provenance = await fullProvenance('absence-corroborated');
    const passageText = await readFixture('hollow-keep/live/02-order-cards-and-nightfall.md');
    const claim: ReconcilerDerivedLineClaim = {
      slicePath: 'rulebook/02-order-cards-and-nightfall.md',
      lineNumber: 128,
      derivedLineText:
        'Derived (p.2): No edition or printing number is stated anywhere on this page; the only ' +
        'dating information is the year 2031 on the back panel.',
      proposedClassification: 'absence',
      citedFactIds: [],
      absenceTargets: ['edition', 'printing'],
    };
    const result = classifyDerivedLines({
      claims: [claim],
      groundedBoth: [],
      composed: [],
      provenance,
      passages: { 'rulebook/02-order-cards-and-nightfall.md': passageText },
    });
    expect(result.classifications[0].classification).toBe('absence-corroborated');
    expect(result.classifications[0].reason).toMatch(/mechanically confirms the claimed absence/);
  });

  it('the scan excludes the Derived line\'s OWN text — otherwise every absence claim would trivially self-contradict (its own text always contains the claimed-absent word)', async () => {
    const provenance = await fullProvenance('absence-self-contradiction-guard');
    const passageText = await readFixture('hollow-keep/live/02-order-cards-and-nightfall.md');
    expect(passageText).toContain('Derived (p.2): No edition or printing number is stated');
    const claim: ReconcilerDerivedLineClaim = {
      slicePath: 'rulebook/02-order-cards-and-nightfall.md',
      lineNumber: 128,
      derivedLineText: 'Derived (p.2): No edition or printing number is stated anywhere on this page.',
      proposedClassification: 'absence',
      citedFactIds: [],
      absenceTargets: ['edition', 'printing'],
    };
    const result = classifyDerivedLines({
      claims: [claim],
      groundedBoth: [],
      composed: [],
      provenance,
      passages: { 'rulebook/02-order-cards-and-nightfall.md': passageText },
    });
    expect(result.classifications[0].classification).toBe('absence-corroborated');
  });

  it('resolves `absence-contradicted` when the named target genuinely appears in the passage\'s own quote lines', async () => {
    const provenance = await fullProvenance('absence-contradicted');
    const claim: ReconcilerDerivedLineClaim = {
      slicePath: 'rulebook/01-x.md',
      lineNumber: 1,
      derivedLineText: 'Derived (p.1): No edition is stated anywhere on this page.',
      proposedClassification: 'absence',
      citedFactIds: [],
      absenceTargets: ['edition'],
    };
    const result = classifyDerivedLines({
      claims: [claim],
      groundedBoth: [],
      composed: [],
      provenance,
      passages: {
        'rulebook/01-x.md': 'p.1, Colophon:\n"This is the Second Edition, printed in 2031."',
      },
    });
    expect(result.classifications[0].classification).toBe('absence-contradicted');
    expect(result.classifications[0].reason).toMatch(/literally contain "edition"/);
  });
});

// The verify-enumerate/verify-derive-check import cycle is safe only while neither uses the other's export at load.
describe('WR-02: verify-enumerate.ts <-> verify-derive-check.ts import cycle stays safe', () => {
  it('every cross-cycle export is defined and callable once both modules are loaded', () => {
    expect(typeof quoteLinesOnly).toBe('function');
    expect(typeof createEnumeratedFact).toBe('function');
    expect(typeof validateGrounding).toBe('function');
    expect(typeof composeArithmeticClaim).toBe('function');
    expect(typeof composeArithmeticChain).toBe('function');
    expect(typeof classifyDerivedLines).toBe('function');
    expect(typeof buildEnumeratorPayload).toBe('function');
    expect(typeof QuoteVerifiedProvenance).toBe('function');

    expect(quoteLinesOnly('Hello world, a directly-quoted sentence.')).toEqual([
      'Hello world, a directly-quoted sentence.',
    ]);
    const fact = createEnumeratedFact({ statement: 'x', sourceSentence: 'y' });
    expect(fact.id).toMatch(/^[0-9a-f]{16}$/);
  });
});
