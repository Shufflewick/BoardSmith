import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { dirname, join } from 'node:path';
import { checkClaimQuotes, claimQuoteCheckCommand, parseInterpretationQuotes, withoutQuotedPassages } from './claim-quotes.js';
import { parseInterpretationClaims } from './build-manifest.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { spawnPipelineCli } from '../spawn-cli.test-helper.js';
import { skillMarkdown } from '../slash-command/skill-markdown.test-helper.js';

let project: string;

const RULEBOOK_SLICE = `# Combat

## The exchange

All combat resolves through one exchange.
Ties favour combatant 2: an equal roll sends damage
to combatant 1.

## Armour

Armour subtracts from damage.
`;

const RULINGS = `# Rulings

## Ledger

### Ruling 1

Decision: a partial heal restores half, rounded down.
`;

const CODE_SOURCE = [
  'sub fight {',
  '  my ($roll1, $roll2) = @_;',
  '  if ($roll1 > $roll2) {',
  '    return 2;',
  '  }',
  '  return 1;',
  '}',
].join('\n');

async function write(rel: string, text: string): Promise<void> {
  const abs = join(project, rel);
  await fs.mkdir(dirname(abs), { recursive: true });
  await fs.writeFile(abs, text);
}

async function writeChunk(interpretation: string): Promise<void> {
  await write(
    'design/chunks/combat/CHUNK.md',
    `# Chunk: combat

## Interpretation
<!-- 1. **example inside a comment is never parsed** -->

${interpretation}

## Visibility Declaration

none — no hidden information in this chunk
`,
  );
}

async function refusalsFor(interpretation: string): Promise<string[]> {
  await writeChunk(interpretation);
  return (await checkClaimQuotes(project, 'combat')).refusals;
}

beforeEach(async () => {
  project = tempTree('bs-claim-quotes-');
  await write('design/rulebook/08-combat.md', RULEBOOK_SLICE);
  await write('design/RULINGS.md', RULINGS);
  await write('old/lib/combat.pm', CODE_SOURCE);
});

