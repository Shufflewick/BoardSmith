import { sha256Hex } from './hash.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fallowCommandLine, runToolCapturingStdout } from './run-tool.js';

// Fallow reports a duplicate export only when two of its files are in scope, so this sweeps the whole repo and files issues instead of gating (#265).

export interface DuplicateExportFinding {
  name: string;
  locations: { path: string; line: number }[];
}

export interface FiledIssue {
  number: number;
  state: string;
}

export interface IssueTracker {
  find: (fingerprint: string) => Promise<FiledIssue | undefined>;
  create: (title: string, body: string) => Promise<number>;
}

type ScanDuplicateExports = (cwd: string) => Promise<{ code: number; stdout: string }>;

const DEAD_CODE_BASELINE_FILE = '.fallow-dead-code-baseline.json';

export const SWEEP_FINGERPRINT_PREFIX = 'bsdupexport';

export const SWEEP_LABEL = 'duplicate-export-sweep';

const scanWithFallow: ScanDuplicateExports = (cwd) =>
  runToolCapturingStdout(
    'fallow',
    [
      '--baseline',
      DEAD_CODE_BASELINE_FILE,
      '--format',
      'json',
      '--quiet',
      'dead-code',
      '--duplicate-exports',
    ],
    { cwd },
  );

export function baselineKey(finding: DuplicateExportFinding): string {
  const files = [...new Set(finding.locations.map((location) => location.path))].sort();
  return [finding.name, ...files].join('|');
}

export function fingerprintOf(key: string): string {
  return SWEEP_FINGERPRINT_PREFIX + sha256Hex(key).slice(0, 16);
}

const describeLocations = (finding: DuplicateExportFinding): string[] =>
  finding.locations.map((location) => `${location.path}:${location.line}`);

function parseFindings(stdout: string): DuplicateExportFinding[] | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return undefined;
  }
  const raw = (parsed as { duplicate_exports?: unknown } | null)?.duplicate_exports;
  if (!Array.isArray(raw)) return undefined;

  const findings: DuplicateExportFinding[] = [];
  for (const entry of raw as {
    export_name?: unknown;
    locations?: { path?: unknown; line?: unknown }[];
  }[]) {
    if (typeof entry.export_name !== 'string' || !Array.isArray(entry.locations)) return undefined;
    const locations = entry.locations.map((location) => ({
      path: String(location.path),
      line: Number(location.line),
    }));
    findings.push({ name: entry.export_name, locations });
  }
  return findings;
}

export function issueTitle(finding: DuplicateExportFinding): string {
  const files = [...new Set(finding.locations.map((location) => location.path))];
  return `${finding.name} is exported from ${files.length} files, so an importer cannot tell which one it got`;
}

export function issueBody(finding: DuplicateExportFinding): string {
  const key = baselineKey(finding);
  return [
    `\`${finding.name}\` is declared and exported in more than one place, so two importers of `
    + 'the same name can be holding two different types. Barrel re-exports resolve ambiguously '
    + 'and nothing tells a consumer which declaration it reached.',
    '',
    '## Where',
    '',
    ...describeLocations(finding).map((location) => `- \`${location}\``),
    '',
    '## How it was found',
    '',
    '`boardsmith audit --sweep`, the periodic whole-repository run added for #265. The '
    + 'changed-files audit cannot see this pair: it reports a duplicate export only when more '
    + 'than one of the declaring files is in the diff being audited, and these need never '
    + 'change together.',
    '',
    '## What to do',
    '',
    'Either give the name a single declaration and have the other modules import it, or record '
    + `the duplication as accepted by adding this key to \`duplicate_exports\` in `
    + `\`${DEAD_CODE_BASELINE_FILE}\`:`,
    '',
    '```',
    key,
    '```',
    '',
    'The second is the right answer when the two declarations are deliberately different; '
    + '`docs/fallow-gate.md` says what accepting debt does and does not mean.',
    '',
    `<!-- ${fingerprintOf(key)} -->`,
  ].join('\n');
}

async function fileFinding(
  finding: DuplicateExportFinding,
  tracker: IssueTracker | undefined,
): Promise<string> {
  const key = baselineKey(finding);
  const detail = [
    `  ${finding.name}`,
    ...describeLocations(finding).map((location) => `    ${location}`),
    `    accept it with: ${key}`,
  ].join('\n');

  if (!tracker) {
    return `${detail}\n    not filed — run with --file-issue to open a ticket for this`;
  }

  const existing = await tracker.find(fingerprintOf(key));
  if (existing) {
    const state = existing.state.toLowerCase();
    return state === 'open'
      ? `${detail}\n    already filed as #${existing.number}, still open`
      : `${detail}\n    already filed as #${existing.number}, and closed — nothing re-filed. `
        + 'Fix it, or accept it with the key above, or it will be reported again next sweep.';
  }

  const number = await tracker.create(issueTitle(finding), issueBody(finding));
  return `${detail}\n    filed as #${number}`;
}

