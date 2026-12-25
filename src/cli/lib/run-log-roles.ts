import { ESCALATION_LADDER, type WorkRole, nextRole, rolesDispatchedAs } from './agent-roles.js';
import { ENTRY_NUMBER, type LedgerEntry, entryField, parseLedgerEntries } from './ledger-entries.js';
import { VERIFY_RESULT_FORMAT, type VerifyResult } from './verify-result.js';

interface RunLogRoleFinding {
  entry: string;
  kind: 'run-role' | 'review-round';
  detail: string;
}

export type VerifyOnFile = { file: string; result: VerifyResult | 'unreadable' } | { ambiguous: string[] } | undefined;

export type VerifyLookup = (commit: string) => VerifyOnFile;

const REVIEW_STEPS = ['redteam', 'audit', 'final-acceptance', 'cross-chunk'];
const REVIEW_LEVELS = ['light', 'full'];
const REVIEW_OUTCOMES = ['pending', 'clean', 'changes requested'];
const CHANGES_REQUESTED = 'changes requested';

// #454 first reached main in 8387a9a1; dispatches recorded before then carry no routing fields.
const ROUTING_REQUIRED_SINCE = Date.parse('2026-10-01T02:32:39Z') / 1000;

function historicalDispatch(entry: LedgerEntry, recordedAt: (line: number) => number | null): boolean {
  if (['Work', 'Role', 'Agent', 'Retry of', 'Designer answer'].some((field) => entryField(entry, field) !== undefined)) return false;
  const pipeline = entryField(entry, 'Pipeline');
  const dispatched = entryField(entry, 'Dispatched at');
  if (!pipeline?.value || dispatched === undefined) return false;
  return [entry.line, pipeline.line, dispatched.line].every((line) => {
    const time = recordedAt(line);
    return time !== null && time < ROUTING_REQUIRED_SINCE;
  });
}

type DispatchRole = WorkRole | 'second-opinion';
const DISPATCH_ROLES: readonly string[] = [...ESCALATION_LADDER, 'second-opinion'];

const FINISHED = ['done', 'closed'];
// A pending dispatch never returned (a crash), so the next dispatch of the same work at the same role resumes it.
const RESUMED = ['pending', 'gate'];

// A second-opinion reading is its own line of work, never a retry of the judgement reading nor it of that.
const lineOf = (work: string, role: DispatchRole | undefined) => (role === 'second-opinion' ? `${work} (second-opinion)` : work);

interface Dispatch {
  name: string;
  historical?: true;
  work?: string;
  role?: DispatchRole;
  outcome?: string;
  retryOf?: string;
  designerAnswer?: string;
  parent?: Dispatch;
  attempt: number;
  wrongRoleFor?: Failure;
}

interface Round {
  outcome?: string;
  linked: boolean;
}

interface Failure {
  name: string;
  failed: Dispatch;
  step?: string;
  answeredBy?: string;
}

interface RunLogEntry extends LedgerEntry {
  kind: 'Dispatch' | 'Review Round';
}

export function runLogEntries(text: string): RunLogEntry[] {
  const all = [
    ...parseLedgerEntries(text, 'Dispatch').map((e) => ({ ...e, kind: 'Dispatch' as const })),
    ...parseLedgerEntries(text, 'Review Round').map((e) => ({ ...e, kind: 'Review Round' as const })),
  ].sort((a, b) => a.line - b.line);
  return all.map((entry, i) => {
    const next = all[i + 1];
    if (next === undefined) return entry;
    return { ...entry, body: entry.body.split('\n').slice(0, next.line - entry.bodyLine).join('\n') };
  });
}

function valueOf(entry: LedgerEntry, field: string): string | undefined {
  const value = entryField(entry, field)?.value;
  return value === undefined || value === '' ? undefined : value;
}

const missing = (name: string, entry: LedgerEntry, field: string, what: string) =>
  `${name} (line ${entry.line}) has no "- ${field}:" field. Add ${what}.`;

const isTop = (role: DispatchRole) => role === 'judgement' || role === 'second-opinion';

function described(f: Failure): string {
  const role = f.failed.role ?? 'an unrecorded role';
  const at = f.step === undefined ? `${f.name} failed at ${role}` : `${f.name} asked for changes to ${f.failed.name}'s work at ${role}`;
  return f.failed.role !== undefined && isTop(f.failed.role) ? `${at}, the top role` : at;
}

