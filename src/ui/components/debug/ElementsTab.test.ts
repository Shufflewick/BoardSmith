// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { nextTick } from 'vue';
import ElementsTab from './ElementsTab.vue';
import { GAME_CONTEXT_KEYS } from '../../composables/useGameContext.js';

type Op = (op: string, payload: Record<string, unknown>) => Promise<Record<string, unknown>>;

const VIEW = {
  id: 1,
  className: 'Board',
  children: [
    {
      id: 2,
      className: 'MainDeck',
      name: 'Draw',
      attributes: { $type: 'deck' },
      children: [
        { id: 10, className: 'Card', name: 'Ace', notation: 'AS' },
        { id: 11, className: 'Card', name: 'King' },
      ],
    },
    {
      id: 3,
      className: 'Hand',
      name: 'My Hand',
      children: [{ id: 12, className: 'Card', name: 'Queen' }],
    },
    {
      id: 4,
      className: 'Piece',
      notation: 'a1',
      attributes: { color: 'red', strength: 2, ready: false, player: { __playerRef: 2, seat: 2, color: '#00f', name: 'Bo' } },
    },
  ],
};

const EDIT_OPTIONS = {
  editable: { Piece: { color: 'text', strength: 'number', ready: 'boolean', charge: 'number', player: 'seat' } },
  seats: [{ seat: 1, name: 'Ann' }, { seat: 2, name: 'Bo' }],
};

let table: unknown = VIEW;
const answers = (overrides: Record<string, Record<string, unknown>> = {}): Op => async (op) => {
  if (op in overrides) return overrides[op]!;
  if (op === 'debug:deck-view' || op === 'debug:deck-view-at') return { success: true, view: table };
  if (op === 'debug:edit-options') return { success: true, ...EDIT_OPTIONS };
  return { success: true };
};

interface Vm { [key: string]: any }

const copied: unknown[] = [];

async function mountElements(handler: Op = answers(), props: { view?: unknown; historyIndex?: number | null } = {}) {
  const platformRequest = vi.fn<Op>(handler);
  const wrapper = mount(ElementsTab, {
    props: {
      view: VIEW,
      historyIndex: null,
      customDebugData: { seed: 42 },
      copy: (value: unknown) => { copied.push(value); },
      ...props,
    },
    global: { provide: { [GAME_CONTEXT_KEYS.platformRequest as symbol]: platformRequest } },
    attachTo: document.body,
  });
  await flushPromises();
  return { wrapper, platformRequest, vm: wrapper.vm as unknown as Vm };
}

const mounted: Array<{ unmount: () => void }> = [];
function track<T extends { wrapper: { unmount: () => void } }>(m: T): T {
  mounted.push(m.wrapper);
  return m;
}

afterEach(() => {
  while (mounted.length) mounted.pop()!.unmount();
  copied.length = 0;
  table = VIEW;
  vi.restoreAllMocks();
});

