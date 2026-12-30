import { describe, expect, it } from 'vitest';
import { says, section, skillMarkdown } from '../skill-markdown.test-helper.js';

const read = (file: string) => skillMarkdown(`bs/${file}`);
const RULE = '"Branches and Landing"';

describe('every piece of work lands on main through the landing command (#1675)', () => {
  const rule = section(read('state-machine.md'), 'Branches and Landing');

  it('state-machine.md owns the rule: a branch per piece, made from main, landed before the next', () => {
    expect(rule).not.toBe('');
    says(
      rule,
      'No step commits on `main`',
      '`git switch -c <branch> main`',
      'npx boardsmith mutate --base main && npx boardsmith verify --check',
      'lands before the next piece of work starts',
    );
  });

  it('names a branch and a landing point for every piece of work', () => {
    for (const branch of ['`ingest-rules`', '`design-session`', '`chunk-<slug>`', '`batch-<slug>`', '`insert-chunk-<slug>`', '`verify-game`']) {
      expect(rule).toContain(branch);
    }
  });

  it('the designer session closes run-log entries before landing each branch, and handles direct vs. dispatched landing refusals without deadlocking', () => {
    says(
      rule,
      'The designer\'s session lands each branch',
      'closes any final dispatch\'s run-log entry',
      'on this session\'s own direct write',
      'on a dispatched agent\'s work',
      'the designer',
    );
    expect(section(read('routing.md'), 'When to Delegate and When to Write Directly')).toMatch(
      /closes the dispatch's run-log entry.*lands the branch on `main`/,
    );
  });

  it('goes back to the branch after a refusal, so a run that stops there resumes on the piece (#2235)', () => {
    says(rule, 'On a refusal, `git switch <branch>` first', 'on entry, any branch other than `main` is the piece in progress');
  });

  it("lands with the repository's own command where its instructions name one, after the same checks (#2235)", () => {
    says(rule, "the game's own instructions", 'takes the place of the git commands after `verify --check`');
  });

  it('a chunk parked at a question while others build lands as it stands', () => {
    says(rule, 'parked', 'lands as it stands');
  });

  it('a chunk of a batch parked at a question leaves the batch, so the batch still lands', () => {
    says(rule, 'leaves the batch', 'a batch of one');
  });

  it('build-game makes the next piece\'s branch before its entry checks record or commit anything', () => {
    says(section(read('build-game.md'), 'Step 0: Entry'), 'if `main` is checked out, make the branch', '`git branch -m`', RULE);
    says(section(read('build-game.md'), 'Step 6: The bot Opponent'), '`insert-chunk-<slug>` branch', RULE);
  });

  it('kickoff checks a branch can land: a `main` branch, and an `origin` to push it to', () => {
    says(section(read('ingest-rules.md'), 'Step 1: Scaffold + Verify'), "the repository's main branch to be `main`", '`git remote add origin <url>`');
  });

  it('routing.md tells direct writes and records which branch they commit on', () => {
    says(section(read('routing.md'), 'When to Delegate and When to Write Directly'), RULE);
  });

  it('each point where a piece of work starts or ends cites the rule', () => {
    says(section(read('ingest-rules.md'), 'Step 1: Scaffold + Verify'), '`ingest-rules`', RULE);
    says(section(read('ingest-rules.md'), 'Step 7: Write Files'), 'land the `ingest-rules` branch', RULE);
    says(section(read('ingest/design-session.md'), 'Sign-Off (Gate-Before-Write)'), 'lands the `design-session` branch', RULE);
    says(section(read('build-game.md'), 'Step 3: The Chunk Loop'), '`chunk-<slug>`', RULE);
    says(section(read('build-game.md'), 'Step 4: Routing a Return'), 'land the chunk', RULE);
    says(section(read('verify-game.md'), 'Step 0: State Detection'), '`git switch -c verify-game main`', RULE);
    says(section(read('orchestrate/chunk-dispatch.md'), 'How a Parallel Batch Runs'), '`batch-<slug>`', RULE);
    says(section(read('insert-chunk.md'), 'Typed by the Designer'), '`insert-chunk-<slug>`', RULE);
    says(section(read('verify-game.md'), 'Step 9: Close'), "land the pass's branch", RULE);
  });
});
