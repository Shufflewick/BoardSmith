import { describe, it, expect } from 'vitest';
import {
  SWEEP_FINGERPRINT_PREFIX,
  SWEEP_LABEL,
  baselineKey,
  fingerprintOf,
  githubIssueTracker,
  issueBody,
  issueTitle,
  sweepDuplicateExports,
  type DuplicateExportFinding,
  type FiledIssue,
  type IssueTracker,
} from './duplicate-export-sweep.js';

const elementRef: DuplicateExportFinding = {
  name: 'ElementRef',
  locations: [
    { path: 'src/types/protocol.ts', line: 534 },
    { path: 'src/ui/composables/useBoardInteraction.ts', line: 19 },
  ],
};

const scanReporting = (findings: DuplicateExportFinding[]) => async () => ({
  code: findings.length === 0 ? 0 : 1,
  stdout: JSON.stringify({
    duplicate_exports: findings.map((finding) => ({
      export_name: finding.name,
      locations: finding.locations.map((location) => ({ ...location, col: 17 })),
    })),
  }),
});

function recordingTracker(existing: Record<string, FiledIssue> = {}) {
  const created: { title: string; body: string }[] = [];
  const tracker: IssueTracker = {
    find: async (fingerprint) => existing[fingerprint],
    create: async (title, body) => {
      created.push({ title, body });
      return 900 + created.length;
    },
  };
  return { tracker, created };
}

describe('baselineKey', () => {
  it('is the name followed by every exporting file, sorted', () => {
    expect(baselineKey(elementRef)).toBe(
      'ElementRef|src/types/protocol.ts|src/ui/composables/useBoardInteraction.ts',
    );
  });

  it('names a file once however many times it exports the name', () => {
    expect(
      baselineKey({
        name: 'Player',
        locations: [
          { path: 'src/ui/types.ts', line: 158 },
          { path: 'src/engine/player/player.ts', line: 98 },
          { path: 'src/ui/types.ts', line: 402 },
        ],
      }),
    ).toBe('Player|src/engine/player/player.ts|src/ui/types.ts');
  });
});

describe('fingerprintOf', () => {
  it('is one searchable token, so an issue body can be found by it', () => {
    const fingerprint = fingerprintOf(baselineKey(elementRef));
    expect(fingerprint.startsWith(SWEEP_FINGERPRINT_PREFIX)).toBe(true);
    expect(fingerprint).toMatch(/^[a-z0-9]+$/);
  });

  it('follows the debt rather than the lines it sits on', () => {
    const moved: DuplicateExportFinding = {
      name: 'ElementRef',
      locations: [
        { path: 'src/types/protocol.ts', line: 991 },
        { path: 'src/ui/composables/useBoardInteraction.ts', line: 4 },
      ],
    };
    expect(fingerprintOf(baselineKey(moved))).toBe(fingerprintOf(baselineKey(elementRef)));
  });

  it('changes when a third file starts exporting the name', () => {
    const wider: DuplicateExportFinding = {
      name: 'ElementRef',
      locations: [...elementRef.locations, { path: 'src/engine/tutorial/types.ts', line: 12 }],
    };
    expect(fingerprintOf(baselineKey(wider))).not.toBe(fingerprintOf(baselineKey(elementRef)));
  });
});

describe('sweepDuplicateExports', () => {
  it('reports a clean sweep when the baseline already accepts everything', async () => {
    const result = await sweepDuplicateExports('/repo', { scan: scanReporting([]) });
    expect(result.code).toBe(0);
    expect(result.report).toContain('whole repository');
    expect(result.report).toMatch(/no duplicate export/i);
  });

  it('exits 0 even when it finds something, because it is not a gate', async () => {
    const result = await sweepDuplicateExports('/repo', { scan: scanReporting([elementRef]) });
    expect(result.code).toBe(0);
  });

  it('names the export, every file and line, and why it matters', async () => {
    const { report } = await sweepDuplicateExports('/repo', { scan: scanReporting([elementRef]) });
    expect(report).toContain('ElementRef');
    expect(report).toContain('src/types/protocol.ts:534');
    expect(report).toContain('src/ui/composables/useBoardInteraction.ts:19');
    expect(report).toContain(baselineKey(elementRef));
  });

  it('says how to file when no tracker was asked for', async () => {
    const { report } = await sweepDuplicateExports('/repo', { scan: scanReporting([elementRef]) });
    expect(report).toContain('--file-issue');
  });

  it('exits non-zero when the scan produced no readable report, so a broken tool is not a clean sweep', async () => {
    const result = await sweepDuplicateExports('/repo', {
      scan: async () => ({ code: 2, stdout: 'not json' }),
    });
    expect(result.code).not.toBe(0);
    expect(result.report).toContain('fallow dead-code');
  });

  describe('filing', () => {
    it('opens one issue per finding, carrying the fingerprint that identifies it', async () => {
      const { tracker, created } = recordingTracker();
      const { report } = await sweepDuplicateExports('/repo', {
        scan: scanReporting([elementRef]),
        tracker,
      });

      expect(created).toHaveLength(1);
      expect(created[0]!.title).toContain('ElementRef');
      expect(created[0]!.body).toContain(fingerprintOf(baselineKey(elementRef)));
      expect(report).toContain('#901');
    });

    const sweepAlreadyFiled = async (existing: FiledIssue) => {
      const { tracker, created } = recordingTracker({
        [fingerprintOf(baselineKey(elementRef))]: existing,
      });
      const { report } = await sweepDuplicateExports('/repo', {
        scan: scanReporting([elementRef]),
        tracker,
      });
      return { report, created };
    };

    it('files nothing a second time for a finding that is already filed', async () => {
      const { report, created } = await sweepAlreadyFiled({ number: 265, state: 'OPEN' });
      expect(created).toEqual([]);
      expect(report).toContain('#265');
    });

    it('does not re-file a finding whose issue a human already closed', async () => {
      const { report, created } = await sweepAlreadyFiled({ number: 263, state: 'CLOSED' });
      expect(created).toEqual([]);
      expect(report).toContain('#263');
      expect(report).toContain('closed');
    });

    it('still reports a finding it did not need to file', async () => {
      const { report } = await sweepAlreadyFiled({ number: 265, state: 'OPEN' });
      expect(report).toContain('src/types/protocol.ts:534');
    });
  });
});