const ASK_DESIGNER =
  'Stop and ask the designer, and dispatch nothing more for this work until they answer; the dispatch after their answer ' +
  'writes "Retry of: none" and records where the answer is in "- Designer answer:": "RULINGS.md Ruling N", "DECISIONS.md Decision N", ' +
  '"CHUNK.md Findings Ledger" for a triage recorded there, or "QUESTIONS.md Question N" for a question that has its answer.';

function retryRole(f: Failure): DispatchRole | undefined {
  const role = f.failed.role!;
  if (f.failed.attempt < 2) return role;
  return role === 'second-opinion' ? undefined : nextRole(role);
}

function howToRetry(f: Failure, role: DispatchRole): string {
  const failed = f.failed.role!;
  if (role === failed) {
    return (
      `It is its first failure there, so it gets one retry at the same role, ${role}, handed the failure output: dispatch that ` +
      `and write "Retry of: ${f.name}".`
    );
  }
  return (
    `Its work has now failed twice at ${failed}, so it goes one role up, ${role}: run \`npx --no-install boardsmith-pipeline agent ${failed} --escalate\`, ` +
    `dispatch the agent it prints, and write "Retry of: ${f.name}".`
  );
}

function movedUpEarly(f: Failure, role: DispatchRole): boolean {
  const failed = f.failed.role!;
  return f.failed.attempt < 2 && failed !== 'second-opinion' && role === nextRole(failed);
}

const CITED_QUESTION = new RegExp(`^QUESTIONS\\.md Question (${ENTRY_NUMBER})$`);

const RECORDED_ANSWER = new RegExp(
  `\\b(?:RULINGS\\.md Rulings? ${ENTRY_NUMBER}|DECISIONS\\.md Decisions? ${ENTRY_NUMBER}|CHUNK\\.md(?:'s)? Findings Ledger)\\b`,
);
const ANSWER_QUESTIONS = new RegExp(`\\bQUESTIONS\\.md Questions? (${ENTRY_NUMBER})\\b`, 'g');

const PLACEHOLDER = /^(?:none|pending|not|n\/a|tbd)\b/i;

const howToRecordAcceptance = (d: Dispatch) =>
  `Only if the designer, told once ${d.name} has returned that it moved up too early, accepted its work: record the question and ` +
  `their answer in QUESTIONS.md and add "- Designer answer: QUESTIONS.md Question N" to ${d.name}, naming that question.`;

const designerDecides = (f: Failure) => `${described(f)}, its second failure there. ${ASK_DESIGNER}`;

const unknownHistoricalRouting = (name: string) =>
  `${name} is historical and its routing is unknown. Record current work in a new dispatch with its actual Work, Role and Agent before retrying or reviewing it.`;

class RunLogChecker {
  private readonly reported: { finding: RunLogRoleFinding; wrongRoleFor?: Failure }[] = [];
  private readonly dispatches = new Map<string, Dispatch>();
  private readonly rounds = new Map<string, Round>();
  private readonly seenRounds = new Set<string>();
  private readonly failures = new Map<string, Failure>();
  private readonly newestFailuresByLine = new Map<string, Failure[]>();
  private readonly latestAtRole = new Map<string, Dispatch>();

  constructor(
    private readonly verifyOnFile: VerifyLookup,
    private readonly projectConfig: Record<string, unknown>,
    private readonly answeredQuestions: ReadonlySet<string>,
  ) {}

  // Entries are never edited, so a retry at the wrong role stops counting once its failure is settled.
  get findings(): RunLogRoleFinding[] {
    return this.reported.filter((r) => r.wrongRoleFor === undefined || !settled(r.wrongRoleFor)).map((r) => r.finding);
  }