describe('checkClaimQuotes: rulebook-sourced claims', () => {
  it('accepts a claim whose quote appears in the cited section, across wrapped lines', async () => {
    await writeChunk(`1. **Ties go against combatant 1.**
   > Ties favour combatant 2: an equal roll sends damage to combatant 1.
   Source: rulebook/08-combat.md §"The exchange"`);
    const result = await checkClaimQuotes(project, 'combat');
    expect(result.refusals).toEqual([]);
    expect(result.claims).toEqual([
      {
        number: 1,
        superseded: false,
        preGate: false,
        quotes: [
          {
            quote: 'Ties favour combatant 2: an equal roll sends damage to combatant 1.',
            source: 'rulebook/08-combat.md §"The exchange"',
            found: true,
          },
        ],
      },
    ]);
  });

  it('accepts the same claim when git checked the chunk and the slice out with CRLF line endings (#2118)', async () => {
    await write('design/rulebook/08-combat.md', RULEBOOK_SLICE.replaceAll('\n', '\r\n'));
    await writeChunk(`1. **Ties go against combatant 1.**
   > Ties favour combatant 2: an equal roll sends damage to combatant 1.
   Source: rulebook/08-combat.md §"The exchange"`);
    const chunkPath = join(project, 'design/chunks/combat/CHUNK.md');
    await fs.writeFile(chunkPath, (await fs.readFile(chunkPath, 'utf-8')).replaceAll('\n', '\r\n'));
    expect((await checkClaimQuotes(project, 'combat')).refusals).toEqual([]);
  });

  it('accepts a quote from a RULINGS.md entry cited by its heading', async () => {
    const refusals = await refusalsFor(`1. **A partial heal restores half.**
   > a partial heal restores half, rounded down.
   Source: RULINGS.md §"Ruling 1"`);
    expect(refusals).toEqual([]);
  });

  it('accepts a quote from a citation-prefix section, named without its page as the sketch and parallel-check name it', async () => {
    await write('design/rulebook/09-trade.md', 'p.2, Designer Decisions > Economy: coins never run out; the bank prints more.\np.3, Designer Decisions > Combat: armour stacks.\n');
    expect(await refusalsFor(`1. **The bank never runs dry.**
   > coins never run out; the bank prints more.
   Source: rulebook/09-trade.md §"Designer Decisions > Economy"`)).toEqual([]);
    expect(await refusalsFor(`1. **The bank never runs dry.**
   > coins never run out; the bank prints more.
   Source: rulebook/09-trade.md §"Designer Decisions > Combat"`)).toEqual([expect.stringMatching(/not found/)]);
  });

  it('reads a citation prefix under a heading of the same name as part of that heading, not as a second section', async () => {
    await write('design/rulebook/10-setup.md', '## Setup\n\np.3, Setup: Each player takes five coins.\n\n## Play\n\nTake turns.\n');
    expect(await refusalsFor(`1. **Each player starts with five coins.**
   > Each player takes five coins.
   Source: rulebook/10-setup.md §"Setup"`)).toEqual([]);
  });

  it('refuses a claim with no quote and routes it to an open question', async () => {
    const refusals = await refusalsFor(`1. **Ties go against combatant 1.** — cites rulebook/08-combat.md`);
    expect(refusals).toHaveLength(1);
    expect(refusals[0]).toMatch(/Claim 1 has no quoted passage/);
    expect(refusals[0]).toMatch(/open question/);
  });

  it('refuses an empty quote, which every location would contain (#819)', async () => {
    const refusals = await refusalsFor(`1. **Armour subtracts.**
   >
   Source: rulebook/08-combat.md §"Armour"`);
    expect(refusals).toHaveLength(1);
    expect(refusals[0]).toMatch(/Claim 1: the quote "" .*has 0 words.*at least 3.*Copy the whole sentence/);
  });

  it('refuses a one- or two-word quote even when the cited section contains it (#819)', async () => {
    for (const quote of ['Armour', 'Armour subtracts']) {
      const refusals = await refusalsFor(`1. **Armour subtracts.**
   > ${quote}
   Source: rulebook/08-combat.md §"Armour"`);
      expect(refusals).toHaveLength(1);
      expect(refusals[0]).toMatch(new RegExp(`Claim 1: the quote "${quote}" .*at least 3`));
    }
  });

  it('accepts a three-word quote found in the cited section (#819)', async () => {
    const refusals = await refusalsFor(`1. **Armour subtracts.**
   > Armour subtracts from
   Source: rulebook/08-combat.md §"Armour"`);
    expect(refusals).toEqual([]);
  });

  it('refuses a paraphrase: the quote is not in the cited section', async () => {
    await writeChunk(`1. **Ties go against the attacker.**
   > Ties favour the defender.
   Source: rulebook/08-combat.md §"The exchange"`);
    const result = await checkClaimQuotes(project, 'combat');
    expect(result.refusals).toHaveLength(1);
    expect(result.refusals[0]).toMatch(/Claim 1/);
    expect(result.refusals[0]).toMatch(/not found/);
    expect(result.claims[0].quotes[0].found).toBe(false);
  });

  it('refuses a quote that exists in the file but under a different section than cited', async () => {
    const refusals = await refusalsFor(`1. **Armour subtracts.**
   > Armour subtracts from damage.
   Source: rulebook/08-combat.md §"The exchange"`);
    expect(refusals).toHaveLength(1);
    expect(refusals[0]).toMatch(/not found/);
  });

  it('refuses a citation to a section that does not exist, naming the sections that do', async () => {
    const refusals = await refusalsFor(`1. **Armour subtracts.**
   > Armour subtracts from damage.
   Source: rulebook/08-combat.md §"Armor"`);
    expect(refusals[0]).toMatch(/no heading or citation prefix "Armor"/);
    expect(refusals[0]).toMatch(/Armour/);
  });

  it('refuses a citation to a file that does not exist', async () => {
    const refusals = await refusalsFor(`1. **Armour subtracts.**
   > Armour subtracts from damage.
   Source: rulebook/09-missing.md §"Armour"`);
    expect(refusals[0]).toMatch(/no file at design\/rulebook\/09-missing\.md/);
  });

  it('names a cited file it cannot read rather than saying there is none (#1174)', async () => {
    await fs.mkdir(join(project, 'design/rulebook/09-folder.md'), { recursive: true });
    await writeChunk(`1. **Armour subtracts.**
   > Armour subtracts from damage.
   Source: rulebook/09-folder.md §"Armour"`);
    await expect(checkClaimQuotes(project, 'combat')).rejects.toThrow(`Could not read ${join(project, 'design/rulebook/09-folder.md')} (EISDIR)`);
  });

  it('refuses a citation with no section or line range', async () => {
    const refusals = await refusalsFor(`1. **Armour subtracts.**
   > Armour subtracts from damage.
   Source: rulebook/08-combat.md`);
    expect(refusals[0]).toMatch(/does not say where in the file/);
  });

  it('refuses a quote with no Source line, and a Source line with no quote', async () => {
    const refusals = await refusalsFor(`1. **Armour subtracts.**
   > Armour subtracts from damage.

2. **Ties.**
   Source: rulebook/08-combat.md §"The exchange"`);
    expect(refusals.some((r) => /Claim 1: a quoted passage is not followed by a `Source:` line/.test(r))).toBe(true);
    expect(refusals.some((r) => /Claim 2: a `Source:` line has no quoted passage/.test(r))).toBe(true);
  });

  it('refuses a source path that leaves the project', async () => {
    const refusals = await refusalsFor(`1. **Armour subtracts.**
   > Armour subtracts from damage.
   Source: ../../elsewhere.md §"Armour"`);
    expect(refusals[0]).toMatch(/outside this project/);
  });

  it('reads a Source path by the one rule for a path in a design record (#409)', async () => {
    await write('design/OVERNIGHT.md', '# Overnight\n\nArmour subtracts from damage.\n');
    await write('src/combat.ts', 'export const ARMOUR = 1;\n');
    const accepted = await refusalsFor(`1. **Armour subtracts.**
   > Armour subtracts from damage.
   Source: design/OVERNIGHT.md:3
2. **Armour is one.**
   > export const ARMOUR = 1;
   Source: src/combat.ts:1
3. **Armour is still one.**
   > export const ARMOUR = 1;
   Source: ../src/combat.ts:1`);
    expect(accepted).toEqual([]);

    const refusals = await refusalsFor(`1. **Armour subtracts.**
   > Armour subtracts from damage.
   Source: OVERNIGHT.md:3`);
    expect(refusals[0]).toMatch(/no file at OVERNIGHT\.md\..*a file of your own in design\/ is written design\/<name>/);
  });

  it('refuses a BoardSmith:<path> Source, naming the installed-package path it reads BoardSmith source by (#432)', async () => {
    const refusals = await refusalsFor(`1. **The engine finishes a complete game.**
   > if (this.complete) return this.finish();
   Source: BoardSmith:src/engine/flow/engine.ts:1309-1312`);
    expect(refusals).toHaveLength(1);
    expect(refusals[0]).toMatch(/Claim 1: .*BoardSmith's own source is cited from the installed package, as \.\.\/node_modules\/@boardsmith\/engine\/src\/engine\/flow\/engine\.ts:1309-1312/);
  });

  it('does not check a claim a later claim supersedes', async () => {
    await writeChunk(`1. **Ties go against the attacker.**
   > Ties favour the defender.
   Source: rulebook/08-combat.md §"The exchange"

2. **Ties go against combatant 1.** Supersedes claim 1 per redteam objection.
   > Ties favour combatant 2
   Source: rulebook/08-combat.md §"The exchange"`);
    const result = await checkClaimQuotes(project, 'combat');
    expect(result.refusals).toEqual([]);
    expect(result.claims.find((c) => c.number === 1)?.superseded).toBe(true);
  });
});

describe('checkClaimQuotes: what a claim is (#402)', () => {
  it('checks a plain claim, written without bold, exactly as it checks a bold one', async () => {
    const accepted = await refusalsFor(`1. Ties go against combatant 1.
   > Ties favour combatant 2: an equal roll sends damage to combatant 1.
   Source: rulebook/08-combat.md §"The exchange"`);
    expect(accepted).toEqual([]);

    const refusals = await refusalsFor(`1. Ties go against combatant 1. — cites rulebook/08-combat.md`);
    expect(refusals).toHaveLength(1);
    expect(refusals[0]).toMatch(/Claim 1 has no quoted passage/);
  });

  it('sees every plain claim, before and after a bold one, as a claim of its own', async () => {
    await writeChunk(`1. Ties go against combatant 1. — cites rulebook/08-combat.md
2. **Armour subtracts from damage.**
   > Armour subtracts from damage.
   Source: rulebook/08-combat.md §"Armour"
3. A partial heal restores half. — cites RULINGS.md`);
    const result = await checkClaimQuotes(project, 'combat');
    expect(result.claims.map((c) => c.number)).toEqual([1, 2, 3]);
    expect(result.refusals).toHaveLength(2);
    expect(result.refusals[0]).toMatch(/Claim 1 has no quoted passage/);
    expect(result.refusals[1]).toMatch(/Claim 3 has no quoted passage/);
  });

  it('agrees with parseInterpretationClaims on which claims a chunk has', async () => {
    const chunk = `## Interpretation
<!-- 7. **an example in a comment** -->

1. A plain claim.
2. **A bold claim.**
   2a. an indented sub-point is not a claim
1. **<!-- claim text -->**
   > <!-- quote -->
   Source: <!-- where -->
Q1. A plain open question.
   Searched: rulebook/08-combat.md §"Armour"

## Build Manifest
`;
    const parsed = parseInterpretationQuotes(chunk);
    expect(parsed?.claims.map((c) => c.number)).toEqual(parseInterpretationClaims(chunk));
    expect(parseInterpretationClaims(chunk)).toEqual([1, 2]);
    expect(parsed?.questions.map((q) => q.id)).toEqual(['Q1']);
  });
});

describe('checkClaimQuotes: code-sourced claims', () => {
  it('accepts a quote found inside the cited line range', async () => {
    const refusals = await refusalsFor(`1. **The higher roll wins; a tie goes to combatant 1.**
   > if ($roll1 > $roll2) {
   Source: ../old/lib/combat.pm:2-4`);
    expect(refusals).toEqual([]);
  });

  it('refuses a quote outside the cited line range', async () => {
    const refusals = await refusalsFor(`1. **The higher roll wins.**
   > if ($roll1 > $roll2) {
   Source: ../old/lib/combat.pm:5-7`);
    expect(refusals[0]).toMatch(/not found/);
  });

  it('refuses a line range past the end of the file', async () => {
    const refusals = await refusalsFor(`1. **The higher roll wins.**
   > if ($roll1 > $roll2) {
   Source: ../old/lib/combat.pm:3-40`);
    expect(refusals[0]).toMatch(/has 7 lines/);
  });

  it('refuses a line past the last one when the file ends in a newline (#414)', async () => {
    await write('old/lib/ending.pm', `${CODE_SOURCE}\n`);
    const refusals = await refusalsFor(`1. **The higher roll wins.**
   > return 1;
   > }
   Source: ../old/lib/ending.pm:6-8`);
    expect(refusals[0]).toMatch(/cites line 8, but old\/lib\/ending\.pm has 7 lines/);
  });

  it('refuses a :LINE:COLUMN location: a claim is cited by line or line range (#414)', async () => {
    const refusals = await refusalsFor(`1. **The higher roll wins.**
   > if ($roll1 > $roll2) {
   Source: ../old/lib/combat.pm:3:5`);
    expect(refusals[0]).toMatch(/"\.\.\/old\/lib\/combat\.pm:3:5" gives a column.*:N or :N-M/);
  });

  it('refuses a section citation into code: code is cited by line', async () => {
    const refusals = await refusalsFor(`1. **The higher roll wins.**
   > if ($roll1 > $roll2) {
   Source: ../old/lib/combat.pm §"fight"`);
    expect(refusals[0]).toMatch(/cite it by line/);
  });
});

describe('checkClaimQuotes: code as it was in a commit of the chunk (#426)', () => {
  function git(...args: string[]): string {
    return execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: project, encoding: 'utf8' }).trim();
  }
  function commit(message: string): string {
    git('add', '-A');
    git('commit', '-q', '--allow-empty', '-m', message);
    return git('rev-parse', 'HEAD');
  }
  const before = ['export function outcome(winner) {', '  if (winner === null) return lost;', '}', ''].join('\n');
  const after = ['export function outcome(winner) {', '  if (winner === null) return drawn;', '}', ''].join('\n');
  const replacedClaim = (source: string) => `1. **The draw path returns a loss today.**
   > if (winner === null) return lost;
   Source: ${source}`;

  async function builtChunk(source: (c: Record<'unrelated' | 'base' | 'investigate', string>) => string): Promise<string[]> {
    git('init', '-q');
    await write('src/rules/damage.ts', before);
    const unrelated = commit('scaffold');
    const base = commit('chunk-setup/step-close: done');
    await writeChunk('1. **placeholder**');
    const investigate = commit('chunk-combat/step-investigate: claims');
    await write('src/rules/damage.ts', after);
    commit('chunk-combat/step-build: draws are drawn');
    await writeChunk(replacedClaim(source({ unrelated, base, investigate })));
    return (await checkClaimQuotes(project, 'combat')).refusals;
  }

  it('accepts a quote of code the chunk replaced, pinned to its base commit or one of its own commits', async () => {
    expect(await builtChunk((c) => `../src/rules/damage.ts@${c.base.slice(0, 7)}:2`)).toEqual([]);
    await fs.rm(join(project, '.git'), { recursive: true });
    expect(await builtChunk((c) => `../src/rules/damage.ts@${c.investigate}:2`)).toEqual([]);
  });

  it('refuses that quote cited at the file as it is now, naming the commit of the chunk that has it', async () => {
    let investigate = '';
    const refusals = await builtChunk((c) => {
      investigate = c.investigate;
      return '../src/rules/damage.ts:2';
    });
    expect(refusals).toHaveLength(1);
    expect(refusals[0]).toMatch(/not found at \.\.\/src\/rules\/damage\.ts:2/);
    expect(refusals[0]).toContain(`../src/rules/damage.ts@${investigate.slice(0, 10)}:2 (chunk-combat/step-investigate: claims)`);
  });

  it('refuses a quote that was not at the pinned lines either', async () => {
    const refusals = await builtChunk((c) => `../src/rules/damage.ts@${c.investigate.slice(0, 7)}:1`);
    expect(refusals).toHaveLength(1);
    expect(refusals[0]).toMatch(/not found at \.\.\/src\/rules\/damage\.ts@[0-9a-f]{7}:1/);
  });

  it('refuses a file the pinned commit did not have, naming the commit', async () => {
    const refusals = await builtChunk((c) => `../src/rules/new.ts@${c.investigate.slice(0, 7)}:1`);
    expect(refusals).toHaveLength(1);
    expect(refusals[0]).toMatch(/src\/rules\/new\.ts was not in git at [0-9a-f]{10} \(chunk-combat\/step-investigate: claims\)/);
  });

  it('refuses a pin outside the chunk\'s history, listing the commits it may pin to', async () => {
    const refusals = await builtChunk((c) => `../src/rules/damage.ts@${c.unrelated.slice(0, 7)}:2`);
    expect(refusals).toHaveLength(1);
    expect(refusals[0]).toMatch(/is not a commit of chunk "combat".*step-build.*step-investigate.*base of chunk-combat/);
  });

  it('refuses a pin when the chunk has no commit yet, saying how commits are named', async () => {
    git('init', '-q');
    await write('src/rules/damage.ts', before);
    const scaffold = commit('scaffold');
    const refusals = await refusalsFor(replacedClaim(`../src/rules/damage.ts@${scaffold.slice(0, 7)}:2`));
    expect(refusals).toHaveLength(1);
    expect(refusals[0]).toMatch(/chunk-combat\/step-<name>/);
  });

  it('refuses a pin on BoardSmith\'s installed source, which is in no commit of the game', async () => {
    const refusals = await builtChunk((c) => `../node_modules/@boardsmith/engine/src/engine/flow/engine.ts@${c.base.slice(0, 7)}:2`);
    expect(refusals).toHaveLength(1);
    expect(refusals[0]).toMatch(/installed BoardSmith.*not in this project's git/);
  });
});