describe('the issue it files', () => {
  it('is titled by the export and the barrels it comes from', () => {
    expect(issueTitle(elementRef)).toContain('ElementRef');
  });

  it('says which files declare it, why ambiguity matters, and both ways to close it out', () => {
    const body = issueBody(elementRef);
    expect(body).toContain('src/types/protocol.ts:534');
    expect(body).toContain('src/ui/composables/useBoardInteraction.ts:19');
    expect(body).toContain('.fallow-dead-code-baseline.json');
    expect(body).toContain(baselineKey(elementRef));
    expect(body).toContain(fingerprintOf(baselineKey(elementRef)));
  });
});

describe('githubIssueTracker', () => {
  const fingerprint = fingerprintOf(baselineKey(elementRef));

  function fakeGh(
    labelExists: boolean,
    issues: (args: string[]) => { number: number; state: string; body: string }[],
  ) {
    const calls: string[][] = [];
    const gh = async (args: string[]) => {
      calls.push(args);
      if (args[0] === 'api') {
        if (labelExists) return `${SWEEP_LABEL}\n`;
        throw new Error(`Could not run \`gh ${args.join(' ')}\`: Command failed\ngh: Not Found (HTTP 404)`);
      }
      if (args[1] === 'list') return JSON.stringify(issues(args));
      return 'https://github.com/Shufflewick/BoardSmith/issues/777\n';
    };
    return { gh, calls };
  }

  // GitHub's search index lags, so filed issues are found by listing the label instead (#1184).
  it('finds a filed issue by listing the sweep label, open and closed, not by searching', async () => {
    const { gh, calls } = fakeGh(true, () => [
      { number: 12, state: 'OPEN', body: 'something else' },
      { number: 34, state: 'CLOSED', body: `text <!-- ${fingerprint} -->` },
    ]);
    const found = await githubIssueTracker('/repo', gh).find(fingerprint);

    expect(found).toEqual({ number: 34, state: 'CLOSED' });
    const list = calls.find((args) => args[0] === 'issue')!;
    expect(list).toEqual(expect.arrayContaining(['--label', SWEEP_LABEL, '--state', 'all']));
    expect(list).not.toContain('--search');
  });

  it('finds nothing when no labelled issue carries the fingerprint', async () => {
    const { gh } = fakeGh(true, () => [{ number: 12, state: 'OPEN', body: 'something else' }]);
    expect(await githubIssueTracker('/repo', gh).find(fingerprint)).toBeUndefined();
  });

  it('labels every issue it files', async () => {
    const { gh, calls } = fakeGh(true, () => []);
    const number = await githubIssueTracker('/repo', gh).create('title', 'body');

    expect(number).toBe(777);
    const create = calls.find((args) => args[1] === 'create')!;
    expect(create).toEqual(expect.arrayContaining(['--label', SWEEP_LABEL]));
  });

  it('fails loud, naming the command to create it, when the repository has no sweep label', async () => {
    const { gh } = fakeGh(false, () => []);
    await expect(githubIssueTracker('/repo', gh).find(fingerprint)).rejects.toThrow(
      `gh label create ${SWEEP_LABEL}`,
    );
  });

  it('passes any other failure of the label check through, rather than blaming a missing label', async () => {
    const gh = async () => {
      throw new Error('Could not run `gh api`: gh: Bad credentials (HTTP 401)');
    };
    await expect(githubIssueTracker('/repo', gh).find(fingerprint)).rejects.toThrow('HTTP 401');
  });

  it('fails loud when the label holds as many issues as the listing reads', async () => {
    const { gh } = fakeGh(true, (args) => {
      const limit = Number(args[args.indexOf('--limit') + 1]);
      return Array.from({ length: limit }, (_, i) => ({ number: i + 1, state: 'CLOSED', body: '' }));
    });
    await expect(githubIssueTracker('/repo', gh).find(fingerprint)).rejects.toThrow(
      /holds 1000 or more issues.*raise the limit in githubIssueTracker/is,
    );
  });
});
