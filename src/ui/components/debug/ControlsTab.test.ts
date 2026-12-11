// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import ControlsTab from './ControlsTab.vue';
import { GAME_CONTEXT_KEYS } from '../../composables/useGameContext.js';

type Op = (op: string, payload: Record<string, unknown>) => Promise<Record<string, unknown>>;

const SAVED = { version: 1, gameType: 'squad', gameOptions: { playerCount: 2 }, actionHistory: [] };

function mountControls(handler: Op) {
  const platformRequest = vi.fn<Op>(handler);
  const wrapper = mount(ControlsTab, {
    props: { playerSeat: 1, seats: [1, 2], restartConfirming: false, historyHasMessages: false, showRawState: false },
    global: { provide: { [GAME_CONTEXT_KEYS.platformRequest as symbol]: platformRequest } },
    attachTo: document.body,
  });
  return { wrapper, platformRequest };
}

async function chooseFile(wrapper: ReturnType<typeof mountControls>['wrapper'], text: string): Promise<void> {
  const input = wrapper.get('[data-testid="load-state-file"]');
  Object.defineProperty(input.element, 'files', { value: [new File([text], 'state.json', { type: 'application/json' })] });
  await input.trigger('change');
  await flushPromises();
}

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

describe('ControlsTab saved state (#1989)', () => {
  it('saves the whole state the host holds as a JSON file', async () => {
    const created: Blob[] = [];
    URL.createObjectURL = vi.fn((blob: Blob) => { created.push(blob); return 'blob:state'; });
    URL.revokeObjectURL = vi.fn();
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const { wrapper } = mountControls(async (op) => (op === 'debug:save-state' ? { success: true, state: SAVED } : { success: true }));

    await wrapper.get('button[aria-label="Save the whole game state to a file"]').trigger('click');
    await flushPromises();

    expect(click).toHaveBeenCalledOnce();
    expect(JSON.parse(await created[0]!.text())).toEqual(SAVED);
    wrapper.unmount();
  });

  it('loads a saved state file into the game', async () => {
    const { wrapper, platformRequest } = mountControls(async () => ({ success: true }));
    await chooseFile(wrapper, JSON.stringify(SAVED));
    expect(platformRequest).toHaveBeenCalledWith('debug:load-state', { state: SAVED });
    expect(wrapper.find('[data-testid="saved-state-error"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it('says a file is not JSON without asking the host', async () => {
    const { wrapper, platformRequest } = mountControls(async () => ({ success: true }));
    await chooseFile(wrapper, 'not json');
    expect(platformRequest).not.toHaveBeenCalled();
    expect(wrapper.get('[data-testid="saved-state-error"]').text()).toBe(
      'state.json is not a JSON file. Load a file the debug panel saved, or one boardsmith dev --seed reads.',
    );
    wrapper.unmount();
  });

  it('clears the file picker even when the file cannot be read, so the same file can be picked again (#1989 review F7)', async () => {
    const { wrapper, platformRequest } = mountControls(async () => ({ success: true }));
    const input = wrapper.get('[data-testid="load-state-file"]');
    const cleared = vi.fn();
    Object.defineProperty(input.element, 'value', { configurable: true, get: () => 'state.json', set: cleared });
    const unreadable = { name: 'state.json', text: () => Promise.reject(new Error('The file could not be read.')) };
    Object.defineProperty(input.element, 'files', { value: [unreadable] });
    await input.trigger('change');
    await flushPromises();
    expect(cleared).toHaveBeenCalledWith('');
    expect(platformRequest).not.toHaveBeenCalled();
    expect(wrapper.get('[data-testid="saved-state-error"]').text()).toBe('The file could not be read.');
    wrapper.unmount();
  });

  it("says why the host refused a state", async () => {
    const { wrapper } = mountControls(async () => ({ success: false, error: 'That state was saved in a 3-player game' }));
    await chooseFile(wrapper, JSON.stringify(SAVED));
    expect(wrapper.get('[data-testid="saved-state-error"]').text()).toBe('That state was saved in a 3-player game');
    wrapper.unmount();
  });
});
