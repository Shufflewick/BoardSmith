import { promises as fs } from 'node:fs';
import { GATE_TRANSITION_MD, designPath } from './project-paths.js';
import { readIfExists } from './read-if-exists.js';
import { bodyField, bodyFields } from './ledger-entries.js';

export interface TransitionedSignoff {
  slug: string;
  status: string;
  reason: string;
  code: Record<string, string>;
}

export interface GateTransition {
  recorded: string;
  by: string;
  signoffs: TransitionedSignoff[];
  claims: Record<string, Record<number, string>>;
}

const TITLE = '# Gate Transition';
const SIGNOFFS = '## Transitioned Sign-offs';
const CLAIMS = '## Claims Without Quotes';

const HEADER = `${TITLE}

<!-- MACHINE-OWNED. Written once by \`npx --no-install boardsmith-pipeline chunk-gate-transition\` and by nothing else. The
     designer named below recorded that the chunks listed here were verified before BoardSmith
     required a recorded sign-off (#291) and a quoted source under every claim (#289).
     \`npx --no-install boardsmith-pipeline chunk-check\` accepts a \`transition\` sign-off only for a chunk under
     "${SIGNOFFS}", and \`npx --no-install boardsmith-pipeline claim-quote-check\` accepts a claim under "${CLAIMS}" without a
     quote only while its text is unchanged. A claim added or changed since needs its quote. -->
`;

function field(body: string, label: string): string {
  return bodyField(body, label) ?? '';
}

function entries(text: string, heading: string): Array<{ slug: string; body: string }> {
  // `$` with the m flag also stops before a `\r`, so a CRLF file reads the same (#853).
  const start = new RegExp(`^${heading}[ \\t]*$`, 'm').exec(text);
  if (!start) return [];
  const rest = text.slice(start.index + start[0].length);
  const next = /^## /m.exec(rest);
  const section = next ? rest.slice(0, next.index) : rest;
  const parts = section.split(/^### (\S+)[ \t]*$/m);
  const found: Array<{ slug: string; body: string }> = [];
  for (let i = 1; i < parts.length; i += 2) found.push({ slug: parts[i], body: parts[i + 1] ?? '' });
  return found;
}

function parseCode(body: string): Record<string, string> {
  const pairs = bodyFields(body, 'Code').map((value) => /^(.+?)[ \t]+(\S+)$/.exec(value));
  return Object.fromEntries(pairs.filter((m) => m !== null).map((m) => [m[1], m[2]]));
}

function renderCode(code: Record<string, string>): string {
  const paths = Object.keys(code).sort();
  return paths.length ? paths.map((p) => `- Code: ${p} ${code[p]}`).join('\n') : '- Code: none';
}

function parseClaims(body: string): Record<number, string> {
  const claims: Record<number, string> = {};
  for (const m of body.matchAll(/^[ \t]*-[ \t]*Claim (\d+):[ \t]*([0-9a-f]{64})[ \t]*$/gm)) claims[Number(m[1])] = m[2];
  return claims;
}

function parseGateTransition(text: string): GateTransition {
  const recorded = field(text.split(/^## /m)[0], 'Recorded');
  const by = field(text.split(/^## /m)[0], 'By');
  if (!recorded || !by) {
    throw new Error(
      `design/${GATE_TRANSITION_MD} has no "- Recorded:" and "- By:" lines, so the transition it ` +
        `records cannot be read. Restore it from git; it is written only by ` +
        `\`npx --no-install boardsmith-pipeline chunk-gate-transition\`.`,
    );
  }
  return {
    recorded,
    by,
    signoffs: entries(text, SIGNOFFS).map((e) => ({
      slug: e.slug,
      status: field(e.body, 'Status'),
      reason: field(e.body, 'Reason'),
      code: parseCode(e.body),
    })),
    claims: Object.fromEntries(entries(text, CLAIMS).map((e) => [e.slug, parseClaims(e.body)])),
  };
}

export async function readGateTransition(projectDir: string): Promise<GateTransition | undefined> {
  const text = await readIfExists(designPath(projectDir, GATE_TRANSITION_MD), (path) => fs.readFile(path, 'utf-8'));
  return text === undefined ? undefined : parseGateTransition(text);
}

export function renderGateTransition(t: GateTransition): string {
  const section = (heading: string, items: string[]) => (items.length ? [`${heading}\n`, ...items] : []);
  return [
    HEADER,
    `- Recorded: ${t.recorded}`,
    `- By: ${t.by}`,
    '',
    ...section(
      SIGNOFFS,
      t.signoffs.map((s) => `### ${s.slug}\n- Status: ${s.status}\n- Reason: ${s.reason}\n${renderCode(s.code)}\n`),
    ),
    ...section(
      CLAIMS,
      Object.entries(t.claims).map(
        ([slug, claims]) =>
          `### ${slug}\n${Object.entries(claims)
            .map(([n, hash]) => `- Claim ${n}: ${hash}`)
            .join('\n')}\n`,
      ),
    ),
  ].join('\n');
}
