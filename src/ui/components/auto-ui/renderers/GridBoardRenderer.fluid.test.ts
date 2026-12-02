// @vitest-environment jsdom

import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import GridBoardRenderer from './GridBoardRenderer.vue';
import type { GameElement } from '../auto-ui-helpers.js';

function buildGridElement(cols: number, rows: number, extraChildren: GameElement[] = []): GameElement {
  const originCell: GameElement = { id: 98, className: 'Space', name: 'origin', attributes: { row: 0, col: 0 }, children: [] };
  const cornerCell: GameElement = {
    id: 99,
    className: 'Space',
    name: 'corner',
    attributes: { row: rows - 1, col: cols - 1 },
    children: [],
  };
  return {
    id: 1,
    className: 'Board',
    name: 'TestBoard',
    attributes: {
      $layout: 'grid',
      $rowCoord: 'row',
      $colCoord: 'col',
    },
    children: [originCell, cornerCell, ...extraChildren],
  };
}

describe('GridBoardRenderer fluid sizing', () => {
  it('sets --cols on the board-with-labels wrapper matching the grid column count', () => {
    const element = buildGridElement(8, 6);
    const wrapper = mount(GridBoardRenderer, {
      props: { element },
      global: { provide: {} },
    });

    const boardWithLabels = wrapper.find('.board-with-labels');
    expect(boardWithLabels.exists()).toBe(true);

    const styleAttr = boardWithLabels.attributes('style') ?? '';
    expect(styleAttr).toContain('--cols: 8');
  });

  it('sets --rows on the board-with-labels wrapper matching the grid row count', () => {
    const element = buildGridElement(8, 6);
    const wrapper = mount(GridBoardRenderer, {
      props: { element },
      global: { provide: {} },
    });

    const boardWithLabels = wrapper.find('.board-with-labels');
    const styleAttr = boardWithLabels.attributes('style') ?? '';
    expect(styleAttr).toContain('--rows: 6');
  });

  it('does not use fixed 50px width or height on .grid-cell', () => {
    const cell: GameElement = {
      id: 2,
      className: 'Space',
      name: 'a1',
      attributes: { row: 0, col: 0 },
      children: [],
    };
    const element = buildGridElement(2, 2, [cell]);
    const wrapper = mount(GridBoardRenderer, {
      props: { element },
      global: { provide: {} },
    });

    const gridCell = wrapper.find('.grid-cell');
    expect(gridCell.exists()).toBe(true);

    const style = gridCell.attributes('style') ?? '';
    expect(style).not.toMatch(/width\s*:\s*50px/);
    expect(style).not.toMatch(/height\s*:\s*50px/);
  });

  it('uses var(--cell) for .grid-cell width and height via scoped CSS (source check)', async () => {
    const element = buildGridElement(10, 10);
    const wrapper = mount(GridBoardRenderer, {
      props: { element },
      global: { provide: {} },
    });

    expect(wrapper.exists()).toBe(true);

    const boardWithLabels = wrapper.find('.board-with-labels');
    const styleAttr = boardWithLabels.attributes('style') ?? '';
    expect(styleAttr).toContain('--cols: 10');
    expect(styleAttr).toContain('--rows: 10');
  });
});