describe('checkClaimQuotes: open questions', () => {
  it('accepts an open question that shows where it looked, and reports it for the ask step', async () => {
    await writeChunk(`1. **Ties go against combatant 1.**
   > Ties favour combatant 2
   Source: rulebook/08-combat.md §"The exchange"

Q1. **Does armour apply to healing?** The source is silent.
   Searched: rulebook/08-combat.md §"Armour"
   Searched: RULINGS.md §"Ruling 1"`);
    const result = await checkClaimQuotes(project, 'combat');
    expect(result.refusals).toEqual([]);
    expect(result.questions).toEqual([
      { id: 'Q1', searched: ['rulebook/08-combat.md §"Armour"', 'RULINGS.md §"Ruling 1"'] },
    ]);
  });

  it('refuses an open question that does not show where it looked', async () => {
    const refusals = await refusalsFor(`Q1. **Does armour apply to healing?** The rules are missing.`);
    expect(refusals[0]).toMatch(/Q1 does not show where it looked/);
  });

  it('refuses an open question whose searched location does not exist', async () => {
    const refusals = await refusalsFor(`Q1. **Where are the rumour texts?**
   Searched: rulebook/12-rumours.md §"Rumours"`);
    expect(refusals[0]).toMatch(/Q1/);
    expect(refusals[0]).toMatch(/no file at design\/rulebook\/12-rumours\.md/);
  });
});

