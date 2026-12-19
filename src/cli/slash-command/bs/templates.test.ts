import { describe, it, expect } from 'vitest';
import { writeFileSync, mkdirSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  VERIFIED_AGAINST_HEADING,
  VERIFIED_AGAINST_BEGIN,
  VERIFIED_AGAINST_END,
} from '../../commands/chunk-provenance.js';
import {
  RULES_STALENESS_HEADING,
  RULES_STALENESS_BEGIN,
  RULES_STALENESS_END,
  RULES_STALENESS_EMPTY,
  RULES_STALE_MARKER,
  RULES_STALENESS_CLEAR,
  SKETCH_RULES_STALENESS_GRAMMAR,
} from '../../commands/verify-impact.js';
import {
  checkNumberedLedger,
  checkFilingStatus,
  checkRunLog,
  ledgerCheck,
} from '../../commands/ledger-check.js';
import { CHUNK_HEADINGS, chunkStructureProblems } from '../../commands/chunk-structure.js';
import { ingestGapsCommand } from '../../commands/ingest-archive.js';
import { designRulebookDir } from '../../lib/project-paths.js';
import { tempTree } from '../../../testing/temp-tree.test-helper.js';
import { flat, skillMarkdown } from '../skill-markdown.test-helper.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

function read(relativePath: string): string {
  return skillMarkdown(`bs/${relativePath}`);
}

const STATUS_ENUM_VALUES = [
  'proposed',
  'approved',
  'built',
  'verified',
  'verified (user-waived)',
] as const;

const STALE_MARKER = 'stale — re-derive before build';

const SKETCH_LEVEL_MARKER = 'Status: proposed (sketch-level — no CHUNK.md yet)';

const DERIVED_POINTER_GRAMMAR = 'Status (derived from chunks/<slug>/CHUNK.md):';

const STATE_MACHINE_ENUM_LINE = STATUS_ENUM_VALUES.map((v) => `\`${v}\``).join(' | ');

const TEMPLATE_ENUM_LINE = [...STATUS_ENUM_VALUES, STALE_MARKER].join(' | ');

const ASSETS_HEADER_ROW = '| needed-by-chunk | requested | received | placeholder-in-use | file path |';

const LOCK_CLOCK_READ = 'date -u +%Y-%m-%dT%H:%M:%SZ';

const LOCK_SESSION_ID_MARKER = '@ <session-id>';

const LOCK_RELEASED_VALUE = 'Session Lock: none';

function actualHeadings(content: string): string[] {
  return content.split('\n').filter((line) => line.startsWith('## '));
}

function parseContractBlock(content: string): string {
  const match = content.match(/<!-- PARSE CONTRACT:[\s\S]*?-->/);
  expect(match, 'file must declare a PARSE CONTRACT comment').not.toBeNull();
  return match![0];
}

describe('TMPL-03 — authority & write order', () => {
  const stateMachine = read('state-machine.md');

  it('states CHUNK.md owns its status and wins on contradiction', () => {
    expect(stateMachine).toContain('CHUNK.md owns its chunk\'s status');
    expect(stateMachine).toContain('On contradiction, CHUNK.md wins');
  });

  it('states SKETCH.md holds only the ordered list and derived pointers', () => {
    expect(stateMachine).toContain('SKETCH.md holds only the ordered chunk list and derived pointers');
  });

  it('states write order is always CHUNK.md first, then SKETCH.md second', () => {
    expect(stateMachine).toContain('Write order is always CHUNK.md first, then SKETCH.md second');
  });
});

describe('parse contract', () => {
  const stateMachine = read('state-machine.md');

  it('states a parse failure means stop and ask, never guess', () => {
    expect(stateMachine).toContain(
      'the session STOPS and asks the user. It never guesses the intended state.'
    );
  });

  it('defines the status-line grammar as `Status: <enum-value>`', () => {
    expect(stateMachine).toContain('Status: <enum-value>');
  });
});

