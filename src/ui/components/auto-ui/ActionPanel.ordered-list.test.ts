// @vitest-environment jsdom

import { describe, it, expect, vi } from 'vitest';
import { nextTick, ref } from 'vue';
import { mountPanel, stubActionController } from './action-panel-controller.test-helper.js';
import { documentHasFocus } from './document-has-focus.test-helper.js';

documentHasFocus();

const mockToast = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock('../../composables/useToast', () => ({
  useToast: () => mockToast,
}));

const repeats = (values: unknown[]) => values.map((value, i) => values.slice(0, i).filter((v) => v === value).length);

function mountRepair(
  values: unknown[],
  bounds: { min?: number; max?: number } = { min: 1, max: 3 },
  overrides: Record<string, unknown> = {},
  mountOptions: { attachTo?: HTMLElement } = {},
) {
  const controller = stubActionController({
    currentAction: ref('repair'),
    currentPick: ref({
      name: 'buildings',
      type: 'choice',
      prompt: 'Repair, in order',
      orderedList: bounds,
    }),
    currentChoices: ref([
      { value: 'university', display: 'University' },
      { value: 'shipyard', display: 'Shipyard' },
    ]),
    multiSelectDraft: ref({ selectionName: 'buildings', values, copies: repeats(values) }),
    ...overrides,
  });
  const wrapper = mountPanel(
    controller,
    { availableActions: ['repair'], isMyTurn: true },
    mountOptions,
  );
  return { wrapper, controller };
}

