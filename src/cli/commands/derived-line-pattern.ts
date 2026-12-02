// Kept in a leaf module: ingest-archive.ts importing it from verify-derive-check.ts would close an import cycle and read it undefined.
import { escapeRegExp } from '../../utils/regexp.js';

export const DERIVED_LINE_RE = /^Derived \(p\.[^)]*\)/i;

export const ANNOTATION_FAMILIES = Object.freeze([
  'Derived',
  'Visual',
  'Named-but-undefined',
  'Example',
] as const);

export type AnnotationFamily = (typeof ANNOTATION_FAMILIES)[number];

export const ANNOTATION_CITATION_RE = new RegExp(
  ANNOTATION_FAMILIES.map((family) => `${escapeRegExp(family)} \\(p\\.`).join('|'),
  'i',
);

// Example is left out: rulebook prose like "example: 5, 5, 5" would match this citation-free check and be stripped silently.
export const VOCABULARY_KEYED_FAMILIES = Object.freeze([
  'Derived',
  'Visual',
  'Named-but-undefined',
] as const);

export const ANNOTATION_VOCABULARY_RE = new RegExp(
  `^[^A-Za-z0-9]*(?:${VOCABULARY_KEYED_FAMILIES.map((family) => escapeRegExp(family)).join('|')})\\b`,
  'im',
);

export function annotationLineStartRe(family: AnnotationFamily): RegExp {
  return new RegExp(`^${escapeRegExp(family)} \\(p\\.[^)]*\\)`, 'i');
}