describe('checkClaimQuotes: the section itself', () => {
  it('refuses an Interpretation with nothing in it', async () => {
    await writeChunk('');
    const result = await checkClaimQuotes(project, 'combat');
    expect(result.refusals[0]).toMatch(/no claims and no open questions/);
    expect(result.refusals[0]).toContain('a line starting with its number (`1. `)');
  });

  it('refuses a CHUNK.md with no Interpretation section', async () => {
    await write('design/chunks/combat/CHUNK.md', '# Chunk: combat\n');
    const result = await checkClaimQuotes(project, 'combat');
    expect(result.refusals[0]).toMatch(/has no "## Interpretation" section/);
  });

  it('parses nothing out of HTML comments', () => {
    const parsed = parseInterpretationQuotes(
      '## Interpretation\n<!-- 1. **not a claim**\n   > nor a quote\n   Source: x.md:1 -->\n',
    );
    expect(parsed).toEqual({ claims: [], questions: [] });
  });
});

describe('claimQuoteCheckCommand', () => {
  const exitCode = process.exitCode;
  afterEach(() => {
    process.exitCode = exitCode;
    vi.restoreAllMocks();
  });

  it('exits non-zero and explains every refusal', async () => {
    await writeChunk(`1. **Ties go against the attacker.**`);
    const errors: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((m: unknown) => void errors.push(String(m)));
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await claimQuoteCheckCommand('combat', { project });
    expect(process.exitCode).toBe(1);
    expect(errors.join('\n')).toMatch(/Claim 1 has no quoted passage/);
  });

  it('exits zero when every claim is backed, and prints the quotes as JSON without claim text', async () => {
    await writeChunk(`1. **Ties go against combatant 1 (paraphrase).**
   > Ties favour combatant 2
   Source: rulebook/08-combat.md §"The exchange"`);
    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((m: unknown) => void logs.push(String(m)));
    process.exitCode = 0;
    await claimQuoteCheckCommand('combat', { project, json: true });
    expect(process.exitCode).toBe(0);
    const out = JSON.parse(logs.join('\n'));
    expect(out.ok).toBe(true);
    expect(out.claims[0].quotes[0].quote).toBe('Ties favour combatant 2');
    expect(JSON.stringify(out)).not.toMatch(/paraphrase/);
  });

  it('refuses a slug that is a path', async () => {
    const errors: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((m: unknown) => void errors.push(String(m)));
    await claimQuoteCheckCommand('../combat', { project });
    expect(process.exitCode).toBe(1);
    expect(errors.join('\n')).toMatch(/is a path, not a name/);
  });

  it('explains a missing CHUNK.md', async () => {
    const errors: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((m: unknown) => void errors.push(String(m)));
    await claimQuoteCheckCommand('nope', { project });
    expect(process.exitCode).toBe(1);
    expect(errors.join('\n')).toMatch(/No CHUNK\.md at design\/chunks\/nope\/CHUNK\.md/);
  });
});

