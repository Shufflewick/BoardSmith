import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  FINDING_KINDS,
  fencedSectionBody,
  findHeadingIndex,
  extractSection,
  parseBuildManifest,
  parseInterpretationClaims,
  parseSupersededClaims,
  extractVerifiedCommitHash,
  parseRulings,
  resolveManifestPath,
} from './build-manifest.js';

// Links the files this check reads, so `vitest run --changed` runs it when only one changes; nothing loads (#1504).
import.meta.glob(['/src/cli/**/*.ts', '!**/*.test.ts']);

/**
 * `build-manifest.ts` is Phase 172's "one parser, one authority" module (172-CONTEXT.md decision
 * 1): the Build Manifest is the claim-numbering authority for CHECK-03 and the file list for
 * CHECK-05, so both checks share exactly one parse of it. Every heading these parsers read is a
 * heading name that legitimately appears in prose elsewhere in a real CHUNK.md — the same defect
 * class `f73153a3` fixed once already — so `findHeadingIndex` is the ONLY heading-location
 * primitive this module exports, and every other parser here is built on it.
 */

describe('FINDING_KINDS', () => {
  it('is the locked nine-member enum, frozen', () => {
    expect(FINDING_KINDS).toEqual([
      'claim-untested',
      'ruling-untested',
      'test-unlinked',
      'unassociated-test',
      'ambiguous-claim-ref',
      'unresolved-claim-ref',
      'manifest-file-missing',
      'chunk-code-drifted',
      'drift-unknown',
    ]);
    expect(Object.isFrozen(FINDING_KINDS)).toBe(true);
  });
});

describe('fencedSectionBody', () => {
  const B = '<!-- b -->';
  const E = '<!-- e -->';
  const body = (text: string) => {
    const at = fencedSectionBody(text, '## Signed', B, E);
    return typeof at === 'string' ? at : text.slice(at.start, at.end);
  };

  it('finds the body between the fences after the heading, ignoring fences before it', () => {
    expect(body(`${B}old${E}\n## Signed\n${B}new${E}\n`)).toBe('new');
  });

  it('tells a missing section from a section whose fences are missing or reversed', () => {
    expect(body(`prose naming ## Signed\n${B}x${E}`)).toBe('absent');
    expect(body(`## Signed\n${B}x\n`)).toBe('unfenced');
    expect(body(`## Signed\n${E}x${B}\n`)).toBe('unfenced');
  });
});

describe('findHeadingIndex / extractSection', () => {
  it('resolves the REAL section, not a prose mention of the heading text (f73153a3 defect class)', () => {
    const proseLine = '## Build Manifest';
    const filler = Array.from({ length: 150 }, (_, i) => `filler line ${i}`).join('\n');
    const text = `<!-- see "${proseLine}" below -->\n${filler}\n\n## Build Manifest\n\nreal body\n`;
    const idx = findHeadingIndex(text, '## Build Manifest');
    // The real heading is the ONE at line start; the prose mention is mid-line inside a comment.
    const expectedIdx = text.indexOf('## Build Manifest\n\nreal body');
    expect(idx).toBe(expectedIdx);
    expect(extractSection(text, '## Build Manifest')).toBe('\nreal body\n');
  });

  it('never matches a heading name appearing mid-line', () => {
    const text = 'This chunk mentions ## Build Manifest inside a sentence, not at line start.\n';
    expect(findHeadingIndex(text, '## Build Manifest')).toBe(-1);
    expect(extractSection(text, '## Build Manifest')).toBeUndefined();
  });

  it('section body ends at the next `^## ` line, not the next `^### ` line', () => {
    const text = [
      '## Interpretation',
      '',
      '22. **Claim A**',
      '',
      '### Corrections from Redteam Round 1',
      '',
      '29. **Claim B**',
      '',
      '## Build Manifest',
      '',
      'unrelated',
      '',
    ].join('\n');
    const body = extractSection(text, '## Interpretation');
    expect(body).toContain('22. **Claim A**');
    expect(body).toContain('### Corrections from Redteam Round 1');
    expect(body).toContain('29. **Claim B**');
    expect(body).not.toContain('unrelated');
  });

  it('skips a heading line inside an HTML comment, and a commented heading does not end a section (#1784)', () => {
    const text = [
      '<!-- an example section:',
      '## Interpretation',
      '1. hidden claim',
      '-->',
      '',
      '## Interpretation',
      '',
      '1. visible claim',
      '<!--',
      '## Build Manifest',
      '-->',
      '2. second visible claim',
      '',
      '## Build Manifest',
      '',
    ].join('\n');
    expect(findHeadingIndex(text, '## Interpretation')).toBe(text.indexOf('## Interpretation\n\n1. visible'));
    const body = extractSection(text, '## Interpretation');
    expect(body).toContain('1. visible claim');
    expect(body).toContain('2. second visible claim');
    expect(body).not.toContain('hidden claim');
  });

  it('reads `<!--` in a code span, and a heading in a code fence, as code (#1784)', () => {
    const text = [
      '## Interpretation',
      '',
      '1. the note goes in a `<!--` comment',
      '',
      '```md',
      '## Build Manifest',
      '```',
      '',
      '## Build Manifest',
      '',
      'real body',
      '',
      '<!-- end -->',
      '',
    ].join('\n');
    expect(findHeadingIndex(text, '## Build Manifest')).toBe(text.indexOf('## Build Manifest\n\nreal body'));
    expect(extractSection(text, '## Interpretation')).not.toContain('real body');
  });

  it('absent heading returns -1 / undefined, never a partial body', () => {
    const text = '## Something Else\n\nbody\n';
    expect(findHeadingIndex(text, '## Build Manifest')).toBe(-1);
    expect(extractSection(text, '## Build Manifest')).toBeUndefined();
  });
});