describe('ActionPanel ordered lists (#249)', () => {
  it('keeps the entries and Done when the narrowed choices come back empty (#1539)', () => {
    const { wrapper } = mountRepair(['university'], { min: 1, max: 3 }, { currentChoices: ref([]) });

    expect(wrapper.findAll('.ordered-list-entry')).toHaveLength(1);
    expect(wrapper.find('.ordered-list-remove').exists()).toBe(true);
    expect(wrapper.find('.done-button').exists()).toBe(true);
    wrapper.unmount();
  });

  it('draws an ADD button per choice rather than a checkbox', () => {
    const { wrapper } = mountRepair([]);

    const adds = wrapper.findAll('.ordered-list-add');
    expect(adds.map((b) => b.text())).toEqual(['University', 'Shipyard']);
    expect(wrapper.findAll('.multi-select-choice')).toHaveLength(0);
    wrapper.unmount();
  });

  it('appends on every press, so the same choice can be added TWICE', async () => {
    const appendListEntry = vi.fn(async () => {});
    const { wrapper } = mountRepair([], { min: 1, max: 3 }, { appendListEntry });

    const university = wrapper.findAll('.ordered-list-add')[0]!;
    await university.trigger('click');
    await university.trigger('click');

    expect(appendListEntry.mock.calls).toEqual([
      ['buildings', 'university'],
      ['buildings', 'university'],
    ]);
    wrapper.unmount();
  });

  it('shows the entries IN ORDER, numbered, repeats and all', () => {
    const { wrapper } = mountRepair(['shipyard', 'university', 'shipyard']);

    const entries = wrapper.findAll('.ordered-list-entry');
    expect(entries).toHaveLength(3);
    expect(entries.map((e) => e.text())).toEqual([
      expect.stringContaining('1'),
      expect.stringContaining('2'),
      expect.stringContaining('3'),
    ]);
    expect(entries[0]!.text()).toContain('Shipyard');
    expect(entries[1]!.text()).toContain('University');
    expect(entries[2]!.text()).toContain('Shipyard');
    wrapper.unmount();
  });

  it('removes the entry the player pointed at, BY INDEX, not by value', async () => {
    const removeListEntry = vi.fn();
    const { wrapper } = mountRepair(
      ['university', 'shipyard', 'university'],
      { min: 1, max: 3 },
      { removeListEntry },
    );

    await wrapper.findAll('.ordered-list-remove')[2]!.trigger('click');

    expect(removeListEntry).toHaveBeenCalledWith('buildings', 2);
    wrapper.unmount();
  });

  it('makes a capped choice available again when its occurrence is removed', async () => {
    const draft = ref({ selectionName: 'buildings', values: ['university'], copies: [0] });
    const { wrapper } = mountRepair([], { min: 1, max: 3 }, {
      currentChoices: ref([
        { value: 'university', display: 'University', maxOccurrences: 1 },
        { value: 'shipyard', display: 'Shipyard' },
      ]),
      multiSelectDraft: draft,
      removeListEntry: () => { draft.value = { selectionName: 'buildings', values: [], copies: [] }; },
    });

    const [university, shipyard] = wrapper.findAll('.ordered-list-add');
    expect(university!.attributes('aria-disabled')).toBe('true');
    expect(shipyard!.attributes('aria-disabled')).toBeUndefined();
    await wrapper.find('.ordered-list-remove').trigger('click');
    expect(university!.attributes('aria-disabled')).toBeUndefined();
    wrapper.unmount();
  });

  it('counts ENTRIES against the cap and explains a full list rather than going quiet', () => {
    const { wrapper } = mountRepair(['university', 'university', 'university']);

    expect(wrapper.text()).toContain('3/3');
    const add = wrapper.findAll('.ordered-list-add')[0]!;
    expect(add.attributes('aria-disabled')).toBe('true');
    expect(add.attributes('data-bs-disabled-reason')).toBeTruthy();
    wrapper.unmount();
  });

  it('keeps a choice with its OWN disabled reason unpressable, with that reason', () => {
    const { wrapper } = mountRepair([], { min: 1, max: 3 }, {
      currentChoices: ref([
        { value: 'university', display: 'University' },
        { value: 'shipyard', display: 'Shipyard', disabled: 'Already at full condition.' },
      ]),
    });

    const shipyard = wrapper.findAll('.ordered-list-add')[1]!;
    expect(shipyard.attributes('aria-disabled')).toBe('true');
    expect(shipyard.attributes('data-bs-disabled-reason')).toBe('Already at full condition.');
    wrapper.unmount();
  });

  it('holds Done until the minimum number of ENTRIES is reached, and says how many short', async () => {
    const confirmMultiSelect = vi.fn(async () => {});
    const { wrapper } = mountRepair([], { min: 2, max: 3 }, { confirmMultiSelect });

    const done = wrapper.find('.done-button');
    expect(done.attributes('aria-disabled')).toBe('true');
    expect(done.attributes('data-bs-disabled-reason')).toBe(
      'Add 2 more to continue (at least 2 required).',
    );
    wrapper.unmount();
  });

  function mountLiveRepair(values: unknown[]) {
    const draft = ref({ selectionName: 'buildings', values: [...values], copies: repeats(values) });
    const { wrapper } = mountRepair(
      values,
      { min: 1, max: 4 },
      {
        multiSelectDraft: draft,
        removeListEntry: (_name: string, index: number) => {
          const kept = draft.value.values.filter((_, at) => at !== index);
          draft.value = { selectionName: 'buildings', values: kept, copies: repeats(kept) };
        },
      },
      { attachTo: document.body },
    );
    return { wrapper, draft };
  }

  describe('reachability (#252)', () => {
    it('names the gesture on each Add button, not just the choice', () => {
      const { wrapper } = mountRepair([]);

      const adds = wrapper.findAll('.ordered-list-add');
      expect(adds.map((b) => b.attributes('aria-label'))).toEqual([
        'Add University',
        'Add Shipyard',
      ]);
      wrapper.unmount();
    });

    it('names the entries list, so what it is a list OF is spoken', () => {
      const { wrapper } = mountRepair(['university', 'shipyard']);

      const list = wrapper.find('.ordered-list-entries');
      expect(list.attributes('aria-label')).toBe('Entries added so far, in order');
      wrapper.unmount();
    });

    it('announces the count, because pressing Add changes nothing else spoken', () => {
      const { wrapper } = mountRepair(['university']);

      const count = wrapper.find('.ordered-list-count');
      expect(count.attributes('aria-live')).toBe('polite');
      expect(count.text()).toBe('Added: 1/3');
      wrapper.unmount();
    });

    it('keeps the keyboard in the list when an entry is removed', async () => {
      const { wrapper } = mountLiveRepair(['university', 'shipyard', 'university']);

      const middle = wrapper.findAll('.ordered-list-remove')[1]!;
      (middle.element as HTMLElement).focus();
      await middle.trigger('click');
      await nextTick();

      const remaining = wrapper.findAll('.ordered-list-remove');
      expect(remaining).toHaveLength(2);
      expect(document.activeElement).toBe(remaining[1]!.element);
      expect(remaining[1]!.attributes('aria-label')).toBe('Remove entry 2, University');
      wrapper.unmount();
    });

    it('falls back to the Add row when the last entry is removed', async () => {
      const { wrapper } = mountLiveRepair(['university']);

      const only = wrapper.find('.ordered-list-remove');
      (only.element as HTMLElement).focus();
      await only.trigger('click');
      await nextTick();

      expect(wrapper.findAll('.ordered-list-entry')).toHaveLength(0);
      expect(document.activeElement).toBe(wrapper.find('.ordered-list-add').element);
      wrapper.unmount();
    });

    it('leaves a player who tabbed elsewhere where they put themselves', async () => {
      const { wrapper } = mountLiveRepair(['university', 'shipyard']);
      const elsewhere = document.createElement('button');
      document.body.appendChild(elsewhere);
      elsewhere.focus();

      await wrapper.findAll('.ordered-list-remove')[0]!.trigger('click');
      await nextTick();

      expect(document.activeElement).toBe(elsewhere);
      elsewhere.remove();
      wrapper.unmount();
    });
  });

  it('submits the list through the shared confirm once the minimum is met', async () => {
    const confirmMultiSelect = vi.fn(async () => {});
    const { wrapper } = mountRepair(
      ['university', 'university'],
      { min: 2, max: 3 },
      { confirmMultiSelect },
    );

    const done = wrapper.find('.done-button');
    expect(done.attributes('aria-disabled')).toBeUndefined();
    await done.trigger('click');

    expect(confirmMultiSelect).toHaveBeenCalledWith('buildings');
    wrapper.unmount();
  });
});