describe('claim-quote-check through the real CLI entry point', () => {
  vi.setConfig({ testTimeout: 60_000 });

  // One spawn: the refusal must survive the real entry point; in-process tests cover the exit-0 path (#340).
  it('is registered and exits 1 on an unquoted claim', async () => {
    await writeChunk(`1. **Ties go against combatant 1.**`);
    const refused = await spawnPipelineCli(['claim-quote-check', 'combat', '--project', project]);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toMatch(/Claim 1 has no quoted passage/);
  });
});

describe('the CHUNK.md template', () => {
  it('scaffolds an Interpretation the check refuses until a real quote and Source are written', async () => {
    const template = skillMarkdown('bs/templates/CHUNK.template.md');
    await write('design/chunks/combat/CHUNK.md', template);
    const refusals = (await checkClaimQuotes(project, 'combat')).refusals;
    expect(refusals).toHaveLength(1);
    expect(refusals[0]).toMatch(/no claims and no open questions/);
  });
});

describe('claim-quote-check: an unreadable CHUNK.md (#1110)', () => {
  it('names the file rather than calling it missing', async () => {
    const dir = tempTree('bs-claim-quotes-unreadable-');
    const chunk = join(dir, 'design', 'chunks', 'punch', 'CHUNK.md');
    await fs.mkdir(dirname(chunk), { recursive: true });
    await fs.symlink(chunk, chunk);
    await expect(claimQuoteCheckCommand('punch', { project: dir })).rejects.toThrow(`Could not read ${chunk} (ELOOP)`);
  });
});

