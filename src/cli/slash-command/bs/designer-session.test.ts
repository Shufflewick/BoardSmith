import { describe, expect, it } from 'vitest';
import { SKILL_NAMES } from '../../commands/skills-command.js';
import { SKILL_FILES, flat, says, section, skillMarkdown } from '../skill-markdown.test-helper.js';

const read = (file: string) => skillMarkdown(`bs/${file}`);
const ENTRY_POINTS = SKILL_NAMES.map((name) => `${name.replace(/^bs-/, '')}.md`);

const POINTER =
  "When the designer's session writes directly and when it delegates: " +
  '`${CLAUDE_SKILL_DIR}/../bs-shared/routing.md` "When to Delegate and When to Write Directly".';

describe("when the designer's session writes directly vs. delegates (#2241)", () => {
  it('routing.md replaces the blanket no-writes ban with direct small writes and delegated large work', () => {
    const routing = read('routing.md');
    expect(section(routing, "The Designer's Session Writes No File")).toBe('');
    const rule = section(routing, 'When to Delegate and When to Write Directly');
    expect(rule).not.toBe('');
    says(
      rule,
      'run log entries',
      '`RUN.md`',
      '`QUESTIONS.md`',
      '`FILINGS.md`',
      'session lock',
      '`RULINGS.md`',
      '`DECISIONS.md`',
      '`chunk-<slug>/record-<what>`',
      '`bs-build-chunk`',
      '`bs-build-bot`',
      '1-3 page rulebook',
      '`Work: record interview slices`',
      '`Work: record synthesis`',
      '`Work: record sketch`',
      '`Work: record design sign-off`',
    );
  });

  it('no bs skill carries the retired blanket ban on the designer session writing files', () => {
    const banned = /The Designer's Session Writes No File|never writes, creates, copies or edits a file|not even a ledger line|Every Write Is a Record/;
    const offenders = SKILL_FILES.filter((file) => file.startsWith('bs/') && banned.test(flat(skillMarkdown(file))));
    expect(offenders).toEqual([]);
  });

  it('every entry point points at the rule in its Model Routing section', () => {
    for (const file of ENTRY_POINTS) {
      expect(flat(section(read(file), 'Model Routing')), file).toContain(POINTER);
    }
  });

  it('small writes in build-game, orchestrate, and verify-game happen directly with no subagent', () => {
    const game = read('build-game.md');
    says(
      section(game, 'What This Session Writes Directly'),
      'no subagent',
      '`RUN.md`',
      '`QUESTIONS.md`',
      '`FILINGS.md`',
      'session lock',
      '`RULINGS.md`',
      '`DECISIONS.md`',
      '`chunk-<slug>/record-<what>`',
    );
    const loop = section(game, 'Step 3: The Chunk Loop');
    expect(flat(loop)).not.toMatch(/`Work: record dispatch`/);
    says(loop, '`chunk-<slug>/record-dispatch`');
    const routingReturn = section(game, 'Step 4: Routing a Return');
    expect(flat(routingReturn)).not.toMatch(/`record gate` dispatch/);
    says(routingReturn, '`chunk-<slug>/record-close`', '`chunk-<slug>/record-gate`');
    says(section(read('orchestrate/run-state.md'), 'Writing It'), 'makes these writes directly', 'no subagent');
    says(section(read('orchestrate/questions.md'), 'Who Writes What, Under an Orchestrated Run'), 'writes the ledger records directly', 'no subagent');
    says(section(read('orchestrate/chunk-dispatch.md'), 'After the Return'), 'directly fills', '`chunk-<slug>/record-<what>`');
    says(section(read('verify-game.md'), 'Model Routing'), 'small writes directly');
  });

  it('insert-chunk makes the agreed sketch edit directly when typed by the designer, creating the branch only after agreement', () => {
    const reshape = section(read('insert-chunk.md'), 'Typed by the Designer');
    says(reshape, 'makes the agreed edit itself', 'no subagent', '`insert-chunk-<slug>`');
    expect(flat(reshape)).not.toMatch(/dispatches the `judgement` role/);
    const opsIdx = flat(reshape).indexOf('operations (a) and (b)');
    const branchIdx = flat(reshape).indexOf('make the `insert-chunk-<slug>` branch');
    expect(opsIdx).toBeGreaterThan(-1);
    expect(branchIdx).toBeGreaterThan(opsIdx);
  });

  it('one-line lookups and fixes read or fix cited lines directly while keeping the ban on re-reading whole sources', () => {
    says(
      section(read('ingest-rules.md'), 'Context-Economics Hard Rule'),
      'cited lines yourself',
      'Never re-read whole sources',
    );
    says(
      section(read('ingest/transcription.md'), 'Per-Rulebook-Section User Confirmation'),
      'read and fix the cited lines',
      'Never re-read the whole slice',
    );
    const investigate = section(read('build/investigate.md'), 'The Orchestrator Never Re-Opens Whole Sources');
    says(
      investigate,
      'never re-reads this chunk\'s whole sources',
      'read the cited source lines directly (never editing source files)',
      'fix a one-line quote or citation slip in `CHUNK.md` yourself',
    );
    expect(flat(investigate)).not.toMatch(/read or fix the cited lines/);
    says(
      section(read('build/redteam.md'), 'The Orchestrator Never Re-Opens Whole Sources'),
      'never re-reads the chunk\'s whole cited slices',
      'read the cited lines directly',
    );
  });

  it('large writing jobs stay dispatched to the judgement role', () => {
    const ingest = read('ingest-rules.md');
    expect(flat(ingest)).not.toMatch(/by this session from the designer's short answers/);
    says(section(ingest, 'Step 2: Route'), '`record interview slices`', '`judgement` role');
    says(section(ingest, 'Step 3: Synthesis'), '`Work: record synthesis`', '`judgement` role');
    says(section(ingest, 'Step 7: Write Files'), '`Work: record sketch`', '`judgement` role');
    says(section(read('ingest/interview-fallback.md'), 'Output Re-Target'), '`Work: record interview slices`', '`judgement` role');
    says(section(read('ingest/design-session.md'), 'Sign-Off (Gate-Before-Write)'), '`Work: record design sign-off`', '`judgement` role');
  });

  it('chunks, bot builds, and rulebook transcriptions are still dispatched', () => {
    says(section(read('build-chunk.md'), 'Typed by the Designer'), 'builds nothing itself', 'bs-build-game/SKILL.md', '`judgement` role', 'bs-check-status/SKILL.md', 'bs-insert-chunk/SKILL.md');
    says(section(read('build-bot.md'), 'Typed by the Designer'), 'dispatches the writing', '`judgement` role');
    says(section(read('build-game.md'), 'Step 2: Confirm the Run'), 'the run is that one chunk', 'never built here');
    expect(flat(read('ingest/transcription.md'))).not.toMatch(/may transcribe inline/);
  });
});