describe('parseBuildManifest', () => {
  function tableChunk(rows: string): string {
    return [
      '## Build Manifest',
      '',
      '| File | Status |',
      '|---|---|',
      rows,
      '',
      '## Playtest Test Script',
      '',
      'unrelated',
      '',
    ].join('\n');
  }

  it('extracts multiple paths from a single comma-joined first cell', () => {
    const chunk = tableChunk(
      '| tests/game.test.ts, tests/block.test.ts, tests/punch.test.ts, tests/rest.test.ts, tests/a11y.test.ts | written |',
    );
    const parsed = parseBuildManifest(chunk);
    expect(parsed.tabular).toBe(true);
    expect(parsed.entries.map((e) => e.path)).toEqual([
      'tests/game.test.ts',
      'tests/block.test.ts',
      'tests/punch.test.ts',
      'tests/rest.test.ts',
      'tests/a11y.test.ts',
    ]);
  });

  it('only extracts paths from the first cell, never the prose second cell', () => {
    const chunk = tableChunk('| src/rules/game.ts | see src/rules/other.ts for context |');
    const parsed = parseBuildManifest(chunk);
    expect(parsed.entries.map((e) => e.path)).toEqual(['src/rules/game.ts']);
  });

  it('survives an inline annotation in the first cell', () => {
    const chunk = tableChunk('| src/rules/game.ts (edit) | edited |');
    const parsed = parseBuildManifest(chunk);
    expect(parsed.entries.map((e) => e.path)).toEqual(['src/rules/game.ts']);
  });

  it('reads a path with non-ASCII letters whole (#1113)', () => {
    const chunk = tableChunk('| règles/a.ts, `règles/b.ts` | written |');
    expect(parseBuildManifest(chunk).entries.map((e) => e.path)).toEqual(['règles/a.ts', 'règles/b.ts']);
  });

  // 'è' is the decomposed form some macOS tools write; git names the file 'règles'.
  it.each(['règles/a.ts', '`règles/a.ts`'])(
    'refuses the decomposed accent in %s rather than miss the file git names (#1117)',
    (cell) => {
      const chunk = tableChunk(`| ${cell} | written |`);
      expect(() => parseBuildManifest(chunk)).toThrow(
        `Build Manifest row 1: the File cell "${cell}" has "règles/a.ts", whose accented letters are written in decomposed form, so it never matches the file name git reports. Retype the path with composed letters (one character per accented letter, like \`règles/a.ts\`).`,
      );
    },
  );

  it('reads a backticked path whole, spaces and symbols included (#1116)', () => {
    const chunk = tableChunk('| `my file.ts`, `@scope/x.ts` (edit), `~x.ts` | written |');
    expect(parseBuildManifest(chunk).entries.map((e) => e.path)).toEqual(['my file.ts', '@scope/x.ts', '~x.ts']);
  });

  it('does not refuse prose about a path: notes are not checked, and a backticked `.name` is not a path', () => {
    // Real cell shapes from the reference games' manifests.
    const chunk = tableChunk(
      [
        '| src/rules/elements.ts (Sector.gossip, Almanac.gossipVenues/gossipUses) | written |',
        '| `src/rules/hunt.ts` — `.narration` on each result | written |',
      ].join('\n'),
    );
    expect(() => parseBuildManifest(chunk)).not.toThrow();
  });

  it('neither checks nor reads a note, backticks in it included (#1116)', () => {
    const chunk = tableChunk(
      [
        '| `src/a.ts` (adds `Foo.bar` and a helper in utils.ts), `src/b.ts` | written |',
        '| `src/c.ts` (see `b.ts`, then my notes.ts) — and `d.ts:12` | written |',
      ].join('\n'),
    );
    expect(parseBuildManifest(chunk).entries.map((e) => e.path)).toEqual(['src/a.ts', 'src/b.ts', 'src/c.ts']);
  });

  it('trims a backticked path', () => {
    const chunk = tableChunk('| ` my file.ts ` | written |');
    expect(parseBuildManifest(chunk).entries.map((e) => e.path)).toEqual(['my file.ts']);
  });

  it.each(['b.ts:12', 'src/ui/**', 'docs/FR-013-...'])(
    'refuses the backticked non-path `%s` without telling the author to add backticks (#1116)',
    (span) => {
      const chunk = tableChunk(`| \`${span}\` | written |`);
      expect(() => parseBuildManifest(chunk)).toThrow(
        span.includes('*')
          ? `Build Manifest row 1: the File cell "\`${span}\`" has "${span}", a pattern. Patterns are not expanded: list each file in its own backticks.`
          : `Build Manifest row 1: the File cell "\`${span}\`" has "${span}", which is not a file path (a path ends in a name and an extension, like \`src/rules/game.ts\`). Put notes about a file in brackets or after a dash.`,
      );
    },
  );

  it.each([
    ['`tests/auctions-*.test.ts`', 'tests/auctions-*.test.ts'],
    ['`src/[ab].ts`', 'src/[ab].ts'],
    ['`src/a?.ts`', 'src/a?.ts'],
    ['tests/auctions-*.test.ts', 'tests/auctions-*.test.ts'],
    ['src/ui/{a.ts, b.vue}', 'src/ui/{a.ts'],
    ['src/rules/{flow,actions,rounding}.ts', 'src/rules/{flow'],
    ['src/*.ts', 'src/*.ts'],
    ['*.test.ts', '*.test.ts'],
    ['src/rules/*', 'src/rules/*'],
    ['src/a.t?', 'src/a.t?'],
  ])('refuses the pattern in "%s": patterns are not expanded (#1116)', (cell, fragment) => {
    const chunk = tableChunk(`| ${cell} | written |`);
    expect(() => parseBuildManifest(chunk)).toThrow(
      `Build Manifest row 1: the File cell "${cell}" has "${fragment}", a pattern. Patterns are not expanded: list each file in its own backticks.`,
    );
  });

  it.each(['src/a.ts updates arr[0]', 'src/a.ts per [spec][1]', '**src/a.ts**', '[src/a.ts]', '{src/a.ts}'])(
    'reads "%s" as src/a.ts: brackets and emphasis around a word, or in a word that is no path, are not a pattern (#1540)',
    (cell) => {
      const chunk = tableChunk(`| ${cell} | written |`);
      expect(parseBuildManifest(chunk).entries.map((e) => e.path)).toEqual(['src/a.ts']);
    },
  );

  it('records a zero-path row in pathlessRowIndexes and produces no entry', () => {
    const chunk = tableChunk('| (no files) | n/a |');
    const parsed = parseBuildManifest(chunk);
    expect(parsed.entries).toEqual([]);
    expect(parsed.pathlessRowIndexes).toEqual([1]);
  });

  it('a bulleted prose Build Manifest returns tabular: false with zero entries', () => {
    const chunk = [
      '## Build Manifest',
      '',
      '- wrote src/bot/opponent.ts',
      '- wrote tests/bot.test.ts',
      '',
      '## Playtest Test Script',
      '',
    ].join('\n');
    const parsed = parseBuildManifest(chunk);
    expect(parsed.tabular).toBe(false);
    expect(parsed.entries).toEqual([]);
  });

  it('a table whose body is legitimately empty returns tabular: true with zero entries', () => {
    const chunk = [
      '## Build Manifest',
      '',
      '| File | Status |',
      '|---|---|',
      '',
      '## Playtest Test Script',
      '',
    ].join('\n');
    const parsed = parseBuildManifest(chunk);
    expect(parsed.tabular).toBe(true);
    expect(parsed.entries).toEqual([]);
    expect(parsed.pathlessRowIndexes).toEqual([]);
  });

  it('authoring is true for NEW/written, false for editing verbs, and editing wins if both present', () => {
    const chunk = tableChunk(
      [
        '| tests/discard.test.ts | NEW (test step) |',
        '| tests/other.test.ts | written |',
        '| src/rules/game.ts | edited (test step, Decision 55) |',
        '| src/rules/block.ts | extended |',
        '| src/rules/punch.ts | rewritten |',
        '| src/rules/rest.ts | tightened |',
        '| src/rules/mixed.ts | edited, then NEW again |',
      ].join('\n'),
    );
    const parsed = parseBuildManifest(chunk);
    const byPath = Object.fromEntries(parsed.entries.map((e) => [e.path, e.authoring]));
    expect(byPath['tests/discard.test.ts']).toBe(true);
    expect(byPath['tests/other.test.ts']).toBe(true);
    expect(byPath['src/rules/game.ts']).toBe(false);
    expect(byPath['src/rules/block.ts']).toBe(false);
    expect(byPath['src/rules/punch.ts']).toBe(false);
    expect(byPath['src/rules/rest.ts']).toBe(false);
    expect(byPath['src/rules/mixed.ts']).toBe(false); // editing verb wins
  });

  it('authoring reads the LEADING verb only — an authoring word later in prose does not authorize', () => {
    // Found by 172-PROOF.md's hand-walk of the resolution ladder. `/\b(new|written)\b/` matched
    // anywhere in the status prose, so a row whose leading verb is an editing verb OUTSIDE the
    // known list ("updated", "touched") but whose prose happens to say "new" or "written" was
    // classified as authoring. That is the dangerous direction: rung 3 of the decision-3 ladder
    // narrows TO the authoring chunk, so a false authoring silently attributes a claim citation
    // to a chunk that merely touched the file.
    const chunk = tableChunk(
      [
        '| tests/a.test.ts | updated — new coverage added for claim 3 |',
        '| tests/b.test.ts | touched — depends on the new helper written in game.ts |',
        '| tests/c.test.ts | edited — new assertions written for claim 3 |',
        '| tests/d.test.ts | NEW (test step) — net-new coverage |',
        '| tests/e.test.ts | written — added breakGuard() |',
        // The shape that actually fired on live data (seven/game-end-trigger): a leading
        // `unchanged` whose prose mentions a hypothetical test that "would go green" if written.
        '| tests/f.test.ts | unchanged — deliberately; any test written for it would go green |',
      ].join('\n'),
    );
    const byPath = Object.fromEntries(
      parseBuildManifest(chunk).entries.map((e) => [e.path, e.authoring]),
    );
    expect(byPath['tests/a.test.ts']).toBe(false);
    expect(byPath['tests/b.test.ts']).toBe(false);
    expect(byPath['tests/c.test.ts']).toBe(false);
    // The real leading-verb shapes must keep working.
    expect(byPath['tests/d.test.ts']).toBe(true);
    expect(byPath['tests/e.test.ts']).toBe(true);
    expect(byPath['tests/f.test.ts']).toBe(false);
  });

  it('authoring sees through markdown emphasis on the leading verb', () => {
    // Bolded leading verbs are real in live manifest data (`**repair…` appears 12 times across the
    // reference games), so an exact-match token test silently loses precision on `**written**`.
    // Failing safe (non-authoring leaves a citation ambiguous rather than misattributed) is the
    // right direction to be wrong in, but the emphasis is presentation, not meaning.
    const chunk = tableChunk(
      [
        '| tests/a.test.ts | **written** — added breakGuard() |',
        '| tests/b.test.ts | *NEW* (test step) — net-new coverage |',
        '| tests/c.test.ts | `written` — backticked |',
        '| tests/d.test.ts | **edited** — still not authoring |',
        '| tests/e.test.ts | **repair** — a real live shape, not an authoring verb |',
      ].join('\n'),
    );
    const byPath = Object.fromEntries(
      parseBuildManifest(chunk).entries.map((e) => [e.path, e.authoring]),
    );
    expect(byPath['tests/a.test.ts']).toBe(true);
    expect(byPath['tests/b.test.ts']).toBe(true);
    expect(byPath['tests/c.test.ts']).toBe(true);
    expect(byPath['tests/d.test.ts']).toBe(false);
    expect(byPath['tests/e.test.ts']).toBe(false);
  });
});

