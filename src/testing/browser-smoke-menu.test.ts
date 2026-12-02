import { describe, expect, it } from 'vitest';
import { chooseFromMenu, type DevHostMenu, type PressWithin } from './browser-smoke-menu.js';

function fakeMenu(options: { open: boolean }) {
  const state = { open: options.open, taken: false, presses: [] as string[] };
  const menu: DevHostMenu = {
    pressItem: async () => {
      state.presses.push('item');
      if (!state.open) throw new Error('the item was pressed while the menu was closed');
      state.open = false;
      state.taken = true;
    },
    pressToggle: async () => {
      state.presses.push('toggle');
      state.open = !state.open;
    },
    isOpen: async () => state.open,
    isTaken: async () => state.taken,
    waitTaken: async () => {
      if (!state.taken) throw new Error('not taken');
    },
  };
  return { state, menu };
}

const landsBeforeItIsReported: PressWithin = async (_what, act, meanwhile) => {
  await act();
  await meanwhile?.();
};

const findsTheMenuClosedFirst: PressWithin = async (_what, act, meanwhile) => {
  await meanwhile?.();
  await act();
};

describe('chooseFromMenu', () => {
  it('opens the menu again when the game took focus and closed it before the press landed', async () => {
    const { state, menu } = fakeMenu({ open: false });

    await chooseFromMenu(menu, findsTheMenuClosedFirst, 'choosing seat 4');

    expect(state.presses).toEqual(['toggle', 'item']);
    expect(state.taken).toBe(true);
    expect(state.open).toBe(false);
  });

  it('leaves the menu closed when the press landed and closed it before it was reported done', async () => {
    const { state, menu } = fakeMenu({ open: true });

    await chooseFromMenu(menu, landsBeforeItIsReported, 'choosing seat 4');

    expect(state.presses).toEqual(['item']);
    expect(state.taken).toBe(true);
    expect(state.open).toBe(false);
  });

  it('closes the menu when it is found open once the choice has taken effect', async () => {
    const { state, menu } = fakeMenu({ open: true });
    let reopened = false;
    const reopensAfter: PressWithin = async (_what, act) => {
      await act();
      if (!reopened) state.open = reopened = true;
    };

    await chooseFromMenu(menu, reopensAfter, 'pressing "Follow active seat"');

    expect(state.taken).toBe(true);
    expect(state.open).toBe(false);
  });
});