  private designerAnswered(answer: string): boolean {
    if (PLACEHOLDER.test(answer)) return false;
    const plain = answer.replace(/`|## /g, '');
    return RECORDED_ANSWER.test(plain) || [...plain.matchAll(ANSWER_QUESTIONS)].some(([, id]) => this.answeredQuestions.has(id));
  }

  private designerAccepted(d: Dispatch): boolean {
    const question = CITED_QUESTION.exec(d.designerAnswer ?? '')?.[1];
    return d.outcome !== 'pending' && question !== undefined && this.answeredQuestions.has(question);
  }

  private report(entry: string, kind: RunLogRoleFinding['kind'], details: string[]): void {
    this.reported.push(...details.map((detail) => ({ finding: { entry, kind, detail } })));
  }

  private register(failure: Failure): void {
    this.failures.set(failure.name, failure);
    const work = failure.failed.work;
    if (work === undefined) return;
    this.addToLine(lineOf(work, failure.failed.role), failure);
    if (failure.step !== undefined) this.addToLine(failure.step === 'redteam' ? 're-investigate' : 'repair', failure);
  }

  private addToLine(line: string, failure: Failure): void {
    this.newestFailuresByLine.set(line, [failure, ...(this.newestFailuresByLine.get(line) ?? [])]);
  }

  dispatch(entry: LedgerEntry): void {
    const out: string[] = [];
    const d = this.readDispatch(entry, out);
    const problem = d.retryOf !== undefined ? this.namedRetryProblem(d) : this.unnamedRetryProblem(d);
    if (d.outcome === 'failed') this.register({ name: d.name, failed: d });
    this.dispatches.set(entry.id, d);
    if (d.work !== undefined) this.latestAtRole.set(`${d.work} at ${d.role}`, d);
    this.report(d.name, 'run-role', out);
    if (problem !== undefined) this.reported.push({ finding: { entry: d.name, kind: 'run-role', detail: problem }, wrongRoleFor: d.wrongRoleFor });
  }

  historicalDispatch(entry: LedgerEntry): void {
    this.dispatches.set(entry.id, { name: `Dispatch ${entry.id}`, historical: true, attempt: 1 });
  }

  private readDispatch(entry: LedgerEntry, out: string[]): Dispatch {
    const name = `Dispatch ${entry.id}`;
    const work = valueOf(entry, 'Work');
    if (work === undefined) out.push(missing(name, entry, 'Work', 'what was dispatched: build-chunk, a step name, or a short name for a bulk edit'));
    const role = readRole(name, entry, out);
    const agent = valueOf(entry, 'Agent');
    if (agent === undefined) {
      out.push(missing(name, entry, 'Agent', 'the agent type actually dispatched, as `npx --no-install boardsmith-pipeline agent <role>` printed it'));
    } else if (role !== undefined) {
      const fit = agentRoleProblem(name, role, agent, rolesDispatchedAs(this.projectConfig, agent));
      if (fit !== undefined) out.push(fit);
    }
    const retry = valueOf(entry, 'Retry of') ?? 'none';
    const of = /^(?:Dispatch|Review Round) \S+$/.exec(retry)?.[0];
    if (retry !== 'none' && of === undefined) {
      out.push(
        `${name} has "Retry of: ${retry}". Write "none", "Dispatch N" for the failed dispatch it retries, or ` +
          '"Review Round N" for the review round that asked for changes.',
      );
    }
    return {
      name,
      work,
      role,
      outcome: valueOf(entry, 'Outcome')?.split(/\s/)[0],
      retryOf: of,
      designerAnswer: valueOf(entry, 'Designer answer'),
      attempt: 1,
    };
  }

  private failureNamed(by: string, source: string): Failure | string {
    const [, kind, id] = /^(Dispatch|Review Round) (\S+)$/.exec(source)!;
    const entry = kind === 'Dispatch' ? this.dispatches.get(id) : this.rounds.get(id);
    if (entry === undefined) return `${by} retries ${source}, but there is no ${source} before it.`;
    if ('historical' in entry) return `${by} retries ${source}, but ${unknownHistoricalRouting(source)}`;
    return this.failures.get(source) ?? notAFailure(by, source, entry);
  }

  private namedRetryProblem(d: Dispatch): string | undefined {
    const failure = this.failureNamed(d.name, d.retryOf!);
    if (typeof failure === 'string') return failure;
    if (failure.answeredBy !== undefined) {
      return (
        `${d.name} retries ${failure.name}, but ${failure.name} was already answered by ${failure.answeredBy}. A failure is ` +
        `retried once; a dispatch that carries ${failure.answeredBy}'s work on after a gate or a crash ` +
        'writes "Retry of: none".'
      );
    }
    const failed = failure.failed;
    if (failed.role !== undefined && d.role !== undefined) {
      const role = retryRole(failure);
      if (role === undefined) return `${d.name} retries ${failure.name}, but ${designerDecides(failure)}`;
      const wrongRole = d.role === role ? undefined : this.wrongRoleProblem(d, failure, role);
      if (wrongRole !== undefined) {
        d.wrongRoleFor = failure;
        return wrongRole;
      }
      d.attempt = d.role === failed.role ? failed.attempt + 1 : 1;
    }
    failure.answeredBy = d.name;
    d.parent = failed;
    return undefined;
  }

  private wrongRoleProblem(d: Dispatch, failure: Failure, role: DispatchRole): string | undefined {
    const refusal = `${d.name} retries ${failure.name} at ${d.role}, but ${described(failure)}. ${howToRetry(failure, role)}`;
    if (!movedUpEarly(failure, d.role!)) return refusal;
    return this.designerAccepted(d) ? undefined : `${refusal} ${howToRecordAcceptance(d)}`;
  }

  private unnamedRetryProblem(d: Dispatch): string | undefined {
    if (d.work === undefined || d.role === undefined) return undefined;
    this.resume(d);
    const failure = this.newestFailuresByLine.get(lineOf(d.work, d.role))?.find((f) => !setAside(f.failed));
    if (failure === undefined || failure.answeredBy !== undefined || failure.failed.role === undefined) return undefined;
    const role = retryRole(failure);
    if (role !== undefined) return `${d.name} does "${d.work}" at ${d.role} after ${described(failure)}, without naming it. ${howToRetry(failure, role)}`;
    const unanswered = this.unansweredProblem(d, failure);
    if (unanswered !== undefined) return unanswered;
    failure.answeredBy = d.name;
    d.parent = failure.failed;
    return undefined;
  }

  private unansweredProblem(d: Dispatch, failure: Failure): string | undefined {
    const refusal = `${d.name} does "${d.work}" at ${d.role} after ${designerDecides(failure)}`;
    if (d.designerAnswer === undefined) return refusal;
    if (this.designerAnswered(d.designerAnswer)) return undefined;
    return `${refusal} Its "Designer answer: ${d.designerAnswer}" does not name a recorded answer; once there is one, correct that field in ${d.name}.`;
  }

  private resume(d: Dispatch): void {
    const previous = this.latestAtRole.get(`${d.work} at ${d.role}`);
    if (previous === undefined || setAside(previous) || !RESUMED.includes(previous.outcome ?? '')) return;
    d.parent = previous;
    d.attempt = previous.attempt;
  }

  round(entry: LedgerEntry): void {
    const name = `Review Round ${entry.id}`;
    if (this.seenRounds.has(entry.id)) {
      this.report(name, 'review-round', [`${name} (line ${entry.line}) is a round number used twice. Number the rounds 1, 2, 3 in order.`]);
      return;
    }
    this.seenRounds.add(entry.id);
    const out = reviewRoundProblems(name, entry);
    const reviewed = this.reviewedDispatch(name, entry, out);
    const round: Round = { outcome: valueOf(entry, 'Outcome'), linked: reviewed !== undefined };
    const verify = /^([0-9a-f]{7,64}) passed$/.exec(valueOf(entry, 'Verify') ?? '')?.[1];
    const onFile = verify === undefined ? undefined : verifyOnFileProblem(name, verify, this.verifyOnFile(verify));
    if (onFile !== undefined) out.push(onFile);
    if (round.outcome === CHANGES_REQUESTED && reviewed !== undefined) {
      this.register({ name, failed: reviewed, step: valueOf(entry, 'Step') });
    }
    this.rounds.set(entry.id, round);
    this.report(name, 'review-round', out);
  }

  private reviewedDispatch(name: string, entry: LedgerEntry, out: string[]): Dispatch | undefined {
    const value = valueOf(entry, 'Reviewed');
    if (value === undefined) {
      out.push(missing(name, entry, 'Reviewed', '"Dispatch N", the dispatch whose finished work this round reviews'));
      return undefined;
    }
    const id = /^Dispatch (\S+)$/.exec(value)?.[1];
    if (id === undefined) {
      out.push(`${name} has "Reviewed: ${value}". Write "Dispatch N", the dispatch whose finished work this round reviews.`);
      return undefined;
    }
    const reviewed = this.dispatches.get(id);
    if (reviewed === undefined) {
      out.push(`${name} reviews Dispatch ${id}, but there is no Dispatch ${id} before it. A round is recorded after the work it reviews.`);
      return undefined;
    }
    if (reviewed.historical) {
      out.push(`${name} reviews ${reviewed.name}, but ${unknownHistoricalRouting(reviewed.name)}`);
      return undefined;
    }
    const outcome = reviewed.outcome ?? 'missing';
    if (!FINISHED.includes(outcome)) {
      out.push(
        `${name} reviews ${reviewed.name}, whose Outcome is ${outcome}: only work that finished and passed its ` +
          'checks is reviewed. A failed dispatch is retried, never reviewed.',
      );
    }
    const later = this.finishedCarryingOn(reviewed);
    if (later !== undefined) {
      out.push(
        `${name} reviews ${reviewed.name}, but ${later.name} carried its work on and finished, so it is the latest dispatch that ` +
          `changed the work. Write "Reviewed: ${later.name}".`,
      );
      return undefined;
    }
    return reviewed;
  }

  private finishedCarryingOn(d: Dispatch): Dispatch | undefined {
    return [...this.dispatches.values()].filter((x) => FINISHED.includes(x.outcome ?? '') && lineage(x).slice(1).includes(d)).at(-1);
  }
}