describe('TMPL-01/02/03 — shared enum & step-name invariants', () => {
  const stateMachine = read('state-machine.md');

  it('contains the exact full-ceremony step-name list', () => {
    expect(stateMachine).toContain(
      'investigate, redteam, ask, spec, build, test, audit, repair, playtest, revise, close'
    );
  });

  it('contains the exact light-path step-name list', () => {
    expect(stateMachine).toContain('build, test, playtest');
  });

  it('contains the exact status-enum line, verbatim and in order', () => {
    expect(stateMachine).toContain(STATE_MACHINE_ENUM_LINE);
  });

  it('contains the exact CHUNK-level stale marker (em-dash, not hyphen)', () => {
    expect(stateMachine).toContain('stale — re-derive before build');
    expect(stateMachine).not.toContain('stale - re-derive before build');
  });
});

describe('TMPL-01 — exact step names & status enum', () => {
  const chunkTemplate = read('templates/CHUNK.template.md');
  const sketchTemplate = read('templates/SKETCH.template.md');

  it('CHUNK.template.md contains the exact status-enum value list, verbatim and in order', () => {
    expect(chunkTemplate).toContain(TEMPLATE_ENUM_LINE);
  });

  it('SKETCH.template.md derived-status pointer lists the same exact enum values', () => {
    expect(sketchTemplate).toContain(TEMPLATE_ENUM_LINE);
  });

  it('SKETCH.template.md carries the machine anchors and markers the skills depend on', () => {
    expect(sketchTemplate).toContain('Sketch Version:');
    expect(sketchTemplate).toContain('Session Lock:');
    expect(sketchTemplate).toContain(STALE_MARKER);
    expect(sketchTemplate).not.toContain('stale - re-derive before build');
    expect(sketchTemplate).toContain(SKETCH_LEVEL_MARKER);
  });

  it('CHUNK.template.md contains the exact full-ceremony step-name list', () => {
    expect(chunkTemplate).toContain(
      'investigate, redteam, ask, spec, build, test, audit, repair, playtest, revise, close'
    );
  });

  it('CHUNK.template.md contains the exact light-path step-name list', () => {
    expect(chunkTemplate).toContain('build, test, playtest');
  });

  it('SKETCH.template.md contains the `ui:` tag values', () => {
    expect(sketchTemplate).toMatch(/none *\| *touches *\| *major/);
  });

  it('SKETCH.template.md contains the "Variants (deferred)" heading', () => {
    expect(sketchTemplate).toContain('Variants (deferred)');
  });
});