export async function sweepDuplicateExports(
  cwd: string,
  options: { scan?: ScanDuplicateExports; tracker?: IssueTracker } = {},
): Promise<{ code: number; report: string }> {
  const scan = options.scan ?? scanWithFallow;
  const { code, stdout } = await scan(cwd);
  const findings = parseFindings(stdout);

  if (!findings) {
    return {
      code: 1,
      report:
        `\`fallow dead-code --duplicate-exports\` exited ${code} without a readable report, so `
        + 'the whole repository was NOT swept.\n'
        + `Run \`${fallowCommandLine(['--baseline', DEAD_CODE_BASELINE_FILE, 'dead-code', '--duplicate-exports'], cwd)}\` `
        + 'here to see what it says.',
    };
  }

  if (findings.length === 0) {
    return {
      code: 0,
      report:
        'Swept the whole repository: no duplicate exports beyond the ones '
        + `${DEAD_CODE_BASELINE_FILE} already accepts.`,
    };
  }

  const lines: string[] = [];
  for (const finding of findings) lines.push(await fileFinding(finding, options.tracker));

  const count = findings.length;
  return {
    code: 0,
    report:
      `Swept the whole repository: ${count} duplicate export${count === 1 ? '' : 's'} nothing has `
      + 'accepted. One name, more than one declaration, so an importer cannot tell which it got.\n\n'
      + `${lines.join('\n\n')}\n\n`
      + 'This is a report, not a verdict on your change. Nothing here blocks a merge.',
  };
}

const execFileAsync = promisify(execFile);

type RunGh = (args: string[]) => Promise<string>;

// Not runTool, which runs only pinned tools or node_modules/.bin; gh is a system binary found on PATH.
const ghIn = (cwd: string): RunGh => async (args) => {
  try {
    const { stdout } = await execFileAsync('gh', args, { cwd, maxBuffer: 16 * 1024 * 1024 });
    return stdout;
  } catch (error) {
    throw new Error(
      `Could not run \`gh ${args.join(' ')}\`: ${(error as Error).message}\n`
      + 'Install the GitHub CLI and sign in with `gh auth login`, or run '
      + '`boardsmith audit --sweep` without --file-issue to just read the findings.',
    );
  }
};

const ISSUE_LIST_LIMIT = 1000;

// Lists by label, not search, because GitHub's search index lags and close runs would file twice (#1184); closed issues count as rulings.
export function githubIssueTracker(cwd: string, gh: RunGh = ghIn(cwd)): IssueTracker {
  let labelChecked: Promise<void> | undefined;
  // Without the label every listing is empty, so every run would re-file every finding.
  const requireLabel = async () => {
    try {
      await gh(['api', `repos/{owner}/{repo}/labels/${SWEEP_LABEL}`, '--jq', '.name']);
    } catch (error) {
      if (!/HTTP 404/.test((error as Error).message)) throw error;
      throw new Error(
        `This repository has no \`${SWEEP_LABEL}\` label, which the sweep uses to find the `
        + 'issues it already filed. Create it once with:\n'
        + `  gh label create ${SWEEP_LABEL} --description "Filed by boardsmith audit --sweep" --color ededed\n`
        + 'then run the sweep again.',
      );
    }
  };

  return {
    find: async (fingerprint) => {
      await (labelChecked ??= requireLabel());
      const stdout = await gh([
        'issue',
        'list',
        '--label',
        SWEEP_LABEL,
        '--state',
        'all',
        '--json',
        'number,state,body',
        '--limit',
        String(ISSUE_LIST_LIMIT),
      ]);
      const issues = JSON.parse(stdout) as (FiledIssue & { body: string })[];
      // A full page may hide older issues, and a hidden one would be filed again every run.
      if (issues.length >= ISSUE_LIST_LIMIT) {
        throw new Error(
          `The \`${SWEEP_LABEL}\` label holds ${ISSUE_LIST_LIMIT} or more issues, more than the sweep `
          + 'reads, so it cannot tell which findings are already filed. Nothing was filed. '
          + 'Raise the limit in githubIssueTracker (src/cli/lib/duplicate-export-sweep.ts).',
        );
      }
      const issue = issues.find((candidate) => candidate.body.includes(fingerprint));
      return issue && { number: issue.number, state: issue.state };
    },
    create: async (title, body) => {
      const stdout = await gh(['issue', 'create', '--title', title, '--body', body, '--label', SWEEP_LABEL]);
      const number = /\/issues\/(\d+)/.exec(stdout.trim())?.[1];
      if (!number) {
        throw new Error(
          `\`gh issue create\` did not report an issue number. It printed: ${stdout.trim()}`,
        );
      }
      return Number(number);
    },
  };
}