function readRole(name: string, entry: LedgerEntry, out: string[]): DispatchRole | undefined {
  const role = valueOf(entry, 'Role');
  if (role === undefined) {
    out.push(missing(name, entry, 'Role', 'the role the work was dispatched as: mechanical, bounded, judgement or second-opinion'));
  } else if (role === 'review') {
    out.push(
      `${name} has "Role: review", but reviewers are recorded in a "### Review Round N" entry, not as a dispatch. ` +
        'Move it to a review round with the verify result it started from.',
    );
  } else if (!DISPATCH_ROLES.includes(role)) {
    out.push(`${name} has "Role: ${role}", which is not a role that does work: mechanical, bounded, judgement or second-opinion.`);
  } else {
    return role as DispatchRole;
  }
  return undefined;
}

// An agent mapped to no role is let through, so a remap never invalidates an old run log (#710).
function agentRoleProblem(name: string, role: DispatchRole, agent: string, mapped: string[]): string | undefined {
  if (mapped.length === 0 || mapped.includes(role)) return undefined;
  return (
    `${name} has "Role: ${role}" but "Agent: ${agent}", the agent this project dispatches as the ${mapped.join(' and ')} ` +
    `role${mapped.length > 1 ? 's' : ''}, not as ${role}. Record the role the work was dispatched as, or, if ${role} was ` +
    `right, run \`npx --no-install boardsmith-pipeline agent ${role}\` and dispatch the agent it prints.`
  );
}