describe('ElementsTab', () => {
  it('groups every element with a numeric id by class name', async () => {
    const { vm } = track(await mountElements());
    expect(Object.keys(vm.groupedElements).sort()).toEqual(['Board', 'Card', 'Hand', 'MainDeck', 'Piece']);
    expect(vm.groupedElements.Card.map((e: any) => e.id).sort()).toEqual([10, 11, 12]);
  });
  it('filters element groups by name, notation, class and id', async () => {
    const { vm } = track(await mountElements());
    vm.elementSearchQuery = 'a1';
    await nextTick();
    expect(Object.keys(vm.filteredElementGroups)).toEqual(['Piece']);
    vm.elementSearchQuery = '12';
    await nextTick();
    expect(Object.keys(vm.filteredElementGroups)).toEqual(['Card']);
  });
  it('selecting an element highlights it and selecting it again clears it', async () => {
    const { wrapper, vm } = track(await mountElements());
    const piece = vm.groupedElements.Piece[0];
    vm.selectElement(piece);
    await nextTick();
    expect(vm.selectedElementId).toBe(4);
    expect((vm.selectedElement as { id: number }).id).toBe(4);
    vm.selectElement(piece);
    expect(vm.selectedElementId).toBeNull();
    expect(wrapper.emitted('highlight-element')).toEqual([[4], [null]]);
  });
  it('prefers notation, then name, then id for an element label', async () => {
    const { vm } = track(await mountElements());
    expect(vm.getElementDisplayName({ id: 4, notation: 'a1', name: 'x' })).toBe('a1');
    expect(vm.getElementDisplayName({ id: 4, name: 'x' })).toBe('x');
    expect(vm.getElementDisplayName({ id: 4 })).toBe('#4');
  });
  it('copies an element without its children', async () => {
    const { vm } = track(await mountElements());
    await vm.copyElementToClipboard(vm.groupedElements.MainDeck[0]);
    const written = copied.at(-1) as Record<string, unknown>;
    expect(written.children).toBeUndefined();
    expect(written.id).toBe(2);
  });

  it('renders whatever the game published as custom debug data', async () => {
    const { wrapper } = track(await mountElements());
    expect(wrapper.get('.custom-debug-section').text()).toContain('seed');
  });

  it('lists the table again from the host when a new view arrives', async () => {
    const { wrapper, vm } = track(await mountElements());
    table = { id: 90, className: 'Board', children: [{ id: 91, className: 'Token' }] };
    await wrapper.setProps({ view: { id: 90, className: 'Board' } });
    await flushPromises();
    expect(Object.keys(vm.groupedElements).sort()).toEqual(['Board', 'Token']);
  });
});

describe('ElementsTab selection when the element leaves the view (#901)', () => {
  const withoutPiece = { ...VIEW, children: VIEW.children.filter((child) => child.id !== 4) };

  it('clears the selection and the board highlight once the selected element is gone', async () => {
    const { wrapper, vm } = track(await mountElements());
    vm.selectElement(vm.groupedElements.Piece[0]);
    table = withoutPiece;
    await wrapper.setProps({ view: withoutPiece });
    await flushPromises();
    expect(vm.selectedElementId).toBeNull();
    expect(wrapper.emitted('highlight-element')).toEqual([[4], [null]]);
  });

  it('keeps the selection while the tab is not on screen, and clears it if the element is gone when it returns', async () => {
    const { wrapper, vm } = track(await mountElements());
    vm.selectElement(vm.groupedElements.Piece[0]);
    await wrapper.setProps({ view: undefined });
    expect(vm.selectedElementId).toBe(4);
    table = withoutPiece;
    await wrapper.setProps({ view: withoutPiece });
    await flushPromises();
    expect(vm.selectedElementId).toBeNull();
    expect(wrapper.emitted('highlight-element')).toEqual([[4], [null]]);
  });
});

