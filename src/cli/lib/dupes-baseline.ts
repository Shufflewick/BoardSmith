// Groups are keyed by their own text, not file:line, so moved code keeps its key and edited duplication gets a new one (#232, #241).

import { sha256Hex } from './hash.js';

interface CloneInstance {
  file: string;
  start_line: number;
  end_line: number;
  fragment: string;
}

export interface CloneGroup {
  instances: CloneInstance[];
  line_count: number;
}

export interface DupesScan {
  clone_groups: CloneGroup[];
}

interface AcceptedCloneGroup {
  content: string;
  lines: number;
  files: string[];
}

export interface AcceptedDupes {
  accepted: AcceptedCloneGroup[];
}

// Joined with an escaped NUL, never the literal byte, which would make git treat this file as binary (#243).
export function cloneGroupKey(group: CloneGroup): string {
  const text = group.instances
    .map((instance) => instance.fragment)
    .sort()
    .join('\u0000');
  return sha256Hex(text).slice(0, 16);
}

export function acceptedFromScan(scan: DupesScan): AcceptedDupes {
  const accepted = scan.clone_groups.map((group) => ({
    content: cloneGroupKey(group),
    lines: group.line_count,
    files: [...new Set(group.instances.map((instance) => instance.file))].sort(),
  }));
  // Code-unit order, not localeCompare, so every machine writes the same file (#853).
  const byCodeUnits = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  accepted.sort((a, b) => byCodeUnits(a.content, b.content) || byCodeUnits(a.files.join('|'), b.files.join('|')));
  return { accepted };
}

interface DupesDrift {
  direction: 'new' | 'gone';
  content: string;
  lines: number;
  files: string[];
}

function countKeys(record: AcceptedDupes): Map<string, number> {
  const counts = new Map<string, number>();
  for (const group of record.accepted ?? []) {
    counts.set(group.content, (counts.get(group.content) ?? 0) + 1);
  }
  return counts;
}

function representatives(records: readonly AcceptedDupes[]): Map<string, AcceptedCloneGroup> {
  const byKey = new Map<string, AcceptedCloneGroup>();
  for (const record of records) {
    for (const group of record.accepted ?? []) {
      if (!byKey.has(group.content)) byKey.set(group.content, group);
    }
  }
  return byKey;
}

export function compareAcceptedDupes(
  committed: AcceptedDupes,
  fresh: AcceptedDupes,
): DupesDrift[] {
  const was = countKeys(committed);
  const is = countKeys(fresh);
  const where = representatives([committed, fresh]);
  return [...where.keys()].sort().flatMap((content) => {
    const delta = (is.get(content) ?? 0) - (was.get(content) ?? 0);
    const direction: DupesDrift['direction'] = delta > 0 ? 'new' : 'gone';
    const { lines, files } = where.get(content) as AcceptedCloneGroup;
    return Array.from({ length: Math.abs(delta) }, () => ({ direction, content, lines, files }));
  });
}

export const ACCEPTED_DUPES_FILE = '.fallow-dupes-accepted.json';
export const DUPES_BASELINE_FILE = '.fallow-dupes-baseline.json';

// Names no regeneration command for new duplication, because a fresh full save silently forgives it.
export function describeDupesDrift(drift: DupesDrift[]): string {
  const added = drift.filter((entry) => entry.direction === 'new');
  const gone = drift.filter((entry) => entry.direction === 'gone');
  const lines = [
    `${ACCEPTED_DUPES_FILE} does not match this tree's duplication `
      + `(${added.length} unaccepted, ${gone.length} accepted but absent).`,
    '',
  ];

  if (added.length > 0) {
    lines.push(
      'DUPLICATION NOTHING HAS ACCEPTED. Every one of these will be reported',
      'against whoever next edits one of the named files, so it is theirs to',
      'answer for unless it is dealt with here:',
      '',
    );
    for (const entry of added) {
      lines.push(`  + ${entry.content} · ${entry.lines} lines · ${entry.files.join(', ')}`);
    }
    lines.push('');
  }

  if (gone.length > 0) {
    lines.push(
      'ACCEPTED DEBT THAT IS GONE. The allowance outlived the duplication, so',
      'the same clone could come back without the gate noticing:',
      '',
    );
    for (const entry of gone) {
      lines.push(`  - ${entry.content} · ${entry.lines} lines · ${entry.files.join(', ')}`);
    }
    lines.push(
      '',
      'Drop them with `boardsmith audit --rekey-dupes` and commit the two files it',
      'rewrites. Dropping an allowance only narrows the record, so nothing is',
      'forgiven; the command refuses while any duplication above is unaccepted.',
      '',
    );
  }

  lines.push(
    'Fix the duplication, or accept the named groups deliberately. See',
    'docs/fallow-gate.md § "The duplication baseline is keyed by CONTENT".',
    '',
    'Discarding the whole accepted record and re-recording this tree',
    'is NOT the ordinary remedy (#256). It forgives every allowance in the record',
    'at once, along with whatever else the tree happens to hold, and under time',
    'pressure that is exactly how accepted debt gets widened by accident.',
  );
  return lines.join('\n');
}

export function describeReaddressed(moved: number): string {
  return [
    `Re-addressed ${moved} accepted clone ${moved === 1 ? 'group' : 'groups'} in `
      + `${DUPES_BASELINE_FILE} and ${ACCEPTED_DUPES_FILE}.`,
    '',
    "The duplication itself is unchanged -- every group's content matched the",
    'accepted record exactly, so no debt was forgiven. Only the line numbers',
    'moved, because code above them did. Left as they were, the next edit to one',
    'of those files would have been blocked on clone groups that predate it',
    '(#232), which is a bill nobody who caused it ever sees.',
    '',
    'Commit both files with your change.',
  ].join('\n');
}