describe('withoutQuotedPassages — the source text a claim quotes is not a citation (#1687)', () => {
  it('blanks only the quote lines of the claims in force it checks, keeping every line in place', () => {
    const text = [
      '# Chunk: sectors', // 1
      '',
      '## Interpretation',
      '',
      '1. **Ambrico City is a city.**', // 5
      '   > p.1: `Ambrico City,City,sectors/town---c.webp`',
      '   Source: rulebook/01-sectors.md §"Rows"',
      '2. **Retired.** [superseded by claim 3 — do not review]',
      '   > old `sectors/old.webp`',
      '   Source: rulebook/01-sectors.md §"Rows"', // 10
      '3. **Supersedes claim 2 in full.**',
      '   > p.1: `sectors/new.webp`',
      '   Source: rulebook/01-sectors.md §"Rows"',
      '### Notes',
      '> ran `../scripts/check.sh`', // 15
      'Source: rulebook/x.md §"X"',
      '',
      '## Notes',
      '> measured with `.boardsmith/scratch/probe.mjs`',
      'Source: rulebook/a.md §"A"', // 20
    ];
    const blanked = [...text];
    blanked[5] = '';
    blanked[11] = '';
    expect(withoutQuotedPassages(text.join('\n'))).toBe(blanked.join('\n'));
  });

  it('leaves a chunk with no Interpretation as it is', () => {
    const text = '# Chunk: x\n\n> see `a/b.png`\nSource: rulebook/a.md §"A"\n';
    expect(withoutQuotedPassages(text)).toBe(text);
  });
});
