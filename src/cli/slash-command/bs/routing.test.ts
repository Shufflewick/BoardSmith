import { describe, expect, it } from 'vitest';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { SKILL_NAMES } from '../../commands/skills-command.js';
import { flat, SKILL_FILES, skillMarkdown } from '../skill-markdown.test-helper.js';

const BS_DIR = fileURLToPath(new URL('.', import.meta.url));

const read = (file: string) => skillMarkdown(`bs/${file}`);
const ENTRY_POINTS = SKILL_NAMES.map((name) => `${name.replace(/^bs-/, '')}.md`);

const ROUTING_FILES = [
  'routing.md',
  ...ENTRY_POINTS,
  ...readdirSync(BS_DIR + 'build').filter((f) => f.endsWith('.md')).map((f) => `build/${f}`),
  ...readdirSync(BS_DIR + 'orchestrate').filter((f) => f.endsWith('.md')).map((f) => `orchestrate/${f}`),
  'state-machine.md',
  'templates/RUN-LOG.template.md',
  ...readdirSync(BS_DIR + 'verify').filter((f) => f.endsWith('.md')).map((f) => `verify/${f}`),
];

const POINTER =
  'Which role does each piece of work, when review may start, and what happens when a step fails: ' +
  '`${CLAUDE_SKILL_DIR}/../bs-shared/routing.md`, the one authority.';

function routingSays(...patterns: RegExp[]): void {
  const routing = flat(read('routing.md'));
  for (const pattern of patterns) expect(routing).toMatch(pattern);
}

function allSkillFiles(dir = ''): string[] {
  return readdirSync(BS_DIR + dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? allSkillFiles(`${dir}${e.name}/`) : e.name.endsWith('.md') ? [`${dir}${e.name}`] : [],
  );
}

const ROLE_NAMES = '(?:mechanical|bounded|judgement|review|second-opinion)';

const NAMES_ROLE = new RegExp(`npx --no-install boardsmith-pipeline agent ${ROLE_NAMES}\\b|\`${ROLE_NAMES}\` role`);

function dispatchSites(text: string): Array<{ paragraph: string; at: string }> {
  const keep = new RegExp(`^\`(?:npx --no-install boardsmith-pipeline agent )?${ROLE_NAMES}\`$`);
  const prose = text.replace(/^```[\s\S]*?^```$/gm, '').replace(/`[^`\n]*`/g, (code) => (keep.test(code) ? code : '`code`'));
  const verb = /(^|[^\w-])((?:re-)?[Dd]ispatch(?:es)?|(?:is|are) dispatched(?:, in turn,)? to)(?=[\s*])(?!\s+(?:prompts?|templates?|payloads?|handshakes?|briefs?|entry|entries|tokens?)\b)/g;
  const notAVerb = /(?:\b(?:a|an|the|each|every|one|this|that|its|no|per|any|first|second|third|never|not)|`)\s*$/i;
  const object = /^(?![\s*]*(?:no|nothing)\b)(?!\s+[A-Z0-9]\b)[^.;:!?]{0,90}?\b(?:sub-?agents?|agents?|lens(?:es)?|enumerators?|refuters?|reconciler|adversary|reviewers?)\b/;
  const sites: Array<{ paragraph: string; at: string }> = [];
  for (const paragraph of prose.split(/\n\s*\n/).map(flat).filter((p) => !p.startsWith('#'))) {
    for (const m of paragraph.matchAll(verb)) {
      if (notAVerb.test(paragraph.slice(0, m.index + m[1].length))) continue;
      if (!object.test(paragraph.slice(m.index + m[0].length))) continue;
      sites.push({ paragraph, at: paragraph.slice(Math.max(0, m.index - 40), m.index + 100) });
    }
  }
  return sites;
}

function handshakeTokens(): string[] {
  const tokens = allSkillFiles().flatMap((file) =>
    [...flat(read(file)).matchAll(/contains the exact token `(BS-[A-Z0-9-]+)`/g)].map((m) => m[1]),
  );
  return [...new Set(tokens)].sort();
}