describe('ElementsTab edits (#1989)', () => {
  const SEAT_VIEW = { id: 1, className: 'Board', children: [{ id: 2, className: 'MainDeck', name: 'Draw', children: [{ id: -1, className: 'Card' }] }] };

  async function selectPiece() {
    const mounted = track(await mountElements());
    mounted.vm.selectElement(mounted.vm.groupedElements.Piece[0]);
    await flushPromises();
    return mounted;
  }

  const editSent = (platformRequest: ReturnType<typeof vi.fn>, op: string) =>
    platformRequest.mock.calls.filter((call) => call[0] === op).map((call) => call[1]);

  it("lists the host's unfiltered table, so an element face down to this seat can be picked", async () => {
    const { vm } = track(await mountElements(answers(), { view: SEAT_VIEW }));
    expect(vm.groupedElements.Card.map((e: { id: number }) => e.id).sort()).toEqual([10, 11, 12]);
  });

  it('moves the selected element into the element chosen, as the last element there', async () => {
    const { wrapper, platformRequest } = await selectPiece();
    await wrapper.get('[data-testid="element-move-target"]').setValue('3');
    await wrapper.get('button[aria-label="Move into the element picked"]').trigger('click');
    await flushPromises();
    expect(editSent(platformRequest, 'debug:transfer-card')).toEqual([{ cardId: 4, targetDeckId: 3, position: 'last' }]);
  });

  it('offers every element as a place to move into except the one picked and what it holds (#1993)', async () => {
    const { wrapper, vm } = track(await mountElements());
    vm.selectElement(vm.groupedElements.MainDeck[0]);
    await flushPromises();
    const options = wrapper.findAll('[data-testid="element-move-target"] option').map((option) => option.text());
    expect(options).toEqual(['Board #1', 'My Hand #3', 'Queen #12', 'a1 #4']);
  });

  it("gives the selected element to a seat or to no one, showing who owns it now (#1993)", async () => {
    const { wrapper, platformRequest } = await selectPiece();
    const owner = wrapper.get<HTMLSelectElement>('[data-testid="element-attribute-player"]');
    expect(owner.findAll('option').map((option) => option.text())).toEqual(['None', 'Ann (seat 1)', 'Bo (seat 2)']);
    expect(owner.element.value).toBe('2');
    await owner.setValue('1');
    await wrapper.get('button[aria-label="Set player"]').trigger('click');
    await owner.setValue('');
    await wrapper.get('button[aria-label="Set player"]').trigger('click');
    await flushPromises();
    expect(editSent(platformRequest, 'debug:set-attribute')).toEqual([
      { elementId: 4, attribute: 'player', value: 1 },
      { elementId: 4, attribute: 'player', value: null },
    ]);
  });

  it('sets a number attribute that holds nothing yet (#1993)', async () => {
    const { wrapper, platformRequest } = await selectPiece();
    await wrapper.get('[data-testid="element-attribute-charge"]').setValue('4');
    await wrapper.get('button[aria-label="Set charge"]').trigger('click');
    await flushPromises();
    expect(editSent(platformRequest, 'debug:set-attribute')).toEqual([{ elementId: 4, attribute: 'charge', value: 4 }]);
  });

  it('sets each attribute the class lists, as the kind it lists', async () => {
    const { wrapper, platformRequest } = await selectPiece();
    await wrapper.get('[data-testid="element-attribute-color"]').setValue('blue');
    await wrapper.get('button[aria-label="Set color"]').trigger('click');
    await wrapper.get('[data-testid="element-attribute-strength"]').setValue('5');
    await wrapper.get('button[aria-label="Set strength"]').trigger('click');
    await wrapper.get('[data-testid="element-attribute-ready"]').setValue(true);
    await wrapper.get('button[aria-label="Set ready"]').trigger('click');
    await flushPromises();
    expect(editSent(platformRequest, 'debug:set-attribute')).toEqual([
      { elementId: 4, attribute: 'color', value: 'blue' },
      { elementId: 4, attribute: 'strength', value: 5 },
      { elementId: 4, attribute: 'ready', value: true },
    ]);
  });

  it("says why the host refused an edit", async () => {
    const mounted = track(await mountElements(answers({ 'debug:set-attribute': { success: false, error: 'Piece takes a number in strength' } })));
    mounted.vm.selectElement(mounted.vm.groupedElements.Piece[0]);
    await flushPromises();
    await mounted.wrapper.get('button[aria-label="Set strength"]').trigger('click');
    await flushPromises();
    expect(mounted.wrapper.get('[data-testid="element-edit-error"]').text()).toContain('Piece takes a number in strength');
  });

  it('says how to make an attribute editable when the class lists none', async () => {
    const { wrapper, vm } = track(await mountElements());
    vm.selectElement(vm.groupedElements.Card[0]);
    await flushPromises();
    expect(wrapper.find('[data-testid^="element-attribute-"]').exists()).toBe(false);
    expect(wrapper.get('[data-testid="element-edit"]').text()).toContain('static debugEditable');
  });

  it('offers no edits while time travelling, since they would change the live game', async () => {
    const { wrapper, vm } = track(await mountElements(answers(), { historyIndex: 1 }));
    vm.selectElement(vm.groupedElements.Piece[0]);
    await flushPromises();
    expect(wrapper.find('[data-testid="element-edit"]').exists()).toBe(false);
  });
});