describe('SKILLDEF-01 — session lock: clock-read + session identity + release', () => {
  const sketchTemplate = read('templates/SKETCH.template.md');
  const stateMachine = read('state-machine.md');

  it('SKETCH.template.md names the exact clock-read command as the only sanctioned timestamp source', () => {
    expect(sketchTemplate).toContain(LOCK_CLOCK_READ);
  });

  it('state-machine.md Session Lock spec names the exact clock-read command', () => {
    expect(stateMachine).toContain(LOCK_CLOCK_READ);
  });

  it('SKETCH.template.md lock grammar carries a session/chunk identity field', () => {
    expect(sketchTemplate).toContain(LOCK_SESSION_ID_MARKER);
  });

  it('state-machine.md Session Lock section documents release-to-none on clean close', () => {
    expect(stateMachine).toContain(LOCK_RELEASED_VALUE);
    expect(stateMachine).toMatch(/same-day session that resumes a\s+DIFFERENT next chunk/i);
  });

  it('SKETCH.template.md keeps `none` as the released/no-lock alternative', () => {
    expect(sketchTemplate).toMatch(/none \| "<slug> @ <session-id>/);
  });
});

describe('TMPL-03 — CHUNK/SKETCH ↔ state-machine consistency', () => {
  const chunkTemplate = read('templates/CHUNK.template.md');
  const sketchTemplate = read('templates/SKETCH.template.md');
  const stateMachine = read('state-machine.md');

  it('CHUNK.template.md and state-machine.md list the identical exact step-name string', () => {
    const stepNames = 'investigate, redteam, ask, spec, build, test, audit, repair, playtest, revise, close';
    expect(chunkTemplate).toContain(stepNames);
    expect(stateMachine).toContain(stepNames);
  });

  it('CHUNK.template.md and SKETCH.template.md both carry an authority pointer to state-machine.md', () => {
    expect(chunkTemplate).toContain('state-machine.md');
    expect(sketchTemplate).toContain('state-machine.md');
  });

  it('sketch-level marker is byte-identical in state-machine.md and SKETCH.template.md', () => {
    expect(stateMachine).toContain(SKETCH_LEVEL_MARKER);
    expect(sketchTemplate).toContain(SKETCH_LEVEL_MARKER);
    expect(stateMachine).not.toContain('(sketch-level - no CHUNK.md yet)');
    expect(sketchTemplate).not.toContain('(sketch-level - no CHUNK.md yet)');
  });

  it('derived-pointer grammar is byte-identical in state-machine.md and SKETCH.template.md', () => {
    expect(stateMachine).toContain(DERIVED_POINTER_GRAMMAR);
    expect(sketchTemplate).toContain(DERIVED_POINTER_GRAMMAR);
  });

  it('CHUNK.template.md pins the Ceremony valid values as exactly `full | light`', () => {
    expect(chunkTemplate).toContain('Valid values: full | light');
  });
});

describe('parse contract (CHUNK/SKETCH)', () => {
  const chunkTemplate = read('templates/CHUNK.template.md');
  const sketchTemplate = read('templates/SKETCH.template.md');

  it('CHUNK.template.md contains an authoritative `Status:` line', () => {
    expect(chunkTemplate).toContain('Status: proposed');
  });

  it('SKETCH.template.md documents its derived-status pointer', () => {
    expect(sketchTemplate).toContain('DERIVED');
    expect(sketchTemplate).toContain('CHUNK.md');
  });
});

describe('TMPL-01 — six templates ship with required content', () => {
  const rulingsTemplate = read('templates/RULINGS.template.md');
  const decisionsTemplate = read('templates/DECISIONS.template.md');
  const designTemplate = read('templates/DESIGN.template.md');
  const assetsTemplate = read('templates/ASSETS.template.md');

  const allTemplateFiles = [
    'templates/SKETCH.template.md',
    'templates/CHUNK.template.md',
    'templates/RULINGS.template.md',
    'templates/DECISIONS.template.md',
    'templates/DESIGN.template.md',
    'templates/ASSETS.template.md',
  ];

  it('all six template files exist and read non-empty', () => {
    for (const path of allTemplateFiles) {
      const content = read(path);
      expect(content.length).toBeGreaterThan(0);
    }
  });

  it('RULINGS.template.md mentions the citation-per-entry requirement', () => {
    expect(rulingsTemplate).toContain('Citation interpreted or overridden');
  });

  it('DECISIONS.template.md mentions invariants', () => {
    expect(decisionsTemplate).toContain('Invariant');
  });

  it('DESIGN.template.md contains --bsg- and the theme-block color rule phrase', () => {
    expect(designTemplate).toContain('--bsg-');
    expect(designTemplate).toContain(
      'color literals live only in the theme file, everything else references tokens'
    );
  });

  it('ASSETS.template.md contains the exact ledger header row, verbatim and in order', () => {
    expect(assetsTemplate).toContain(ASSETS_HEADER_ROW);
  });

  it('none of the six template files is a {{BOARDSMITH_ROOT}} thin pointer', () => {
    for (const path of allTemplateFiles) {
      const content = read(path);
      expect(content).not.toContain('{{BOARDSMITH_ROOT}}');
    }
  });
});

describe('each template declares its parse contract', () => {
  const chunkTemplate = read('templates/CHUNK.template.md');
  const sketchTemplate = read('templates/SKETCH.template.md');
  const rulingsTemplate = read('templates/RULINGS.template.md');
  const decisionsTemplate = read('templates/DECISIONS.template.md');
  const designTemplate = read('templates/DESIGN.template.md');
  const assetsTemplate = read('templates/ASSETS.template.md');

  it('CHUNK.template.md exposes its authoritative Status: line grammar', () => {
    expect(chunkTemplate).toContain('Status: proposed');
    expect(chunkTemplate).toContain('PARSE CONTRACT:');
  });

  it('SKETCH.template.md exposes its derived-status pointer grammar', () => {
    expect(sketchTemplate).toContain('DERIVED');
    expect(sketchTemplate).toContain('CHUNK.md');
  });

  it('each ledger template states its required sections (parse contract)', () => {
    expect(rulingsTemplate).toContain('PARSE CONTRACT:');
    expect(rulingsTemplate).toContain('## Ledger');
    expect(decisionsTemplate).toContain('PARSE CONTRACT:');
    expect(decisionsTemplate).toContain('## Ledger');
    expect(designTemplate).toContain('PARSE CONTRACT:');
    expect(designTemplate).toContain('## Chosen Design');
    expect(assetsTemplate).toContain('PARSE CONTRACT:');
    expect(assetsTemplate).toContain('## Ledger');
  });
});

describe('SKILLAUTO-01 — SKETCH milestone flag', () => {
  const sketchTemplate = read('templates/SKETCH.template.md');

  it('the Ordered Chunk List entry shape declares a Milestone field', () => {
    expect(sketchTemplate).toContain('Milestone: <!-- none | core-loop | mid-build | scoring | animation | final-acceptance -->');
  });

  it('the tail-entry shape also carries the Milestone field', () => {
    const tailBlockMatch = sketchTemplate.match(
      /### <!-- slug \(tail entry, sketch-level only\) -->[\s\S]*?(?=\n## )/
    );
    expect(tailBlockMatch, 'tail-entry block must exist').not.toBeNull();
    expect(tailBlockMatch![0]).toContain('Milestone:');
  });

  it('Mandated Chunks names every planned checkpoint, and the animation chunk between scoring and the bot (#1660)', () => {
    const mandatedSection = sketchTemplate.slice(sketchTemplate.indexOf('## Mandated Chunks')).replace(/\s+/g, ' ');
    expect(mandatedSection).toContain("planned **checkpoints**");
    for (const milestone of ['core-loop', 'mid-build', 'scoring', 'animation', 'final-acceptance']) {
      expect(mandatedSection).toContain(`\`Milestone: ${milestone}\``);
    }
    expect(mandatedSection).toMatch(/an animation chunk, after the game-end\/scoring chunk and before the bot-opponent chunk \(if any\) and final acceptance/);
  });

  it('records the design session, and no UI strategy (#1660)', () => {
    expect(sketchTemplate).toContain('- Status (derived from DESIGN.md): <!-- pending | signed-off -->');
    expect(sketchTemplate).not.toMatch(/UI Strategy|autoui-with-cutover/);
  });
});

describe('v4.9 INGEST-01/03/04 — INDEX.template.md', () => {
  const indexTemplate = read('templates/INDEX.template.md');

  const INDEX_HEADINGS = ['## Open Rules Gaps', '## Slices', '## Term → Slice'] as const;

  const HEADER_LABELS = ['Edition:', 'Source:', 'Source hash:', 'Transcribed:'] as const;

  it('contains each required heading, exactly, on its own line', () => {
    for (const heading of INDEX_HEADINGS) {
      expect(indexTemplate, `must contain the exact line "${heading}"`).toMatch(
        new RegExp(`^${heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm'),
      );
    }
  });

  it('does not carry a parenthetical suffix on the gaps heading', () => {
    expect(indexTemplate).not.toContain('## Open Rules Gaps (');
  });

  it('uses the rightwards arrow U+2192 in the term-table heading, never the ASCII "->" digraph', () => {
    expect(indexTemplate).toContain('## Term → Slice');
    expect(indexTemplate).not.toContain('## Term -> Slice');
  });

  it('contains all four header labels at line start, in order', () => {
    let cursor = -1;
    for (const label of HEADER_LABELS) {
      const match = indexTemplate.slice(cursor + 1).match(new RegExp(`^${label}`, 'm'));
      expect(match, `must contain "${label}" at line start after the previous label`).not.toBeNull();
      const index = cursor + 1 + (match!.index ?? 0);
      expect(index).toBeGreaterThan(cursor);
      cursor = index;
    }
  });

  it('contains the always-emitted empty-gaps body token, exactly', () => {
    expect(indexTemplate).toContain('_None._');
  });

  it('contains the archive path shape, rulebook/source/<original-filename>', () => {
    expect(indexTemplate).toContain('rulebook/source/<original-filename>');
  });

  it('names the interview-path Edition sentinel and states it must not appear on the rulebook path', () => {
    expect(indexTemplate).toContain('unpublished — designer statement');
    expect(flat(indexTemplate)).toMatch(
      /INTERVIEW PATH.{0,80}must NEVER appear on this \(rulebook\) path/,
    );
  });

  it('declares a PARSE CONTRACT comment naming the required headings in order', () => {
    const contract = parseContractBlock(indexTemplate);
    let cursor = -1;
    for (const heading of INDEX_HEADINGS) {
      const index = contract.indexOf(heading, cursor + 1);
      expect(index, `PARSE CONTRACT must list "${heading}" (after the previously listed heading)`).toBeGreaterThan(
        cursor,
      );
      cursor = index;
    }
  });

  it('is not a {{BOARDSMITH_ROOT}} thin pointer', () => {
    expect(indexTemplate).not.toContain('{{BOARDSMITH_ROOT}}');
  });
});

describe('PROV-01 — CHUNK.template.md scaffolds the machine-owned Verified Against fence', () => {
  const chunkTemplate = read('templates/CHUNK.template.md');

  it('contains the "## Verified Against" heading', () => {
    expect(chunkTemplate).toContain(VERIFIED_AGAINST_HEADING);
  });

  it('contains both fence strings, byte-identical to the exported constants', () => {
    expect(chunkTemplate).toContain(VERIFIED_AGAINST_BEGIN);
    expect(chunkTemplate).toContain(VERIFIED_AGAINST_END);
  });

  it('places the section AFTER "## Verified Commit Hash"', () => {
    const commitHashIdx = chunkTemplate.indexOf('## Verified Commit Hash');
    const verifiedAgainstIdx = chunkTemplate.indexOf(VERIFIED_AGAINST_HEADING);
    expect(commitHashIdx).toBeGreaterThan(-1);
    expect(verifiedAgainstIdx).toBeGreaterThan(commitHashIdx);
  });
});

describe('CHUNK.template.md comments hold no copy of a heading or checklist line (#1784)', () => {
  const chunkTemplate = read('templates/CHUNK.template.md');

  it('has the structure chunk-check accepts', () => {
    expect(chunkStructureProblems(chunkTemplate)).toEqual([]);
  });

  it('names headings and checklist items in comments without their markup, so a first-match edit cannot land there', () => {
    const marked = [...chunkTemplate.matchAll(/<!--[\s\S]*?-->/g)].flatMap((comment) =>
      comment[0].split('\n').filter((line) => /#{1,6} \S|\[[ xX]\]/.test(line)),
    );
    expect(marked).toEqual([]);
  });

  it('first-match edits of a checklist item land on the real Step Checklist', () => {
    const checked = chunkTemplate.replace('- [ ] build', '- [x] build');
    const checklist = checked.slice(checked.indexOf('\n## Step Checklist'), checked.indexOf('\n## Interpretation'));
    expect(checklist.split('\n')).toContain('- [x] build');
  });
});

describe('parse-contract heading lists match each template\'s actual headings', () => {
  const EXPECTED_HEADINGS: Record<string, string[]> = {
    'templates/CHUNK.template.md': [...CHUNK_HEADINGS],
    'templates/SKETCH.template.md': [
      '## Player Counts',
      '## Design Session',
      '## Ordered Chunk List',
      '## Variants (deferred)',
      '## Ideas Backlog',
      '## Mandated Chunks',
    ],
    'templates/RULINGS.template.md': ['## Ledger'],
    'templates/DECISIONS.template.md': ['## Ledger'],
    'templates/CONSTRAINTS.template.md': ['## Hard Constraints', '## Growing Structures'],
    'templates/DESIGN.template.md': [
      '## Sign-Off',
      '## Chosen Design',
      '## Theme File',
      '## Typography & Spacing',
      '## Component Recipes',
      '## Motion Intents',
      '## Placeholder Policy',
      "## Do / Don't",
    ],
    'templates/ASSETS.template.md': ['## Ledger'],
  };

  for (const [path, expected] of Object.entries(EXPECTED_HEADINGS)) {
    it(`${path}: actual H2 headings exactly match the expected list, in order`, () => {
      expect(actualHeadings(read(path))).toEqual(expected);
    });

    it(`${path}: PARSE CONTRACT enumerates every shipped heading, in order`, () => {
      const contract = parseContractBlock(read(path));
      let cursor = -1;
      for (const heading of expected) {
        const index = contract.indexOf(`${heading.replace(/^## /, '')}"`, cursor + 1);
        expect(
          index,
          `PARSE CONTRACT must list "${heading}" (after the previously listed heading)`
        ).toBeGreaterThan(cursor);
        cursor = index;
      }
    });
  }
});

describe('VERIFY-05 — the rules-staleness marker is registered everywhere it must be', () => {
  const stateMachine = read('state-machine.md');
  const chunkTemplate = read('templates/CHUNK.template.md');
  const sketchTemplate = read('templates/SKETCH.template.md');

  it('state-machine.md and both templates reference the RULES_STALE_MARKER string', () => {
    expect(stateMachine).toContain(RULES_STALE_MARKER);
    expect(chunkTemplate).toContain(RULES_STALE_MARKER);
    expect(sketchTemplate).toContain(RULES_STALE_MARKER);
  });

  it('CHUNK.template.md scaffolds the heading, both fences, and the empty-state body', () => {
    expect(chunkTemplate).toContain(RULES_STALENESS_HEADING);
    expect(chunkTemplate).toContain(RULES_STALENESS_BEGIN);
    expect(chunkTemplate).toContain(RULES_STALENESS_END);
    expect(chunkTemplate).toContain(RULES_STALENESS_EMPTY);
  });

  it('CHUNK.template.md places the section AFTER "## Verified Against"', () => {
    const verifiedAgainstIdx = chunkTemplate.indexOf(VERIFIED_AGAINST_HEADING);
    const rulesStalenessIdx = chunkTemplate.indexOf(RULES_STALENESS_HEADING);
    expect(verifiedAgainstIdx).toBeGreaterThan(-1);
    expect(rulesStalenessIdx).toBeGreaterThan(verifiedAgainstIdx);
  });

  it('SKETCH.template.md carries the derived-pointer grammar', () => {
    expect(sketchTemplate).toContain(SKETCH_RULES_STALENESS_GRAMMAR);
  });

  it('state-machine.md has a "## Rules Staleness Marker" heading', () => {
    expect(actualHeadings(stateMachine)).toContain('## Rules Staleness Marker');
  });

  it('state-machine.md\'s Consistency Check gains a new item 5 mentioning the marker', () => {
    const item5Match = /^5\..*$/m.exec(stateMachine);
    expect(item5Match, 'Consistency Check must gain a new item 5').not.toBeNull();
    expect(flat(item5Match![0])).toContain('Rules Staleness');
  });

  it('a Cold-Resume Parse Contract sentence points at Consistency Check item 5', () => {
    const contractSection = stateMachine.slice(stateMachine.indexOf('## Cold-Resume Parse Contract'));
    expect(flat(contractSection)).toMatch(/Consistency Check item 5/);
  });
});

describe('decision 1 orthogonality guard — the Status enum did not move', () => {
  const stateMachine = read('state-machine.md');
  const chunkTemplate = read('templates/CHUNK.template.md');
  const sketchTemplate = read('templates/SKETCH.template.md');

  it('STATE_MACHINE_ENUM_LINE and TEMPLATE_ENUM_LINE each still appear in their files, unchanged', () => {
    expect(stateMachine).toContain(STATE_MACHINE_ENUM_LINE);
    expect(chunkTemplate).toContain(TEMPLATE_ENUM_LINE);
    expect(sketchTemplate).toContain(TEMPLATE_ENUM_LINE);
  });

  it('CHUNK.template.md and SKETCH.template.md each contain TEMPLATE_ENUM_LINE exactly once', () => {
    const countOccurrences = (haystack: string, needle: string): number =>
      haystack.split(needle).length - 1;
    expect(countOccurrences(chunkTemplate, TEMPLATE_ENUM_LINE)).toBe(1);
    expect(countOccurrences(sketchTemplate, TEMPLATE_ENUM_LINE)).toBe(1);
  });

  it('neither TEMPLATE_ENUM_LINE nor STATE_MACHINE_ENUM_LINE contains the rules-staleness marker or "rules-stale"', () => {
    expect(TEMPLATE_ENUM_LINE).not.toContain(RULES_STALE_MARKER);
    expect(TEMPLATE_ENUM_LINE).not.toContain('rules-stale');
    expect(STATE_MACHINE_ENUM_LINE).not.toContain(RULES_STALE_MARKER);
    expect(STATE_MACHINE_ENUM_LINE).not.toContain('rules-stale');
  });

  it('RULES_STALENESS_CLEAR is never the same string as any Status enum value', () => {
    expect((STATUS_ENUM_VALUES as readonly string[]).includes(RULES_STALENESS_CLEAR)).toBe(false);
  });
});

describe('#293 — ledger templates agree with boardsmith ledger-check', () => {
  const LEDGERS = {
    'RULINGS.md': 'templates/RULINGS.template.md',
    'DECISIONS.md': 'templates/DECISIONS.template.md',
    'FILINGS.md': 'templates/FILINGS.template.md',
    'QUESTIONS.md': 'templates/QUESTIONS.template.md',
    'RUN.md': 'templates/RUN.template.md',
    'run-log/core-loop.md': 'templates/RUN-LOG.template.md',
  } as const;

  const uncommented = (path: string) =>
    read(path)
      .replace(/<!--|-->/g, '')
      .replace(/^[ \t]+(?=### |- )/gm, '');
  const NOW = Date.parse('2026-09-24T00:00:00Z') / 1000;

  it('RUN-LOG.template.md defines "Finished at" with the same date -u rule as "Dispatched at"', () => {
    const run = flat(read('templates/RUN-LOG.template.md'));
    expect(run).toMatch(/Finished at: `pending` while the dispatch runs, then an ISO timestamp from `date -u \+%Y-%m-%dT%H:%M:%SZ`/);
    expect(run).toContain('boardsmith ledger-check');
  });

  it('each numbered ledger template documents the in-place "Superseded by" pointer', () => {
    for (const [kind, path] of [
      ['Ruling', LEDGERS['RULINGS.md']],
      ['Decision', LEDGERS['DECISIONS.md']],
      ['Filing', LEDGERS['FILINGS.md']],
    ] as const) {
      expect(read(path), path).toContain(`- Superseded by: ${kind} N`);
    }
  });

  it('each ledger whose citations ledger-check reads sanctions correcting a citation in place (#1522)', () => {
    for (const path of [LEDGERS['RULINGS.md'], LEDGERS['DECISIONS.md'], LEDGERS['QUESTIONS.md']]) {
      expect(flat(read(path)), path).toContain('correcting a cited file in place');
    }
  });

  it('a freshly scaffolded project, every ledger copied from its template, passes the check', async () => {
    const dir = tempTree('bs-ledger-templates-');
    mkdirSync(join(dir, 'design'));
    writeFileSync(join(dir, 'boardsmith.json'), JSON.stringify({ name: 'game' }));
    execSync('git init', { cwd: dir, stdio: 'ignore' });
    mkdirSync(join(dir, 'design', 'run-log'));
    for (const [file, template] of Object.entries(LEDGERS)) {
      writeFileSync(join(dir, 'design', file), read(template));
    }
    const result = await ledgerCheck(dir, 'boardsmith ledger-check');
    expect(result.findings).toEqual([]);
    expect(result.checked).toEqual([
      'RULINGS.md',
      'DECISIONS.md',
      'FILINGS.md',
      'QUESTIONS.md',
      'RUN.md',
      'run-log/core-loop.md',
    ]);
  });

  it("each template's own example, read as real entries, passes the check", () => {
    expect(uncommented(LEDGERS['DECISIONS.md'])).toMatch(/^### Decision 3$/m);
    expect(uncommented(LEDGERS['run-log/core-loop.md'])).toMatch(/^### Dispatch 2$/m);

    expect(checkNumberedLedger(uncommented(LEDGERS['RULINGS.md']), 'Ruling', 'RULINGS.md')).toEqual([]);
    expect(checkNumberedLedger(uncommented(LEDGERS['DECISIONS.md']), 'Decision', 'DECISIONS.md')).toEqual([]);
    const filings = uncommented(LEDGERS['FILINGS.md']);
    expect(checkNumberedLedger(filings, 'Filing', 'FILINGS.md')).toEqual([]);
    expect(checkFilingStatus(filings)).toEqual([]);
    const run = uncommented(LEDGERS['run-log/core-loop.md']);
    expect(run).toMatch(/- Finished at: \d{4}-/);
    expect(run).toMatch(/- Retry of: Review Round 1/);
    expect(checkRunLog(run, 'run-log/core-loop.md', () => null, NOW, () => undefined, {})).toEqual([]);
    expect(checkNumberedLedger(uncommented(LEDGERS['QUESTIONS.md']), 'Question', 'QUESTIONS.md')).toEqual([]);
  });

  it("DECISIONS.template.md's supersession example is load-bearing: without its pointer the check fails", () => {
    const withoutPointer = uncommented(LEDGERS['DECISIONS.md']).replace(/^\s*- Superseded by: Decision \d+\n/m, '');
    const kinds = checkNumberedLedger(withoutPointer, 'Decision', 'DECISIONS.md').map((f) => f.kind);
    expect(kinds).toEqual(['superseded-without-pointer']);
  });
});

describe('INDEX.template.md', () => {
  it('is a rulebook INDEX that `boardsmith ingest-gaps` can fill', async () => {
    const project = tempTree('bs-index-template-');
    const rulebook = designRulebookDir(project);
    mkdirSync(rulebook, { recursive: true });
    writeFileSync(join(rulebook, 'INDEX.md'), skillMarkdown('bs/templates/INDEX.template.md'));
    writeFileSync(join(rulebook, '01-play.md'), '# Play\n\nNamed-but-undefined (p.1): overtime\n');

    const result = await ingestGapsCommand({ project, quiet: true });

    expect(result.gapsWritten).toBe(1);
  });
});