describe('parseInterpretationClaims', () => {
  it('scopes strictly to ## Interpretation and ignores a numbered list in another section', () => {
    const chunk = [
      '## Interpretation',
      '',
      '1. **Claim one**',
      '2. **Claim two**',
      '',
      '## Playtest Test Script',
      '',
      '6. **Regression check**',
      '',
      '## Build Manifest',
      '',
    ].join('\n');
    expect(parseInterpretationClaims(chunk)).toEqual([1, 2]);
  });

  it('preserves non-contiguous starts verbatim, never normalising to 1..max', () => {
    const chunk = [
      '## Interpretation',
      '',
      '20. **Claim twenty**',
      '21. **Claim twenty-one**',
      '',
      '## Build Manifest',
      '',
    ].join('\n');
    expect(parseInterpretationClaims(chunk)).toEqual([20, 21]);
  });

  it('counts a plain numbered claim, the shape the CHUNK template writes, not only a bolded one (#290)', () => {
    const chunk = [
      '## Interpretation',
      '',
      '1. The auction house is one of the twelve amenity types — cites rulebook/04.md',
      '   continued on a second line.',
      '2. **The market is global.**',
      '1. <!-- claim text --> — cites <!-- rulebook section / RULINGS.md entry -->',
      '',
      '## Build Manifest',
      '',
    ].join('\n');
    expect(parseInterpretationClaims(chunk)).toEqual([1, 2]);
    // The template's unfilled placeholder is not a claim.
    expect(
      parseInterpretationClaims('## Interpretation\n\n1. <!-- claim text --> — cites <!-- x -->\n'),
    ).toEqual([]);
  });

  it("does not count the current template's bold placeholder, or a numbered line inside a comment (#402)", () => {
    const chunk = [
      '## Interpretation',
      '<!-- An example of the format:',
      '3. **Ties go against combatant 1.**',
      '-->',
      '',
      '1. **<!-- claim text -->**',
      '   > <!-- the exact source text -->',
      '   Source: <!-- <file> §"<heading>" -->',
      '',
    ].join('\n');
    expect(parseInterpretationClaims(chunk)).toEqual([]);
  });

  it('returns [] when there is no Interpretation section', () => {
    const chunk = '## Build Manifest\n\n| File | Status |\n|---|---|\n';
    expect(parseInterpretationClaims(chunk)).toEqual([]);
  });

  it('de-duplicates and returns ascending order', () => {
    const chunk = ['## Interpretation', '', '5. **A**', '3. **B**', '5. **A again**', ''].join(
      '\n',
    );
    expect(parseInterpretationClaims(chunk)).toEqual([3, 5]);
  });
});

