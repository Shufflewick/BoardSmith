// @vitest-environment jsdom
// SVG focus in Safari/VoiceOver is not covered here and needs manual verification.

import { describe, it, expect } from 'vitest';
import { nextTick } from 'vue';
import HexBoardRenderer from './HexBoardRenderer.vue';
import { mountBoardRenderer } from './board-renderer-a11y.test-helper.js';
import type { GameElement } from '../auto-ui-helpers.js';
import { createBoardInteraction } from '../../../composables/useBoardInteraction.js';

const mountBoard = (element: GameElement, interaction = createBoardInteraction()) =>
  mountBoardRenderer(HexBoardRenderer, element, interaction);

function buildHexElement(cellCount: number): GameElement {
  const cells: GameElement[] = [];
  for (let q = 0; q < cellCount; q++) {
    cells.push({
      id: q + 100,
      className: 'HexSpace',
      name: `h${q}`,
      attributes: { q, r: 0 },
      children: [],
    });
  }
  return {
    id: 1,
    className: 'HexBoard',
    name: 'TestHexBoard',
    attributes: { $layout: 'hex-grid' },
    children: cells,
  };
}


describe('HexBoardRenderer a11y — role=gridcell + roving tabindex (partial — SVG focus in Safari/VoiceOver requires manual verification, research Open Q3)', () => {
  it('SVG root has role="grid" (required ancestor for role="gridcell", WR-02)', () => {
    const { wrapper } = mountBoard(buildHexElement(3));
    const svg = wrapper.find('svg');
    expect(svg.attributes('role')).toBe('grid');
  });

  it('SVG root has aria-colcount matching the column count', () => {
    const { wrapper } = mountBoard(buildHexElement(3));
    const svg = wrapper.find('svg');
    expect(svg.attributes('aria-colcount')).toBe('3');
  });

  it('SVG root has aria-rowcount', () => {
    const { wrapper } = mountBoard(buildHexElement(3));
    const svg = wrapper.find('svg');
    expect(svg.attributes('aria-rowcount')).toBe('1');
  });

  it('each <g> hex cell has role="gridcell"', () => {
    const { wrapper } = mountBoard(buildHexElement(3));
    const cells = wrapper.findAll('[role="gridcell"]');
    expect(cells.length).toBe(3);
  });

  it('each cell has a non-empty aria-label', () => {
    const { wrapper } = mountBoard(buildHexElement(3));
    const cells = wrapper.findAll('[role="gridcell"]');
    for (const cell of cells) {
      const label = cell.attributes('aria-label') ?? '';
      expect(label.length).toBeGreaterThan(0);
    }
  });

  it('exactly one cell has tabindex="0" initially', () => {
    const { wrapper } = mountBoard(buildHexElement(4));
    const cells = wrapper.findAll('[role="gridcell"]');
    const zeros = cells.filter(c => c.attributes('tabindex') === '0');
    expect(zeros.length).toBe(1);
  });

  it('all other cells have tabindex="-1" initially', () => {
    const { wrapper } = mountBoard(buildHexElement(4));
    const cells = wrapper.findAll('[role="gridcell"]');
    const negatives = cells.filter(c => c.attributes('tabindex') === '-1');
    expect(negatives.length).toBe(3);
  });

  it('ArrowRight on the SVG root advances roving tabindex from cell 0 to cell 1', async () => {
    const { wrapper } = mountBoard(buildHexElement(3));
    const svg = wrapper.find('svg');
    expect(svg.exists()).toBe(true);
    await svg.trigger('keydown', { key: 'ArrowRight' });
    const cells = wrapper.findAll('[role="gridcell"]');
    expect(cells[0].attributes('tabindex')).toBe('-1');
    expect(cells[1].attributes('tabindex')).toBe('0');
  });
});

describe('HexBoardRenderer candidate focus (#172)', () => {
  function hexWithCandidates(candidateIds: number[]) {
    const interaction = createBoardInteraction();
    interaction.setValidElements(
      candidateIds.map((id) => ({ id, ref: { id } })),
      () => {},
    );
    return mountBoard(buildHexElement(6), interaction);
  }

  it('parks the roving tab stop on the first valid target, not on cell 0', async () => {
    const { wrapper } = hexWithCandidates([103, 105]);
    await nextTick();
    const cells = wrapper.findAll('[role="gridcell"]');
    expect(cells[0].attributes('tabindex')).toBe('-1');
    expect(cells[3].attributes('tabindex')).toBe('0');
  });

  it('moves DOM focus onto that cell when the panel hands the choice over', async () => {
    const { wrapper, interaction } = hexWithCandidates([103, 105]);
    await nextTick();

    interaction.requestBoardFocus();
    await nextTick();
    await nextTick();

    const cells = wrapper.findAll('[role="gridcell"]');
    expect(document.activeElement).toBe(cells[3].element);
  });

  it('leaves the tab stop alone when there is nothing to pick', async () => {
    const { wrapper } = hexWithCandidates([]);
    await nextTick();
    const cells = wrapper.findAll('[role="gridcell"]');
    expect(cells[0].attributes('tabindex')).toBe('0');
  });
});

