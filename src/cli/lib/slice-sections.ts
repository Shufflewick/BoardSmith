import { fileLines } from './line-location.js';

export interface SliceSection {
  name: string;
  from: number;
  to: number;
  headingLevel?: number;
}

const HEADING_LINE = /^(#{1,6})\s+(.+?)\s*#*\s*$/;

export function markdownHeading(line: string): { level: number; text: string } | undefined {
  const m = HEADING_LINE.exec(line);
  return m ? { level: m[1].length, text: m[2] } : undefined;
}

const CITATION_PREFIX = /^p\.\d+(?:\s*\([^)]*\))?,\s+(.+)$/;

function prefixName(line: string): string | undefined {
  const m = CITATION_PREFIX.exec(line.trimEnd());
  if (!m) return undefined;
  const rest = m[1];
  if (rest.endsWith(':')) return rest.slice(0, -1).trim();
  const colon = rest.indexOf(': ');
  return colon === -1 ? undefined : rest.slice(0, colon).trim();
}

export function sliceSections(text: string): SliceSection[] {
  const lines = fileLines(text);
  const sections: SliceSection[] = [];
  let current: SliceSection | undefined;
  const start = (section: SliceSection) => {
    sections.push(section);
    current = section;
  };
  lines.forEach((line, index) => {
    const lineNo = index + 1;
    const heading = markdownHeading(line);
    const prefix = heading ? undefined : prefixName(line);
    if (heading) {
      start({ name: heading.text, from: lineNo, to: lineNo, headingLevel: heading.level });
    } else if (prefix !== undefined && (current === undefined || current.headingLevel !== undefined || current.name !== prefix)) {
      start({ name: prefix, from: lineNo, to: lineNo });
    } else if (current === undefined) {
      start({ name: '', from: lineNo, to: lineNo });
    } else {
      current.to = lineNo;
    }
  });
  return sections;
}

export function sectionsNamed(sections: readonly SliceSection[], name: string): SliceSection[] {
  const named = new Set<SliceSection>();
  sections.forEach((section, index) => {
    if (section.name !== name) return;
    named.add(section);
    if (section.headingLevel === undefined) return;
    for (const below of sections.slice(index + 1)) {
      if (below.headingLevel !== undefined && below.headingLevel <= section.headingLevel) break;
      named.add(below);
    }
  });
  return sections.filter((s) => named.has(s));
}

export function sectionsHolding(sections: readonly SliceSection[], from: number, to: number): SliceSection[] {
  return sections.filter((s) => s.from <= to && s.to >= from);
}
