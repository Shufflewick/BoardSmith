// Every read() is inside its it(), so a missing file fails one assertion, not the whole collection.
import { describe, it, expect } from 'vitest';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  RULES_STALE_MARKER,
  REPAIR_GATE_DISPOSITIONS,
} from '../../commands/verify-impact.js';
import { skillMarkdown } from '../skill-markdown.test-helper.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

function read(relativePath: string): string {
  return skillMarkdown(`bs/${relativePath}`);
}

const STALE_MARKER = 'stale — re-derive before build';

const WAIVED_STATUS = 'verified (user-waived)';

const REFERENCED_PATHS = [
  'state-machine.md',
  'templates/SKETCH.template.md',
  'templates/CHUNK.template.md',
  'templates/ASSETS.template.md',
] as const;

const REFERENCED_SECTIONS = [
  '## Consistency Check (every bs- entry point, before proceeding)',
  '## Status Enum (exact)',
  '## Session Lock',
  '## Rules Staleness Marker',
] as const;

const REFERENCED_SECTIONS_INSERT = [
  '## Write Order',
  '## Consistency Check (every bs- entry point, before proceeding)',
  '## Status Enum (exact)',
  '## Session Lock',
] as const;

describe('STAT-01 — check-status.md read-only status reader', () => {
  it('check-status.md exists and is full, non-thin-pointer content', () => {
    const checkStatus = read('check-status.md');
    expect(checkStatus.length).toBeGreaterThan(2500);
  });

  it('enumerates report item 1: chunks done/remaining', () => {
    const checkStatus = read('check-status.md');
    expect(checkStatus).toMatch(/done|remaining/i);
    expect(checkStatus).toMatch(/chunks? (done|remaining)/i);
  });

  it('enumerates report item 2: current chunk + step', () => {
    const checkStatus = read('check-status.md');
    expect(checkStatus).toMatch(/current chunk/i);
    expect(checkStatus).toMatch(/current step|first unchecked/i);
  });

  it('item 2 carves out a stale current chunk, reporting re-derivation not a step (WR-04)', () => {
    const checkStatus = read('check-status.md');
    expect(checkStatus).toContain(STALE_MARKER);
    expect(checkStatus).toContain('stale — needs re-derivation');
    expect(checkStatus).toMatch(/do NOT report a step/i);
  });

  it('enumerates report item 3: outstanding playtest feedback', () => {
    const checkStatus = read('check-status.md');
    expect(checkStatus).toMatch(/outstanding.*(playtest|feedback)/i);
    expect(checkStatus).toMatch(/Revision Rounds/);
  });

  it('enumerates report item 4: waived verifications + proposed batch playtest', () => {
    const checkStatus = read('check-status.md');
    expect(checkStatus).toContain(WAIVED_STATUS);
    expect(checkStatus).toMatch(/batch playtest/i);
  });

  it('enumerates report item 5: asset debts referencing ASSETS.md', () => {
    const checkStatus = read('check-status.md');
    expect(checkStatus).toMatch(/asset debts?/i);
    expect(checkStatus).toMatch(/ASSETS\.md/);
  });

  it('enumerates report item 6: ideas backlog size', () => {
    const checkStatus = read('check-status.md');
    expect(checkStatus).toMatch(/ideas backlog/i);
  });

  it('enumerates report item 7: the exact next command', () => {
    const checkStatus = read('check-status.md');
    expect(checkStatus).toMatch(/next command/i);
    expect(checkStatus).toMatch(/\/bs-build-chunk|\/bs-insert-chunk|\/bs-ingest-rules/);
  });

  it('is read-only — never instructs or performs any state mutation', () => {
    const checkStatus = read('check-status.md');
    expect(checkStatus).not.toMatch(/write .*SKETCH|edit .*CHUNK|mutate|bump .*version/i);
    expect(checkStatus).toMatch(/read-only|no writes|never (mutate|write)/i);
  });

  it('cites each REFERENCED_SECTIONS heading by exact string', () => {
    const checkStatus = read('check-status.md');
    for (const heading of REFERENCED_SECTIONS) {
      const bareHeading = heading.replace(/^##\s*/, '');
      expect(checkStatus).toContain(bareHeading);
    }
  });

  it('every cited REFERENCED_SECTIONS heading actually exists in state-machine.md', () => {
    const stateMachine = read('state-machine.md');
    for (const heading of REFERENCED_SECTIONS) {
      expect(stateMachine).toContain(heading);
    }
  });

  it('references each REFERENCED_PATHS entry and every path exists (no dangling pointers)', () => {
    const checkStatus = read('check-status.md');
    for (const path of REFERENCED_PATHS) {
      expect(checkStatus).toContain(path);
      expect(existsSync(join(__dirname, path))).toBe(true);
    }
  });

  it('check-status.md itself exists on disk (drift-guard for the existence checks above)', () => {
    expect(existsSync(join(__dirname, 'check-status.md'))).toBe(true);
  });
});

describe('PROV-03 — check-status.md item 8: verification provenance and drift', () => {
  it('enumerates report item 8: verification provenance and drift', () => {
    const checkStatus = read('check-status.md');
    expect(checkStatus).toMatch(/\*\*8\.\s+Verification provenance and drift\.\*\*/);
  });

  it('runs `boardsmith-pipeline chunk-provenance-status --json` and formats it, never computes', () => {
    const checkStatus = read('check-status.md');
    expect(checkStatus).toContain('boardsmith-pipeline chunk-provenance-status --json');
    expect(checkStatus).toMatch(/FORMAT its output|do not compute/i);
  });

  it('describes `unknown` as distinct from `code-conformance-only`, never reported as it', () => {
    const checkStatus = read('check-status.md');
    const item8 = checkStatus.slice(
      checkStatus.indexOf('**8. Verification provenance and drift.**'),
    );
    expect(item8).toMatch(/`unknown`/);
    expect(item8).toMatch(/not the same as `code-conformance-only`/i);
  });

  it('names `verifiedWithoutProvenance` and its own heading', () => {
    const checkStatus = read('check-status.md');
    expect(checkStatus).toContain('verifiedWithoutProvenance');
  });

  it('the count sentences say "twelve items", never an earlier count', () => {
    const checkStatus = read('check-status.md');
    expect(checkStatus).not.toMatch(/seven items/i);
    expect(checkStatus).not.toMatch(/eight items/i);
    expect(checkStatus).not.toMatch(/nine items/i);
    expect(checkStatus).not.toMatch(/eleven items/i);
    const matches = checkStatus.match(/twelve items/gi) ?? [];
    expect(matches.length).toBeGreaterThanOrEqual(2);
  });

  it('item 12 runs `boardsmith-pipeline ledger-check` and reports its findings rather than re-deriving them (#293)', () => {
    const checkStatus = read('check-status.md');
    const item12 = checkStatus.slice(checkStatus.indexOf('**12. Ledger integrity.**'));
    expect(checkStatus).toContain('**12. Ledger integrity.**');
    expect(item12).toContain('boardsmith-pipeline ledger-check --json');
    expect(item12).toMatch(/read-only/);
  });
});

describe('decision 19 — item 9 reports rules staleness', () => {
  it('enumerates report item 9: rules staleness and the repair gate', () => {
    const checkStatus = read('check-status.md');
    expect(checkStatus).toMatch(/^\*\*9\. /m);
  });

  it('runs `boardsmith-pipeline verify-impact-status --json` and formats it, never computes', () => {
    const checkStatus = read('check-status.md');
    expect(checkStatus).toContain('boardsmith-pipeline verify-impact-status --json');
  });

  it('names the uncapped staleFraction, staleSlugs, dispositionCounts, and contradictionsPending fields', () => {
    const checkStatus = read('check-status.md');
    expect(checkStatus).toContain('staleFraction');
    expect(checkStatus).toContain('staleSlugs');
    expect(checkStatus).toContain('dispositionCounts');
    expect(checkStatus).toContain('contradictionsPending');
  });

  it('contains every REPAIR_GATE_DISPOSITIONS member — never a re-typed list', () => {
    const checkStatus = read('check-status.md');
    for (const disposition of REPAIR_GATE_DISPOSITIONS) {
      expect(checkStatus).toContain(disposition);
    }
  });

  it('contains RULES_STALE_MARKER\'s exact string', () => {
    const checkStatus = read('check-status.md');
    expect(checkStatus).toContain(RULES_STALE_MARKER);
  });

  it('separately still contains STALE_MARKER\'s exact string (the two are distinct)', () => {
    const checkStatus = read('check-status.md');
    expect(checkStatus).toContain(STALE_MARKER);
  });

  it('never describes RULES_STALE_MARKER and STALE_MARKER as the same thing on one line', () => {
    const checkStatus = read('check-status.md');
    for (const line of checkStatus.split('\n')) {
      if (line.includes(RULES_STALE_MARKER)) {
        expect(line).not.toContain(STALE_MARKER);
      }
    }
  });
});

describe('Session Lock released-value rule (180-01 finding 2)', () => {
  function classifySessionLockValue(raw: string): 'released' | 'lock' {
    let value = raw.trim();
    if (value.startsWith('(') && value.endsWith(')')) {
      value = value.slice(1, -1);
    }
    const boundary = value.search(/[\s—]/);
    const leadingToken = boundary === -1 ? value : value.slice(0, boundary);
    return leadingToken === 'none' ? 'released' : 'lock';
  }

  it('the rule and its four worked examples are stated verbatim in state-machine.md', () => {
    const stateMachine = read('state-machine.md');
    expect(stateMachine).toContain('180-01 finding 2');
    expect(stateMachine).toContain(
      'A lock VALUE — the text after\n  `Session Lock: ` — classifies as RELEASED',
    );
    expect(stateMachine).toContain('LEADING TOKEN');
    expect(stateMachine).toContain(
      'An ASCII hyphen (`-`) is NOT a token boundary',
    );
    expect(stateMachine).toContain('`Session Lock: none` → leading token `none` → **RELEASED**');
    expect(stateMachine).toContain(
      '`Session Lock: (none — final-acceptance closed 2026-07-20; sketch complete except\n' +
        '    bot-opponent, deferred on BSR-12)`',
    );
    expect(stateMachine).toContain(
      '`Session Lock: "movement @ session-f3a1 — locked at\n    2026-07-31T14:22:00Z"` → leading token `movement` → **LOCK**',
    );
    expect(stateMachine).toContain(
      '`Session Lock: "none-the-wiser @ session-ghost — locked at 2026-07-31T00:00:00Z"`',
    );
  });

  it('bare "none" classifies as RELEASED', () => {
    expect(classifySessionLockValue('none')).toBe('released');
  });

  it("seven's real cleanly-closed value (verbatim) classifies as RELEASED despite having no parseable lock grammar", () => {
    const seven =
      '(none — final-acceptance closed 2026-07-20; sketch complete except bot-opponent, deferred on BSR-12)';
    expect(classifySessionLockValue(seven)).toBe('released');
  });

  it('a real lock line in the documented grammar classifies as LOCK', () => {
    const realLock = '"movement @ session-f3a1 — locked at 2026-07-31T14:22:00Z"';
    expect(classifySessionLockValue(realLock)).toBe('lock');
  });

  it('an adversarial none-ish value MUST still classify as a lock, never released', () => {
    const adversarial = '"none-the-wiser @ session-ghost — locked at 2026-07-31T00:00:00Z"';
    expect(classifySessionLockValue(adversarial)).toBe('lock');
  });
});

describe('SKILLAUTO-08 — ledgers surfaced for close reconciliation', () => {
  it('item 4 (waived verifications) is framed as the waived-chunk ledger close reconciliation reads', () => {
    const checkStatus = read('check-status.md');
    const item4 = checkStatus.slice(
      checkStatus.indexOf('**4. Waived verifications.**'),
      checkStatus.indexOf('**5. Outstanding asset debts.**'),
    );
    expect(item4).toMatch(/waived-chunk ledger/i);
    expect(item4).toMatch(/build\/close\.md/);
    expect(item4).toMatch(/SKILLAUTO-08/);
  });

  it('item 5 (outstanding asset debts) is framed as the asset-debt ledger close reconciliation reads', () => {
    const checkStatus = read('check-status.md');
    const item5 = checkStatus.slice(
      checkStatus.indexOf('**5. Outstanding asset debts.**'),
      checkStatus.indexOf('**6. Ideas backlog size.**'),
    );
    expect(item5).toMatch(/asset-debt ledger/i);
    expect(item5).toMatch(/build\/close\.md/);
    expect(item5).toMatch(/SKILLAUTO-08/);
  });

  it('both ledger cross-references cite close.md\'s reconciliation step, never re-deriving the scan logic', () => {
    const checkStatus = read('check-status.md');
    expect(checkStatus).toMatch(/cited by name, never re-derived/i);
  });
});

describe('STAT-02 — insert-chunk.md sketch editor', () => {
  it('insert-chunk.md exists and is full, non-thin-pointer content', () => {
    const insertChunk = read('insert-chunk.md');
    expect(insertChunk.length).toBeGreaterThan(2500);
  });

  it('enumerates op (a): dependency-order re-validation', () => {
    const insertChunk = read('insert-chunk.md');
    expect(insertChunk).toMatch(/dependency-order re-validation|dependency order/i);
  });

  it('enumerates op (b): closed-chunk citation-overlap diff', () => {
    const insertChunk = read('insert-chunk.md');
    expect(insertChunk).toMatch(/citation-overlap diff|citation overlap/i);
  });

  it('enumerates op (c): stale-marking', () => {
    const insertChunk = read('insert-chunk.md');
    expect(insertChunk).toMatch(/stale-marking|stale.marking/i);
  });

  it('enumerates op (d): version-stamp bump', () => {
    const insertChunk = read('insert-chunk.md');
    expect(insertChunk).toMatch(/version-stamp bump|version stamp/i);
  });

  it('pins STALE_MARKER byte-exact as the CHUNK.md Status value it sets', () => {
    const insertChunk = read('insert-chunk.md');
    expect(insertChunk).toContain(STALE_MARKER);
  });

  it('documents the version-stamp bump citing SKETCH.template.md\'s field AND ## Write Order', () => {
    const insertChunk = read('insert-chunk.md');
    expect(insertChunk).toContain('Sketch Version:');
    expect(insertChunk).toContain('## Write Order');
  });

  it('does NOT cite a nonexistent state-machine "Sketch Version" heading', () => {
    const insertChunk = read('insert-chunk.md');
    expect(insertChunk).not.toMatch(/state-machine\.md[^\n]*"?Sketch Version"?/);
  });

  it('op (b) scans BOTH ## Interpretation and ## Newly Discovered Citations', () => {
    const insertChunk = read('insert-chunk.md');
    expect(insertChunk).toContain('## Interpretation');
    expect(insertChunk).toContain('## Newly Discovered Citations');
  });

  it('enumerates op (e): the ## Ordered Chunk List edit, folded into the SKETCH.md write (WR-01)', () => {
    const insertChunk = read('insert-chunk.md');
    expect(insertChunk).toMatch(/\(e\)\s+Ordered Chunk List edit/i);
    expect(insertChunk).toContain('## Ordered Chunk List');
    expect(insertChunk).toMatch(/same\s+`?SKETCH\.md`?\s+write/i);
  });

  it('presents the list edit (e) before the version bump (d), matching write order (WR-02)', () => {
    const insertChunk = read('insert-chunk.md');
    const listEditIdx = insertChunk.indexOf('(e) Ordered Chunk List edit');
    const versionBumpIdx = insertChunk.indexOf('(d) Version-stamp bump');
    expect(listEditIdx).toBeGreaterThan(-1);
    expect(versionBumpIdx).toBeGreaterThan(-1);
    expect(listEditIdx).toBeLessThan(versionBumpIdx);
  });

  it('remove is described as a reshape type of op (e), with no dangling heading ref (WR-03)', () => {
    const insertChunk = read('insert-chunk.md');
    expect(insertChunk).not.toMatch(/see the heading below/i);
    expect(insertChunk).toMatch(/`remove` is one of the four reshape types operation \(e\) performs/);
  });

  it('documents write order CHUNK.md-first-then-SKETCH.md', () => {
    const insertChunk = read('insert-chunk.md');
    expect(insertChunk).toMatch(/CHUNK\.md/);
    expect(insertChunk).toMatch(/SKETCH\.md/);
    expect(insertChunk).toContain('## Write Order');
  });

  it('guards the ## Mandated Chunks invariants surviving a reshape (OQ2)', () => {
    const insertChunk = read('insert-chunk.md');
    expect(insertChunk).toContain('## Mandated Chunks');
    expect(insertChunk).toMatch(/first.chunk|core event loop/i);
    expect(insertChunk).toMatch(/game.end/i);
    expect(insertChunk).toMatch(/final.acceptance/i);
  });

  it('mandated-chunks guard blocks DELETION, not just reordering (CR-01)', () => {
    const insertChunk = read('insert-chunk.md');
    expect(insertChunk).toMatch(/reject\s+any\s+remove\s+targeting\s+it/i);
    expect(insertChunk).toMatch(/must\s+remain\s+present/i);
    expect(insertChunk).toMatch(/explicitly\s+replaces\s+it/i);
    expect(insertChunk).toMatch(/never\s+(as\s+)?a\s+silent\s+drop/i);
  });

  it('Step 0 resolves a LIVE (non-stale) session lock, not just a stale one (WR-05)', () => {
    const insertChunk = read('insert-chunk.md');
    expect(insertChunk).toMatch(/live[\s(-]*(non-?stale)?[\s)]*lock/i);
    expect(insertChunk).toMatch(/warn/i);
    expect(insertChunk).toMatch(/clobber/i);
    expect(insertChunk).toContain('## Session Lock');
  });

  it('live-lock guard fires on ANY live lock, not only one naming a reshaped chunk (WR-01)', () => {
    const insertChunk = read('insert-chunk.md');
    expect(insertChunk).toMatch(/names ANY chunk/);
    expect(insertChunk).toMatch(/NOT limited to/i);
    expect(insertChunk).toMatch(/(entire|whole)[^\n]*Ordered Chunk List/i);
  });

  it('cites each REFERENCED_SECTIONS_INSERT heading by exact string', () => {
    const insertChunk = read('insert-chunk.md');
    for (const heading of REFERENCED_SECTIONS_INSERT) {
      const bareHeading = heading.replace(/^##\s*/, '');
      expect(insertChunk).toContain(bareHeading);
    }
  });

  it('every cited REFERENCED_SECTIONS_INSERT heading actually exists in state-machine.md', () => {
    const stateMachine = read('state-machine.md');
    for (const heading of REFERENCED_SECTIONS_INSERT) {
      expect(stateMachine).toContain(heading);
    }
  });

  it('references each REFERENCED_PATHS entry and every path exists (no dangling pointers)', () => {
    const insertChunk = read('insert-chunk.md');
    for (const path of REFERENCED_PATHS) {
      expect(insertChunk).toContain(path);
      expect(existsSync(join(__dirname, path))).toBe(true);
    }
  });
});

describe('STAT-02 — build-chunk.md forward-ref retirement', () => {
  it('no longer contains "until it lands" stopgap phrasing', () => {
    const buildChunk = read('build-chunk.md');
    expect(buildChunk).not.toMatch(/until it lands/);
  });

  it('leaks no internal planning-phase reference (any dangling "Phase 147") (WR-02)', () => {
    const buildChunk = read('build-chunk.md');
    expect(buildChunk).not.toMatch(/Phase 147/);
  });

  it('routes both intents to the now-live skills', () => {
    const buildChunk = read('build-chunk.md');
    expect(buildChunk).toContain('/bs-check-status');
    expect(buildChunk).toContain('/bs-insert-chunk');
  });
});

describe('STAT-02 — both skills exist', () => {
  it('check-status.md exists on disk', () => {
    expect(existsSync(join(__dirname, 'check-status.md'))).toBe(true);
  });

  it('insert-chunk.md exists on disk', () => {
    expect(existsSync(join(__dirname, 'insert-chunk.md'))).toBe(true);
  });
});