const MODEL_NAME = /\b(haiku|sonnet|opus|fable)\b/i;

function section(text: string, heading: string): string {
  const start = text.indexOf(`## ${heading}`);
  if (start < 0) return '';
  const next = text.indexOf('\n## ', start + 3);
  return text.slice(start, next < 0 ? undefined : next);
}

function workPackageTemplates(text: string): string[] {
  return [...text.matchAll(/^```\n(Work package: \{slug\}\n[\s\S]*?)^```$/gm)].map((m) => m[1]);
}

describe('roles, never models (#454)', () => {
  it('every entry-point skill has a Model Routing section that points at routing.md in one line, and copies nothing from it', () => {
    for (const file of ENTRY_POINTS) {
      const routing = section(read(file), 'Model Routing');
      expect(routing, `${file} must have a "## Model Routing" section`).not.toBe('');
      expect(flat(routing), `${file} Model Routing must open with the one-line pointer`).toContain(POINTER);
      expect(routing, `${file} must not restate routing.md`).not.toContain('The `bs-` skills name roles, never models.');
      expect(routing).not.toMatch(MODEL_NAME);
    }
  });

  it('no file that dispatches or routes chunk work names a model, or dispatches general-purpose', () => {
    for (const file of ROUTING_FILES) {
      const text = read(file);
      expect(text, `${file} must not name a model`).not.toMatch(MODEL_NAME);
      expect(text, `${file} must dispatch a role's agent, not general-purpose`).not.toContain('general-purpose');
    }
  });

  it('every dispatch site names the role whose agent it dispatches, in the paragraph that dispatches', () => {
    const unnamed = allSkillFiles()
      .filter((file) => file !== 'routing.md')
      .flatMap((file) => dispatchSites(read(file)).filter((site) => !NAMES_ROLE.test(site.paragraph)).map((site) => `${file}: ...${site.at}...`));
    expect(unnamed, 'each of these dispatches names no role: add `npx --no-install boardsmith-pipeline agent <role>` or "the `<role>` role"').toEqual([]);
  });

  it('the dispatch-site check finds an unnamed dispatch, and passes one that names its role', () => {
    const unnamed = dispatchSites('For each pending range, dispatch one subagent. Copy the pointer block.');
    expect(unnamed).toHaveLength(1);
    expect(NAMES_ROLE.test(unnamed[0].paragraph)).toBe(false);
    const named = dispatchSites('Dispatch one subagent per range, as the agent `npx --no-install boardsmith-pipeline agent judgement` names.');
    expect(named).toHaveLength(1);
    expect(NAMES_ROLE.test(named[0].paragraph)).toBe(true);
    expect(dispatchSites('This skill dispatches no agent, and the raw dispatch prompt names the subagent. Dispatch N records it.')).toEqual([]);
    expect(dispatchSites('## Dispatch the lenses\n\nThe `judgement` role reads it.')).toEqual([]);
  });

  it('no skill dispatches a generic Task-tool subagent, which names no role', () => {
    for (const file of allSkillFiles()) {
      expect(flat(read(file)), `${file} must dispatch a role's agent, not a Task-tool subagent`).not.toMatch(/\bTask[- ]tool\b|\bTask subagent\b/);
    }
  });

  it('routing.md\'s step table gives a role to every handshake-token dispatch a subagent contract defines', () => {
    const table = section(read('routing.md'), 'Which Role Each Step Uses');
    const tokens = handshakeTokens();
    expect(tokens).toEqual([
      'BS-CLASSIFY-V1',
      'BS-DISPATCH-V3',
      'BS-ENUMERATE-V1',
      'BS-EXAMPLE-EXTRACT-V1',
      'BS-EXAMPLE-TRANSLATE-V1',
      'BS-RECONCILE-V1',
      'BS-RULING-RECHECK-V1',
    ]);
    for (const token of tokens) {
      const row = table.split('\n').find((line) => line.startsWith('|') && line.includes(token));
      expect(row, `routing.md's step table must have a row for ${token}`).toBeDefined();
      expect(row!, `the ${token} row must name a role`).toMatch(new RegExp(`\\| \`${ROLE_NAMES}\``));
    }
    for (const work of ['`re-investigate`', 'follow-up']) {
      expect(table, `routing.md's step table must have a row for ${work}`).toContain(work);
    }
  });

  it('routing.md says to dispatch the agent `boardsmith-pipeline agent <role>` prints, mapped in boardsmith.json or the bs- default', () => {
    const routing = flat(read('routing.md'));
    expect(routing).toContain('npx --no-install boardsmith-pipeline agent <role>');
    expect(routing).toContain('"agents": { "judgement": "senior", "review": "reviewer" }');
    expect(routing).toContain('`bs-<role>`');
    expect(routing).toMatch(/Nothing is detected or guessed/);
  });

  it('every skill that dispatches checks, before anything else, that its harness can start every role agent (#2122)', () => {
    const CHECK = 'run `npx --no-install boardsmith-pipeline agents-check` before this skill dispatches anything';
    for (const file of ENTRY_POINTS.filter((f) => !['create-game.md', 'check-status.md', 'ingest-rules.md'].includes(f))) {
      expect(flat(section(read(file), 'Model Routing')), file).toContain(`On entry, ${CHECK}`);
    }
    expect(flat(section(read('ingest-rules.md'), 'Model Routing'))).toContain(`In Step 0's cases 3 and 4, on entry, ${CHECK}`);
    routingSays(
      /## Before the First Dispatch.*npx --no-install boardsmith-pipeline agents-check/,
      /When it refuses, it names the harness and the missing agents: stop, dispatch nothing/,
      /--harness claude.*--harness codex.*--harness antigravity/,
    );
  });

  it('a new game runs no installed BoardSmith command before `npm install`, then checks the role agents first (#2251)', () => {
    const commands = [...read('ingest/scaffold.md').matchAll(/^ *```bash\n([\s\S]*?)^ *```/gm)]
      .flatMap(([, block]) => block.split('\n').map((line) => line.trim()).filter(Boolean));
    const installed = (command: string) => /^(boardsmith|npx boardsmith|npx --no-install) /.test(command);
    const install = commands.indexOf('npm install');
    expect(install, 'scaffold.md must run npm install').toBeGreaterThan(-1);
    expect(commands.slice(0, install).filter(installed), 'BoardSmith is not in the new game yet').toEqual([]);
    expect(commands[install + 1]).toMatch(/^npx --no-install boardsmith-pipeline agents-check\b/);
    expect(flat(section(read('ingest-rules.md'), 'Model Routing'))).toContain('In cases 1 and 2, Step 1 runs it right after `npm install`');
  });

  it.each(SKILL_FILES)('%s runs BoardSmith with npx, as a new author has it only in the game (#2255)', (file) => {
    const text = skillMarkdown(file);
    const fenced = [...text.matchAll(/^ *```[\s\S]*?^ *```/gm)].flatMap(([block]) => block.match(/(?:^ *(?:\$ )?|&& *)boardsmith [a-z].*/gm) ?? []);
    // Each step and paragraph on one line; a command only named, as in "`boardsmith test` checks this", may stay bare.
    const lines = text.replace(/\n(?!\s*\n| *(?:\d+\.|[-*]) ) */g, ' ');
    const told = /(?:^ *\d+\. (?:\*\*)?(?:[^`\n]*\*\* — )?|\b(?:[Rr]un|[Tt]hen|[Ww]ith|again in) )`boardsmith [^`]*`|`boardsmith [^`]*` as the last command/gm;
    expect([...fenced, ...(lines.match(told) ?? [])], 'write `npx boardsmith <command>`').toEqual([]);
  });

  it('the chunk dispatch sends a whole chunk to the judgement role\'s agent, and every brief starts with the work package', () => {
    const dispatch = flat(read('orchestrate/chunk-dispatch.md'));
    expect(dispatch).toContain('npx --no-install boardsmith-pipeline agent judgement');
    expect(dispatch).toMatch(/first line of the brief is `Work package: <slug>`/);
    expect(flat(read('routing.md'))).toMatch(/The first line of every dispatch prompt, in every `bs-` skill, is: ``` Work package: <id> ```/);
  });

  it('no role agent\'s prompt forbids a file the skills tell that role to write (#2126)', () => {
    const backticked = (text: string) => [...text.matchAll(/`([^`]+\.md)`/g)].map((m) => m[1]);
    const forbidden = (role: string) => {
      const ban = /never write to ((?:`[^`]+`(?:,? or |, )?)+)/.exec(flat(skillMarkdown(`agents/bs-${role}.md`)));
      expect(ban, `bs-${role}.md must list the files it never writes as "never write to ..."`).not.toBeNull();
      return backticked(ban![1]);
    };
    expect(forbidden('mechanical')).toEqual(['RULINGS.md', 'DECISIONS.md']);
    expect(flat(section(read('build/build.md'), 'Decisions — Append to DECISIONS.md'))).toMatch(/is appended to `DECISIONS.md` as it is made/);
    expect(forbidden('bounded')).not.toContain('DECISIONS.md');
  });
});

const HARNESS_ONLY = [
  { pattern: /(^|[^\w.\/}$-])\/bs-[a-z]/m, fix: 'name the skill without a slash, such as `bs-build-chunk`' },
  { pattern: /\/clear\b/, fix: 'say "start a fresh session"' },
  { pattern: /\bAgent tool\b/, fix: 'say "start a fresh agent of the type the command printed"' },
];

const harnessOnlyWording = (text: string): string[] =>
  HARNESS_ONLY.filter(({ pattern }) => pattern.test(text)).map(({ fix }) => fix);

describe('the skill text works in every harness the skills install into (#2123)', () => {
  it('no skill or role agent file uses a Claude Code slash command or tool name', () => {
    const found = SKILL_FILES.flatMap((file) => harnessOnlyWording(skillMarkdown(file)).map((fix) => `${file}: ${fix}`));
    expect(found, 'Codex and Antigravity have no slash commands or Agent tool').toEqual([]);
  });

  it('refuses a slash invocation, /clear and the Agent tool, and passes a skill path', () => {
    expect(harnessOnlyWording('Run `/bs-build-chunk` next.')).toHaveLength(1);
    expect(harnessOnlyWording('/bs-ingest-rules [path-to-rulebook]')).toHaveLength(1);
    expect(harnessOnlyWording('after a `/clear`')).toHaveLength(1);
    expect(harnessOnlyWording('Dispatch with the Agent tool')).toHaveLength(1);
    expect(harnessOnlyWording('read `${CLAUDE_SKILL_DIR}/../bs-build-chunk/SKILL.md`, then run `bs-build-game`')).toEqual([]);
  });
});

describe('no model review before verify (#454)', () => {
  it('build-chunk and build-game refuse a review step without a passing verify, through review-gate, and say to run boardsmith verify', () => {
    for (const file of ['build-chunk.md', 'build-game.md']) {
      const text = flat(read(file));
      expect(text, file).toContain('npx --no-install boardsmith-pipeline review-gate <slug>');
      expect(text, file).toMatch(/No review step starts until/);
      expect(text, file).toContain('npx boardsmith verify --chunk <slug>');
    }
  });

  it('every review step runs review-gate before it dispatches a reviewer', () => {
    for (const file of ['build/redteam.md', 'build/audit.md', 'build/final-acceptance.md', 'build/design-review.md']) {
      expect(flat(read(file)), file).toContain('npx --no-install boardsmith-pipeline review-gate');
    }
  });

  it('every review prompt starts with the work package, states the fast checks are done, carries the verify result, and lists only judgement checks', () => {
    const expected = {
      'build/redteam.md': 2,
      'build/audit.md': 5,
      'build/final-acceptance.md': 1,
      'build/design-review.md': 1,
    };
    for (const [file, count] of Object.entries(expected)) {
      const templates = workPackageTemplates(read(file));
      expect(templates, `${file} must have ${count} review prompt(s) starting "Work package: {slug}"`).toHaveLength(count);
      for (const template of templates) {
        const text = flat(template);
        expect(text, file).toContain('The fast checks are done.');
        expect(text, file).toContain('{verifyResult}');
        expect(text, file).toMatch(/Judgement checks \(the only ones you make\):/);
        expect(text, file).not.toMatch(/\b(run|re-run) (the full suite|the suite|typecheck|boardsmith test|boardsmith verify)\b/i);
      }
    }
  });

  it('the size rule and the light review are review-gate\'s, and only a mechanical change may skip review', () => {
    const routing = flat(read('routing.md'));
    expect(routing).toMatch(/review-gate reads what is under review from the chunk's run log/);
    for (const file of allSkillFiles()) expect(read(file), file).not.toMatch(/--work-role|review-gate[^\n]*--since/);
    expect(routing).toMatch(/Work by the `bounded` or `judgement` role is always reviewed in full/);
    expect(routing).toMatch(/A \*\*light\*\* review is one agent of the step's review role/);
  });
});

describe('a failed step: one retry at the same role, then one role up, then the designer (#454)', () => {
  it('routing.md retries a first failure at the same role, moves a second one role up with `boardsmith-pipeline agent --escalate`, and sends a second failure at judgement to the designer', () => {
    routingSays(
      /\*\*A first failure at a role is retried once at that same role\.\*\*.*handed the failed attempt's report and the failure output/,
      /\*\*A second failure at that role moves the work one role up\.\*\* ```bash npx --no-install boardsmith-pipeline agent <the role that failed twice> --escalate ```/,
      /`mechanical`, then `bounded`, then `judgement`/,
      /\*\*A second failure at `judgement` goes to the designer\.\*\*.*\*\*stops and asks the designer\*\*/,
      /no work gets a third attempt at one role/,
    );
  });

  it('names no exceptions: every step, the claims, the red team and a refused page range included, follows the one rule', () => {
    for (const file of ROUTING_FILES) {
      const text = flat(read(file));
      expect(text, file).not.toMatch(/named exception|one more `?judgement`? round|quote-fix|Escalated from/);
    }
    const agents = readdirSync(BS_DIR + '../agents').filter((f) => f.endsWith('.md')).map((f) => `../agents/${f}`);
    for (const file of ['build-chunk.md', 'state-machine.md', ...agents]) {
      const text = flat(read(file));
      expect(text, file).not.toMatch(/one role above the work that failed|another role failed|the bounded role failed\b(?! twice)/);
    }
    expect(flat(read('state-machine.md'))).toMatch(/Any step that has failed twice at the `judgement` role/);
    routingSays(
      /A step fails when its verify fails, when a check run on its return refuses its work \(`npx --no-install boardsmith-pipeline claim-quote-check` refusing the claims an `investigate` or `re-investigate` wrote, `npx --no-install boardsmith-pipeline verify-run-record` refusing a page range it transcribed\), or when its reviewer asks for changes/,
      /That is the claims' one retry at `judgement`: if the check refuses again, or the red team then refutes them, the designer decides/,
      /gets one `re-investigate` at `judgement`, the claims' one retry/,
      /a page range `verify-run-record` refuses is transcribed once more at `judgement`, then goes to the designer/,
    );
    expect(flat(read('build/redteam.md'))).toMatch(/maximum ONE re-investigate round\. It is dispatched at the `judgement` role again, the claims' one retry \(`routing\.md`\)/);
    expect(flat(read('build/repair.md'))).toMatch(/at the role that last changed the work on its first failure there, and one role up on its second/);
    expect(flat(read('state-machine.md'))).toContain('Maximum **3 audit rounds** per chunk.');
    for (const file of ['build/investigate.md', 'build/redteam.md']) {
      expect(flat(read(file)), file).toMatch(/one retry at the `judgement` role.*handed only the refusals.*then the designer/);
    }
    expect(flat(read('build-game.md'))).toMatch(
      /On its first failure there, re-dispatch the chunk once at `judgement`.*`Retry of:`.*on a second, stop and put it to the designer/,
    );
    expect(flat(read('verify/staging-dispatch.md'))).toMatch(
      /transcribed once more, dispatched to the `judgement` role again: its one retry \(`routing\.md` "When a Step Fails"\).*`Retry of: Dispatch N`.*stop and ask the designer/,
    );
  });

  it('a build waits for test: its Outcome stays pending until the done gate, then fails naming the check, and the judgement build names it', () => {
    const test = flat(read('build/test.md'));
    expect(test).toMatch(/stays `Outcome: pending` \(with `Finished at: pending`\) until this step's done gate answers/);
    expect(test).toMatch(/`Outcome: failed`, with the check that failed in its Detail/);
    expect(test).toMatch(/`Retry of: Dispatch N`, naming the failed build/);
    expect(flat(read('templates/RUN-LOG.template.md'))).toMatch(/A `build` dispatch's Outcome and Finished at stay `pending` until `test`'s done gate answers/);
  });

  it('a dispatch that carries on after a gate or a crash keeps its role, writes Retry of: none, and is the attempt it resumes', () => {
    expect(flat(read('templates/RUN-LOG.template.md'))).toMatch(
      /Retry of: none, also when this dispatch carries on one that stopped at a gate or a crash/,
    );
    routingSays(/a dispatch that never returned \(a crash or a fresh session\) are not failures: the re-dispatch after them keeps its role, writes `Retry of: none`, and is the attempt it resumes, so a resumed retry is still the one retry/);
  });
});

describe('the run log records role, agent, review rounds and the verify each round started from (#454)', () => {
  it('RUN-LOG.template.md documents every field', () => {
    const template = read('templates/RUN-LOG.template.md');
    for (const field of ['Work:', 'Role:', 'Agent:', 'Retry of:', 'Designer answer:', '### Review Round N', 'Reviewed:', 'Level:', 'Verify:', 'Agents:']) {
      expect(template, `RUN-LOG.template.md must document \`${field}\``).toContain(field);
    }
    expect(flat(template)).toMatch(/the verify result the round started from/);
    expect(flat(template)).toMatch(/"Review Round M" for the review round that asked for changes/);
  });

  it('lets a whole chunk fail: `failed` is in the whole-chunk Outcome list, as chunk-dispatch.md and build-game.md use it', () => {
    const outcomes = /- Outcome: ([^;]*) for a whole chunk/.exec(flat(read('templates/RUN-LOG.template.md')))?.[1] ?? '';
    expect(outcomes.split(' | ')).toContain('failed');
  });

  it('ingest-rules and verify-game log their dispatches in a run log of their own, checked like chunk work', () => {
    const routing = flat(read('routing.md'));
    expect(routing).toContain('`design/run-log/ingest-rules.md`');
    expect(routing).toContain('`design/run-log/verify-game.md`');
    expect(routing).toMatch(/`Reviewed: Dispatch N`/);
    expect(routing).toMatch(/`Retry of: Review Round N`/);
    expect(routing).toMatch(/`Designer answer:`/);
    for (const [file, log] of [['ingest-rules.md', 'ingest-rules'], ['verify-game.md', 'verify-game']]) {
      expect(flat(read(file)), file).toContain(`\`design/run-log/${log}.md\``);
    }
  });
});