describe('parseSupersededClaims', () => {
  it('reads the claims a later claim supersedes, in either wording investigate and redteam use (#290)', () => {
    const chunk = [
      '## Interpretation',
      '',
      '7. [superseded by claim 12 — do not review] the old text',
      '8. The market is global.',
      '12. **Supersedes claim 7 per redteam objection** — the corrected text',
      '13. Supersedes claims 3 and 5, restating both.',
      "14. **Supersedes claim 8's closing sentence**, which was wrong; claim 8 otherwise stands.",
      '15. SUPERSEDES CLAIM 9 ON THE GEM COUNT only.',
      '16. Supersedes claim 10 in full.',
      '17. **A lost step goes nowhere. Supersedes claim 11 entirely.**',
      '18. SUPERSEDES CLAIM 2 WHOLESALE — the corrected flow.',
      '19. Supersedes claim 4 — corrected: only the count changes.',
      '<!-- 20. Supersedes claim 8 in full, inside a comment, is not part of the section. -->',
      '',
      '## Playtest Test Script',
      '',
      '1. Supersedes claim 8 in prose outside the section does not count.',
      '',
    ].join('\n');
    expect(parseSupersededClaims(chunk)).toEqual([2, 3, 5, 7, 10, 11]);
  });
});

describe('extractVerifiedCommitHash', () => {
  function hashChunk(body: string): string {
    return `## Verified Commit Hash\n\n${body}\n\n## Verified Against\n\nunrelated\n`;
  }

  it('bare 7-char hash on its own line', () => {
    expect(extractVerifiedCommitHash(hashChunk('abc1234'))).toBe('abc1234');
  });

  it('backtick-wrapped 7-char hash with trailing prose', () => {
    expect(extractVerifiedCommitHash(hashChunk('`abc1234` (verified 2026-07-28)'))).toBe(
      'abc1234',
    );
  });

  it('bare 40-char SHA', () => {
    const sha = 'a'.repeat(40);
    expect(extractVerifiedCommitHash(hashChunk(sha))).toBe(sha);
  });

  it('backtick-wrapped 40-char SHA', () => {
    const sha = 'b'.repeat(40);
    expect(extractVerifiedCommitHash(hashChunk(`\`${sha}\``))).toBe(sha);
  });

  it('prose-prefixed hash — two sentences precede "Verified commit: `hash`"', () => {
    const body =
      'This chunk touched several files across two sessions. ' +
      'The second session finished the work.\n\n' +
      'Verified commit: `fbc573f` on the feature branch.';
    expect(extractVerifiedCommitHash(hashChunk(body))).toBe('fbc573f');
  });

  it('returns the FIRST hash when a section contains two', () => {
    const body = 'Bisect anchor: `1111111`. A later note also mentions `2222222` in passing.';
    expect(extractVerifiedCommitHash(hashChunk(body))).toBe('1111111');
  });

  it('returns undefined when the section is absent', () => {
    expect(extractVerifiedCommitHash('## Build Manifest\n\nno hash section here\n')).toBeUndefined();
  });

  it('returns undefined when the section has no hex token', () => {
    expect(extractVerifiedCommitHash(hashChunk('not recorded yet'))).toBeUndefined();
  });

  it('does not take a hex run in prose, such as a date, for the hash (#846)', () => {
    expect(extractVerifiedCommitHash(hashChunk('Not recorded; build ran 20251015.'))).toBeUndefined();
  });

  it('takes a bare hash at the start of a line that prose follows (#846)', () => {
    expect(extractVerifiedCommitHash(hashChunk('d34714c — the build stamp; later `abc1234` noted'))).toBe('d34714c');
  });

  it("takes the hash written into the template's comment slot (#846)", () => {
    expect(extractVerifiedCommitHash(hashChunk('<!-- d505944c -->'))).toBe('d505944c');
  });

  it('skips prose hex runs and takes the hash written in backticks after them (#846)', () => {
    expect(extractVerifiedCommitHash(hashChunk('Ran on 20251015, verified `abc1234`.'))).toBe('abc1234');
  });
});