function notAFailure(by: string, source: string, entry: Dispatch | Round): string {
  const only = 'Only a failed dispatch, or a review round that asked for changes, is retried.';
  const outcome = entry.outcome ?? 'missing';
  if ('name' in entry) return `${by} retries ${source}, but ${source} did not fail (Outcome: ${outcome}). ${only}`;
  if (entry.outcome === CHANGES_REQUESTED && !entry.linked) {
    return `${by} retries ${source}, which does not name the dispatch it reviewed, so the role that failed is unknown. Fix its "- Reviewed:" line.`;
  }
  return `${by} retries ${source}, but ${source} did not ask for changes (Outcome: ${outcome}). ${only}`;
}

function lineage(d: Dispatch): Dispatch[] {
  const chain: Dispatch[] = [];
  for (let at: Dispatch | undefined = d; at !== undefined; at = at.parent) chain.push(at);
  return chain;
}

function settled(f: Failure): boolean {
  return f.answeredBy !== undefined || abandoned(f.failed);
}

function abandoned(d: Dispatch): boolean {
  return lineage(d).some((x) => x.wrongRoleFor !== undefined && settled(x.wrongRoleFor));
}

const setAside = (d: Dispatch) => d.wrongRoleFor !== undefined || abandoned(d);

const GATE = 'A review round starts only once `npx --no-install boardsmith-pipeline review-gate <slug>` is open';

interface RoundField {
  field: string;
  add: string;
  check?: (value: string) => string | undefined;
}

