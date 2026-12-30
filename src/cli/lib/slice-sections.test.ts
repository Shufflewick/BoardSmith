import { describe, it, expect } from 'vitest';
import { sectionsNamed, sliceSections } from './slice-sections.js';

const DECISIONS = [
  '# Designer Decisions (p.2)',
  '',
  'Source: rulebook/source/REQUIREMENTS.md',
  '',
  'p.2, Designer Decisions > Riverbank:',
  '- The board is 9 by 14 spaces.',
  '',
  'Derived (p.2): Nobody may build in the river itself.',
  '',
  'p.2, Designer Decisions > Economy:',
  '- Everyone earns 3 shells a round.',
  '',
  '## Animal Cards',
  '',
  '### Heron',
  '| 12 | 4 |',
].join('\n');

describe('sliceSections', () => {
  it('divides a slice at headings and at each change of citation prefix', () => {
    expect(sliceSections(DECISIONS).map((s) => [s.name, s.from, s.to])).toEqual([
      ['Designer Decisions (p.2)', 1, 4],
      ['Designer Decisions > Riverbank', 5, 9],
      ['Designer Decisions > Economy', 10, 12],
      ['Animal Cards', 13, 14],
      ['Heron', 15, 16],
    ]);
  });

  it('keeps a run of inline-prefixed quote lines under one name as one section', () => {
    const text = [
      '# Animals (p.8)',
      'p.8, Animals > Heron: Food: fish from the shallows.',
      'p.8, Animals > Heron: Steps: 3 each turn.',
      'p.8, Animals > Otter: Food: anything under a bridge.',
      'p.1, Season End: The Last of 5 Days:',
    ].join('\n');
    expect(sliceSections(text).map((s) => [s.name, s.from, s.to])).toEqual([
      ['Animals (p.8)', 1, 1],
      ['Animals > Heron', 2, 3],
      ['Animals > Otter', 4, 4],
      ['Season End: The Last of 5 Days', 5, 5],
    ]);
  });

  it('starts a new section at a prefix after a heading even when it repeats an earlier prefix', () => {
    const text = ['# Riverbank (p.5)', 'p.5, Riverbank:', 'intro', '## Jetties', 'p.5, Riverbank:', 'two jetties'].join('\n');
    expect(sliceSections(text).map((s) => [s.name, s.from, s.to])).toEqual([
      ['Riverbank (p.5)', 1, 1],
      ['Riverbank', 2, 3],
      ['Jetties', 4, 4],
      ['Riverbank', 5, 6],
    ]);
  });

  it('gives lines above the first heading or prefix a section of their own', () => {
    expect(sliceSections('loose text\n# Title\n').map((s) => [s.name, s.from, s.to])).toEqual([
      ['', 1, 1],
      ['Title', 2, 2],
    ]);
  });
});

describe('sectionsNamed', () => {
  const sections = sliceSections(DECISIONS);

  it('names a prefix section by its prefix, without the page', () => {
    expect(sectionsNamed(sections, 'Designer Decisions > Economy').map((s) => s.from)).toEqual([10]);
  });

  it('names a heading section together with every section under that heading', () => {
    expect(sectionsNamed(sections, 'Animal Cards').map((s) => s.name)).toEqual(['Animal Cards', 'Heron']);
    expect(sectionsNamed(sections, 'Designer Decisions (p.2)')).toHaveLength(5);
  });

  it('names nothing for a name that is no section', () => {
    expect(sectionsNamed(sections, 'Economy')).toEqual([]);
  });
});