describe('parseRulings', () => {
  function rulingsFixture(): string {
    return [
      '# Rulings',
      '',
      '### Ruling 3',
      '',
      'Decision: the card is face down.',
      '⚠ RATIONALE SUPERSEDED BY RULING 9',
      '',
      '### Ruling 9',
      '',
      'Decision: the card is face up after the errata.',
      '',
      '### Ruling 14',
      '',
      'Decision: the card is shaped like a diamond.',
      '',
      '### Ruling 21',
      '',
      "Decision: supersedes Ruling 14's card-shaped presentation with a square token.",
      '',
      '### Ruling 22',
      '',
      'Decision: Supersedes the RATIONALE of Ruling 3, not its outcome.',
      '',
      '### Ruling 23',
      '',
      'Decision: UPHOLDS Ruling 23... wait, references itself for the fixture; also RESOLVES OQ-1.',
      '',
      '### Ruling 24',
      '',
      'Decision: reconciles Ruling 24 with Ruling 1, and extends Rulings 21/22.',
      '',
      '### Ruling 25',
      '',
      'Decision: overrides DECISIONS.md Decision 23.',
      '',
    ].join('\n');
  }

  it('reads a provisional ruling (### Ruling @slug.n) as its own entry, and its supersession (#436)', () => {
    const text = [
      '### Ruling 3',
      '- Decision: old.',
      '',
      '### Ruling @ranged-units.1',
      '- Decision: new. Supersedes Ruling 3.',
      '',
    ].join('\n');
    const parsed = parseRulings(text);
    expect(parsed.map((r) => r.id)).toEqual(['3', '@ranged-units.1']);
    expect(parsed[0].body).toBe('- Decision: old.\n\n');
    expect(parsed[0].supersededBy).toBe('@ranged-units.1');
  });

  it('parses every ### Ruling N entry, line-anchored, body to the next ### line', () => {
    const parsed = parseRulings(rulingsFixture());
    expect(parsed.map((r) => r.id)).toEqual(['3', '9', '14', '21', '22', '23', '24', '25']);
  });

  it('"supersedes Ruling M" on entry N sets supersededBy: N on ruling M', () => {
    const parsed = parseRulings(rulingsFixture());
    const ruling14 = parsed.find((r) => r.id === '14')!;
    expect(ruling14.supersededBy).toBe('21');
  });

  it('reversed direction: "SUPERSEDED BY RULING M" sitting on entry N sets supersededBy: M on N', () => {
    const parsed = parseRulings(rulingsFixture());
    const ruling3 = parsed.find((r) => r.id === '3')!;
    expect(ruling3.supersededBy).toBe('9');
  });

  it('a supersede verb whose object is a sub-part (RATIONALE) goes to unparsedSupersession, not a resolved chain', () => {
    const parsed = parseRulings(rulingsFixture());
    const ruling22 = parsed.find((r) => r.id === '22')!;
    expect(ruling22.supersededBy).toBeUndefined();
    expect(ruling22.unparsedSupersession.length).toBeGreaterThan(0);
    expect(ruling22.unparsedSupersession[0]).toMatch(/Supersedes the RATIONALE of Ruling 3/);
  });

  it('non-supersession cross-reference verbs never set supersededBy and never appear in unparsedSupersession', () => {
    const parsed = parseRulings(rulingsFixture());
    for (const id of ['23', '24', '25']) {
      const r = parsed.find((rr) => rr.id === id)!;
      expect(r.supersededBy).toBeUndefined();
      expect(r.unparsedSupersession).toEqual([]);
    }
  });

  it('a supersede verb with no resolvable ruling number goes to unparsedSupersession verbatim', () => {
    const text = [
      '### Ruling 1',
      '',
      'Decision: this ruling supersedes an earlier unwritten house rule, no number given.',
      '',
    ].join('\n');
    const parsed = parseRulings(text);
    const ruling1 = parsed.find((r) => r.id === '1')!;
    expect(ruling1.supersededBy).toBeUndefined();
    expect(ruling1.unparsedSupersession.length).toBe(1);
  });

  // 176-CONTEXT.md decision 18: parseRulings is widened ADDITIVELY with per-ruling body text,
  // populated from the SAME `body` local the supersession scan already computes — never a second
  // slice of rulingsText, never a second heading regex.
  it('exposes a body string per ruling containing its Decision/Citation/Rationale lines', () => {
    const text = [
      '### Ruling 1',
      '',
      'Decision: the card is face down.',
      'Citation interpreted or overridden: n/a — the rulebook is entirely silent on this.',
      'Rationale: designer ruling at ingest, grounded in the box contents.',
      '',
    ].join('\n');
    const parsed = parseRulings(text);
    expect(parsed[0].body).toContain('Decision: the card is face down.');
    expect(parsed[0].body).toContain(
      'Citation interpreted or overridden: n/a — the rulebook is entirely silent on this.',
    );
    expect(parsed[0].body).toContain('Rationale: designer ruling at ingest');
  });

  it('a ruling with a reversed-direction SUPERSEDED BY marker still exposes that sentence in body', () => {
    // seven's Ruling 3, quoted verbatim from 176-PATTERNS.md.
    const text = [
      '### Ruling 3',
      '',
      '- Decision: Mess exhaustion is treated as unreachable — no reshuffle rule is implemented, ' +
        'and no code path may handle an empty mess by silently degrading.',
      '- Citation interpreted or overridden: n/a — the rulebook is entirely silent on the mess ' +
        'running out.',
      '- Rationale: Designer ruling at ingest, grounded in arithmetic: the deck is 119 cards ' +
        '(112 numbered + 7 bonus) and the maximum possible draw is 7 players x 10 cards = 70. The ' +
        'mess cannot empty. Per the no-fallbacks rule this is asserted as an invariant with a ' +
        'test, NOT defended with a fallback branch that would mask a real bug if the invariant ' +
        'were ever violated.',
      '- **⚠ RATIONALE SUPERSEDED BY RULING 9 (the DECISION stands; the ARITHMETIC behind it was ' +
        'false).** The "7 players x 10 cards = 70" figure counts only the cards players KEEP. ' +
        'See Ruling 9 for the corrected arithmetic and the real margin.',
      '',
      '### Ruling 9',
      '',
      '- Decision: the corrected arithmetic stands.',
      '',
    ].join('\n');
    const parsed = parseRulings(text);
    const ruling3 = parsed.find((r) => r.id === '3')!;
    expect(ruling3.supersededBy).toBe('9');
    expect(ruling3.body).toContain('RATIONALE SUPERSEDED BY RULING 9');
    expect(ruling3.body).toContain('Mess exhaustion is treated as unreachable');
  });

  it('the last ruling in the file has a body that runs to end-of-file, past its final Rationale line', () => {
    const text = [
      '### Ruling 1',
      '',
      'Decision: first ruling.',
      '',
      '### Ruling 2',
      '',
      'Decision: second ruling.',
      'Rationale: the final line of the file, with trailing prose after it.',
      'This sentence comes after the final Rationale: line and must still be in body.',
      '',
    ].join('\n');
    const parsed = parseRulings(text);
    const ruling1 = parsed.find((r) => r.id === '1')!;
    const ruling2 = parsed.find((r) => r.id === '2')!;
    // Ruling 1's body stops before Ruling 2's heading — proves body termination is per-entry.
    expect(ruling1.body).not.toContain('second ruling');
    expect(ruling2.body).toContain('Rationale: the final line of the file');
    expect(ruling2.body).toContain('This sentence comes after the final Rationale: line');
  });

  it('declares no ### Ruling (\\d+) heading regex of its own anywhere under src/cli/ (#293)', () => {
    // Every ledger's entry headings are read by ONE kind-generic parser, parseLedgerEntries
    // (lib/ledger-entries.ts); parseRulings and ledger-check both call it. A literal Ruling
    // heading regex anywhere else is a second parser that can disagree with it.
    // Strips /** ... */ block comments and // line comments before counting, so a *comment*
    // mentioning the pattern in prose (as this very file, verify-impact.ts, and 176-PATTERNS.md
    // do) is never mistaken for a second competing regex literal.
    function stripComments(source: string): string {
      return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    }
    function walk(dir: string): string[] {
      const out: string[] = [];
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          out.push(...walk(full));
        } else if (entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) {
          out.push(full);
        }
      }
      return out;
    }
    const cliRoot = join(__dirname, '..');
    const files = walk(cliRoot);
    expect(files.length).toBeGreaterThan(0);
    let regexDeclarationCount = 0;
    for (const file of files) {
      const stripped = stripComments(readFileSync(file, 'utf-8'));
      const matches = stripped.match(/###\s*Ruling\s*\(\\d\+\)/g) ?? [];
      regexDeclarationCount += matches.length;
    }
    expect(regexDeclarationCount).toBe(0);
  });
});

