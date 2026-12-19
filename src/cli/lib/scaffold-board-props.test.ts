import { describe, it, expect } from 'vitest';
import { generateGameTableVue } from './project-scaffold.js';
import { generateWorldBoardVue } from './world-scaffold.js';

function declaredProps(text: string): string[] {
  return [...text.matchAll(/defineProps<([\s\S]*?)>\(\)/g)].map((match) => match[1].trim());
}

describe('scaffolded boards declare the exported board prop types (#516)', () => {
  it('the table scaffold board declares TableBoardProps', () => {
    const out = generateGameTableVue();
    expect(declaredProps(out)).toEqual(['TableBoardProps']);
    expect(out).toMatch(/\bTableBoardProps\b[^;]*from 'boardsmith\/ui'/);
  });

  it('the world scaffold board declares WorldBoardProps', () => {
    const out = generateWorldBoardVue();
    expect(declaredProps(out)).toEqual(['WorldBoardProps']);
    expect(out).toMatch(/\bWorldBoardProps\b[^;]*from 'boardsmith\/ui'/);
  });
});