const ROUND_FIELDS: RoundField[] = [
  {
    field: 'Step',
    add: `the review step: ${REVIEW_STEPS.join(', ')}`,
    check: (v) => (REVIEW_STEPS.includes(v) ? undefined : 'which is not a review step: redteam, audit, final-acceptance or cross-chunk.'),
  },
  {
    field: 'Level',
    add: 'light or full, as `npx --no-install boardsmith-pipeline review-gate` printed it',
    check: (v) =>
      REVIEW_LEVELS.includes(v)
        ? undefined
        : 'Write light or full, as `npx --no-install boardsmith-pipeline review-gate` printed it; a change review-gate sized "none" has no review round.',
  },
  {
    field: 'Verify',
    add: `the verify result the round started from, "<commit> passed". ${GATE}`,
    check: (v) =>
      /^[0-9a-f]{7,64} passed$/.test(v)
        ? undefined
        : `which is not a passing verify result ("<commit> passed"). ${GATE}, which needs a passing \`boardsmith verify\` for the commit under review.`,
  },
  { field: 'Agents', add: 'the agent types dispatched for the round' },
  {
    field: 'Outcome',
    add: 'pending, clean or changes requested',
    check: (v) => (REVIEW_OUTCOMES.includes(v) ? undefined : 'which must be pending, clean or changes requested.'),
  },
];

function reviewRoundProblems(name: string, entry: LedgerEntry): string[] {
  return ROUND_FIELDS.flatMap(({ field, add, check }) => {
    const value = valueOf(entry, field);
    if (value === undefined) return [missing(name, entry, field, add)];
    const wrong = check?.(value);
    if (wrong === undefined) return [];
    return [`${name} has "${field}: ${value}"${wrong.startsWith('which') ? ', ' : '. '}${wrong}`];
  });
}

function verifyOnFileProblem(name: string, commit: string, found: VerifyOnFile): string | undefined {
  if (found === undefined) return undefined;
  const says = `${name} says "Verify: ${commit} passed", but`;
  if ('ambiguous' in found) {
    return `${says} that commit matches more than one verify result in .boardsmith/verify/ (${found.ambiguous.join(', ')}). Write the commit as review-gate printed it.`;
  }
  if (found.result === 'unreadable') {
    return `${says} its verify result (${found.file}) could not be read. Run \`boardsmith verify\` on that commit again to rewrite it.`;
  }
  if (found.result.format !== VERIFY_RESULT_FORMAT) return undefined;
  const why = !found.result.passed ? 'failed' : !found.result.cleanTree ? 'ran while the tree had uncommitted changes' : undefined;
  if (why === undefined) return undefined;
  return (
    `${says} the latest verify of that commit (${found.file}) ${why}. Run \`boardsmith verify\` on that commit again; ` +
    'a review round stands on a passing verify on a clean tree, and the latest clean run of a commit is the one that counts.'
  );
}

const roundCommit = (e: LedgerEntry) => /^([0-9a-f]{7,64}) passed$/.exec(valueOf(e, 'Verify') ?? '')?.[1];

export function reviewRoundVerifies(text: string): { round: string; commit: string }[] {
  return runLogEntries(text)
    .filter((e) => e.kind === 'Review Round')
    .flatMap((e) => {
      const commit = roundCommit(e);
      return commit === undefined ? [] : [{ round: e.id, commit }];
    });
}

export function reviewScope(text: string, logName: string): { since?: { round: string; commit: string }; roles: string[] } {
  const entries = runLogEntries(text);
  let start = 0;
  let since: { round: string; commit: string } | undefined;
  entries.forEach((e, i) => {
    if (e.kind !== 'Review Round') return;
    const round = `Review Round ${e.id}`;
    const commit = roundCommit(e);
    if (commit === undefined) {
      throw new Error(
        `${logName}: ${round} has no "- Verify: <commit> passed" line, so what it reviewed is unknown. ` +
          'Run `npx --no-install boardsmith-pipeline ledger-check` and fix what it names.',
      );
    }
    if (valueOf(e, 'Outcome') === 'pending') return;
    since = { round, commit };
    start = i + 1;
  });
  const roles = entries.slice(start).filter((e) => e.kind === 'Dispatch').map((e) => valueOf(e, 'Role') ?? 'unrecorded');
  return { since, roles };
}

export function checkRunLogRoles(
  text: string,
  verifyOnFile: VerifyLookup,
  projectConfig: Record<string, unknown>,
  recordedAt: (line: number) => number | null = () => null,
  answeredQuestions: ReadonlySet<string> = new Set(),
): RunLogRoleFinding[] {
  const checker = new RunLogChecker(verifyOnFile, projectConfig, answeredQuestions);
  for (const entry of runLogEntries(text)) {
    if (entry.kind === 'Dispatch' && historicalDispatch(entry, recordedAt)) checker.historicalDispatch(entry);
    else if (entry.kind === 'Dispatch') checker.dispatch(entry);
    else checker.round(entry);
  }
  return checker.findings;
}