describe('resolveManifestPath', () => {
  // Shared by trace-check and drift-check. It lived in both as byte-identical copies until the
  // 172 code review flagged it — a security guard is the last thing that should be free to drift.
  const project = '/tmp/proj';

  it('resolves an ordinary manifest path inside the project', () => {
    expect(resolveManifestPath(project, 'src/rules/game.ts')).toBe('/tmp/proj/src/rules/game.ts');
  });

  it('resolves a path that only LOOKS like an escape but stays inside', () => {
    expect(resolveManifestPath(project, 'src/../tests/a.test.ts')).toBe('/tmp/proj/tests/a.test.ts');
  });

  it('rejects a traversal that escapes the project root', () => {
    // A path that climbs out of design/ is read from design/ (#409), so it takes one more `..`.
    expect(resolveManifestPath(project, '../../etc/passwd')).toBe('escapes');
    expect(resolveManifestPath(project, '../..')).toBe('escapes');
  });

  it('reads a path that climbs out of design/ from design/, as every reader of a design record does (#409)', () => {
    expect(resolveManifestPath(project, '../src/rules/game.ts')).toBe('/tmp/proj/src/rules/game.ts');
  });

  it('resolves a manifest row naming a design ledger into design/, not the project root', () => {
    // Real manifests list `DECISIONS.md` beside `src/rules/game.ts`. Ledgers live in `design/`
    // (issue #6), so resolving one against the project root reports every such row as deleted.
    expect(resolveManifestPath(project, 'DECISIONS.md')).toBe('/tmp/proj/design/DECISIONS.md');
    expect(resolveManifestPath(project, 'RULINGS.md')).toBe('/tmp/proj/design/RULINGS.md');
    expect(resolveManifestPath(project, 'chunks/jab/CHUNK.md')).toBe(
      '/tmp/proj/design/chunks/jab/CHUNK.md',
    );
    expect(resolveManifestPath(project, 'rulebook/01-x.md')).toBe(
      '/tmp/proj/design/rulebook/01-x.md',
    );
    // Source paths are unaffected — they are project-relative.
    expect(resolveManifestPath(project, 'src/rules/game.ts')).toBe('/tmp/proj/src/rules/game.ts');
  });

  it('rejects a traversal out of design/ just as it does one out of the project root', () => {
    expect(resolveManifestPath(project, 'rulebook/../../../etc/passwd')).toBe('escapes');
  });

  it('rejects an absolute path outside the project', () => {
    expect(resolveManifestPath(project, '/etc/passwd')).toBe('escapes');
  });

  it('does not treat a sibling directory with a shared prefix as inside', () => {
    // `/tmp/proj-evil` shares the `/tmp/proj` prefix — a naive startsWith check would admit it.
    expect(resolveManifestPath(project, '../../proj-evil/secrets.ts')).toBe('escapes');
  });
});