describe('HexBoardRenderer keyboard activation follows focus (#190)', () => {
  function pickableHex(candidateIds: number[]) {
    const interaction = createBoardInteraction();
    const picked: number[] = [];
    interaction.setValidElements(
      candidateIds.map((id) => ({ id, ref: { id } })),
      (id) => picked.push(id),
    );
    return { ...mountBoard(buildHexElement(6), interaction), picked };
  }

  it('Enter resolves the cell that holds focus, not the one the cursor parked on', async () => {
    const { wrapper, picked } = pickableHex([102, 104]);
    await nextTick();
    const cells = wrapper.findAll('[role="gridcell"]');
    expect(cells[2].attributes('tabindex')).toBe('0');

    (cells[4].element as SVGGElement).focus();
    await nextTick();
    await wrapper.find('svg').trigger('keydown', { key: 'Enter' });

    expect(picked).toEqual([104]);
  });

  it('Enter resolves the cell it was delivered to even when no focus event ever fired', async () => {
    // In Chrome, .focus() in an unfocused document fires neither focus nor focusin; the key still lands there.
    const { wrapper, picked } = pickableHex([102, 104]);
    await nextTick();
    const cells = wrapper.findAll('[role="gridcell"]');
    expect(cells[2].attributes('tabindex')).toBe('0');

    await cells[4].trigger('keydown', { key: 'Enter' });

    expect(picked).toEqual([104]);
  });

  it('Space resolves the cell that holds focus too', async () => {
    const { wrapper, picked } = pickableHex([102, 104]);
    await nextTick();
    const cells = wrapper.findAll('[role="gridcell"]');

    (cells[4].element as SVGGElement).focus();
    await nextTick();
    await wrapper.find('svg').trigger('keydown', { key: ' ' });

    expect(picked).toEqual([104]);
  });

  it('a re-offer does not drag the cursor off the cell the player has focused', async () => {
    const { wrapper, interaction, picked } = pickableHex([102, 104]);
    await nextTick();
    const cells = wrapper.findAll('[role="gridcell"]');

    (cells[5].element as SVGGElement).focus();
    await nextTick();
    expect(cells[5].attributes('tabindex')).toBe('0');

    // Any state update re-offers the same candidates as a fresh array.
    interaction.setValidElements(
      [102, 104].map((id) => ({ id, ref: { id } })),
      (id) => picked.push(id),
    );
    await nextTick();

    expect(document.activeElement).toBe(cells[5].element);

    await wrapper.find('svg').trigger('keydown', { key: 'Enter' });
    expect(picked).toEqual([]);
    expect(interaction.isSelected({ id: 105 })).toBe(true);
    expect(cells[5].attributes('tabindex')).toBe('0');
  });

  it('ArrowRight steps from the cell that holds focus, not from a stale cursor', async () => {
    const { wrapper } = pickableHex([102, 104]);
    await nextTick();
    const cells = wrapper.findAll('[role="gridcell"]');

    (cells[4].element as SVGGElement).focus();
    await nextTick();
    await wrapper.find('svg').trigger('keydown', { key: 'ArrowRight' });
    await nextTick();

    expect(cells[5].attributes('tabindex')).toBe('0');
    expect(document.activeElement).toBe(cells[5].element);
  });

  it('refuses a board whose coordinate system is not axial, rather than drawing it as axial', () => {
    const board = buildHexElement(3);
    board.attributes = { ...board.attributes, $coordSystem: 'cube' };
    expect(() => mountBoard(board)).toThrow(/\$coordSystem 'cube'.*only 'axial'/s);
  });
});

describe('HexBoardRenderer arrow keys on a hexagon-shaped board (#897)', () => {
  const RADIUS = 2;
  function hexagon(): GameElement {
    const cells: GameElement[] = [];
    for (let r = -RADIUS; r <= RADIUS; r++) {
      for (let q = -RADIUS; q <= RADIUS; q++) {
        if (Math.abs(q + r) > RADIUS) continue;
        cells.push({ id: 100 + cells.length, className: 'HexSpace', name: `${q},${r}`, attributes: { q, r }, children: [] });
      }
    }
    return { id: 1, className: 'HexBoard', name: 'Hexagon', attributes: { $layout: 'hex-grid' }, children: cells };
  }

  async function walk(keys: string[]) {
    const { wrapper } = mountBoard(hexagon());
    const at = () => wrapper.findAll('[role="gridcell"]').findIndex((c) => c.attributes('tabindex') === '0');
    const names = hexagon().children!.map((c) => c.name);
    const seen: string[] = [];
    for (const key of keys) {
      await wrapper.find('svg').trigger('keydown', { key });
      seen.push(names[at()]!);
    }
    return seen;
  }

  it('walks the short top row with Right and stops at its end', async () => {
    expect(await walk(['ArrowRight', 'ArrowRight', 'ArrowRight'])).toEqual(['1,-2', '2,-2', '2,-2']);
  });

  it('walks an axial column with Down into the longer rows and stops at the board edge', async () => {
    expect(await walk(['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown']))
      .toEqual(['0,-1', '0,0', '0,1', '0,2', '0,2']);
  });

  it('reaches the start and end of the middle row, which is longer than the row it came from', async () => {
    expect(await walk(['ArrowDown', 'ArrowDown', 'Home', 'End', 'ArrowLeft', 'ArrowUp']))
      .toEqual(['0,-1', '0,0', '-2,0', '2,0', '1,0', '1,-1']);
  });

  it('stays put when no cell lies that way, though the row above has cells', async () => {
    expect(await walk(['ArrowDown', 'ArrowDown', 'Home', 'ArrowUp'])).toEqual(['0,-1', '0,0', '-2,0', '-2,0']);
  });
});
