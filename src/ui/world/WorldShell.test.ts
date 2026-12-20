// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { defineComponent, h, nextTick, ref, Teleport } from 'vue';
import { mount, flushPromises } from '@vue/test-utils';
import WorldShell from './WorldShell.vue';
import { useWorld, type WorldContext } from './useWorld.js';
import { WORLD_HOST_SOURCE, WORLD_UI_SOURCE } from './worldProtocol.js';
import { orderBookKey } from './orderBook.js';
import { defineGameUIs, defaultUI, devUI } from '../game-uis.js';
import { useToast } from '../composables/useToast.js';
import { useDebugBridge, type DebugBridge } from '../composables/useDebugBridge.js';
import { countPageSingletons, unresolvedComponents } from '../components/page-singletons.test-helper.js';
import { worldAction } from '../../world/index.js';
import { offersFor, PARTITION } from '../../world/offer-fixture.test-helper.js';
import { definePlayerPreferences } from '../player-preferences.js';
import { actionHelpPreference } from '../composables/actionHelp.js';
import { useMenuCommands } from '../composables/menuCommands.js';
import { useHideChrome } from '../composables/hideChrome.js';
import { useActionHolds } from '../composables/actionHolds.js';
import { usePlayContext } from '../composables/useGameContext.js';
import AutoUI from '../components/auto-ui/AutoUI.vue';
import { anchorAttrs, candidateAttrs, useBoardInteraction } from '../composables/useBoardInteraction.js';

// The shell observes panel size for its modal viewport; jsdom has no layout observer.
vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });

const Rooms = defineComponent({
  props: {
    gameView: { type: null, required: true },
    playerSeat: { type: Number, required: true },
    availableActions: { type: Array, required: true },
    worldName: { type: null, required: true },
    presence: { type: null, required: true },
    events: { type: Array, required: true },
    phase: { type: String, required: true },
  },
  setup(props) {
    const world = useWorld();
    return () =>
      h('div', { class: 'rooms' }, [
        h('p', { class: 'seat' }, String(props.playerSeat)),
        h(
          'p',
          { class: 'narration' },
          props.events.map((event: any) => `${event.scope}:${JSON.stringify(event.payload)}`).join('|'),
        ),
        h('p', { class: 'awake' }, ((props.presence as number[] | null) ?? []).join(',')),
        h('p', { class: 'title' }, String(props.worldName)),
        h('p', { class: 'verbs' }, (props.availableActions as string[]).join(',')),
        h('p', { class: 'said' }, String((props.gameView as any)?.said ?? '')),
        h('button', { class: 'go', onClick: () => void world.act('move', { to: 'cellar' }) }, 'go'),
      ]);
  },
});

const ROOMS_REGISTRY = defineGameUIs({ Rooms: defaultUI(Rooms) });

function mountShell() {
  return mount(WorldShell, { props: { uis: ROOMS_REGISTRY, displayName: 'Gloamhall' } });
}

function stateFrame(over: Record<string, unknown> = {}) {
  return {
    source: WORLD_HOST_SOURCE,
    type: 'world_state',
    phase: 'watching',
    view: { phase: 'watching', state: { said: 'the fire is low' } },
    placeholders: [],
    seat: 4,
    actions: [{ name: 'look', selections: [] }, { name: 'move', selections: [] }],
    revision: 1,
    notice: null,
    worldName: 'Gloamhall Rooms',
    presence: [2, 4],
    ...over,
  };
}

function tell(wrapper: ReturnType<typeof mount>, data: unknown) {
  const send = (frame: unknown): void =>
    (wrapper.vm as any).host.handleMessage({ source: window.parent, origin: 'https://shufflewick.pub', data: frame });
  const frame = data as Record<string, unknown>;
  if (frame?.type !== 'world_state') {
    send(frame);
    return;
  }
  const { actions, ...state } = frame;
  send(state);
  send({
    source: WORLD_HOST_SOURCE,
    type: 'world_offers',
    revision: state.revision,
    actions: actions ?? [],
  });
}

// Two ticks: a board mounts a tick after the chrome so its Teleport to #bs-game-modal finds the host (#204).
async function drawn(wrapper: ReturnType<typeof mount>, data: unknown): Promise<void> {
  tell(wrapper, data);
  await flushPromises();
}

function mountNested(className: string, read: (world: WorldContext) => string) {
  const Nested = defineComponent({
    setup() {
      const world = useWorld();
      return () => h('span', { class: className }, read(world));
    },
  });
  const Outer = defineComponent({ setup: () => () => h('div', [h(Nested)]) });
  return mount(WorldShell, {
    props: { uis: defineGameUIs({ Outer: defaultUI(Outer) }), displayName: 'Gloamhall' },
  });
}

async function watching(): Promise<{
  wrapper: ReturnType<typeof mountShell>;
  posted: any[];
  done(): void;
}> {
  const posted: any[] = [];
  const spy = vi.spyOn(window.parent, 'postMessage').mockImplementation((m) => posted.push(m));
  const wrapper = mountShell();
  tell(wrapper, stateFrame());
  await flushPromises();
  return {
    wrapper,
    posted,
    done() {
      spy.mockRestore();
      wrapper.unmount();
    },
  };
}

describe('WorldShell', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('installs the rule that halts all CSS motion while motion is reduced (#1442 review F4)', () => {
    const wrapper = mountShell();
    expect(document.getElementById('bs-reduce-motion')?.textContent).toContain('.bs-reduce-motion *');
    wrapper.unmount();
  });

  it('says hello to the host on mount so a quiet world still draws, and that it draws the host\'s bar (#2085)', () => {
    const posted: unknown[] = [];
    const spy = vi.spyOn(window.parent, 'postMessage').mockImplementation((m) => posted.push(m));
    const wrapper = mountShell();
    expect(posted).toContainEqual({ source: WORLD_UI_SOURCE, type: 'world_ready', hostBar: true });
    spy.mockRestore();
    wrapper.unmount();
  });

  it('puts the host\'s items in its bar, with the unread messages, and sends the one picked to the host (#2085)', async () => {
    const { wrapper, posted, done } = await watching();
    tell(wrapper, { source: WORLD_HOST_SOURCE, type: 'host_chrome', items: ['home', 'messages'], unread: { messages: 3 } });
    await nextTick();
    const footer = wrapper.findAll('.side-footer :is(button, a)').map((el) => el.attributes('aria-label'));
    expect(footer).toEqual(expect.arrayContaining(['Back to Shufflewick', 'Messages, 3 unread']));
    await wrapper.get('.side-footer [aria-label="Messages, 3 unread"]').trigger('click');
    expect(posted).toContainEqual({ source: WORLD_UI_SOURCE, type: 'host_action', action: 'messages' });
    done();
  });

  it('renders the game\'s own UI with the world in its props', async () => {
    const wrapper = mountShell();
    await drawn(wrapper, stateFrame());
    expect(wrapper.find('.rooms').exists()).toBe(true);
    expect(wrapper.find('.seat').text()).toBe('4');
    expect(wrapper.find('.title').text()).toBe('Gloamhall Rooms');
    expect(wrapper.find('.verbs').text()).toBe('look,move');
    expect(wrapper.find('[data-testid="bs-seats"]').text()).toContain('Seat 4');
    expect(wrapper.find('[data-testid="bs-actionbar"]').exists()).toBe(true);
    expect(wrapper.find('.said').text()).toBe('the fire is low');
    expect(wrapper.find('.awake').text()).toBe('2,4');
    wrapper.unmount();
  });

  it('hands presence to a nested component through useWorld()', async () => {
    const wrapper = mountNested('nested-awake', (world) => (world.presence.value ?? []).join(','));
    await drawn(wrapper, stateFrame());
    expect(wrapper.find('.nested-awake').text()).toBe('2,4');
    wrapper.unmount();
  });

  it('sends an action the game\'s UI emitted', async () => {
    const { wrapper, posted, done } = await watching();
    await wrapper.find('.go').trigger('click');
    const command = posted.find((m) => m.type === 'world_command');
    expect(command).toMatchObject({ source: WORLD_UI_SOURCE, action: 'move', args: { to: 'cellar' } });
    done();
  });

  it('shows the refusal the host worded, and no board', async () => {
    const wrapper = mountShell();
    tell(wrapper, stateFrame({ phase: 'refused', view: null, notice: 'You are not a member of this world.' }));
    await nextTick();
    expect(wrapper.text()).toContain('You are not a member of this world.');
    expect(wrapper.find('.rooms').exists()).toBe(false);
    wrapper.unmount();
  });

  it('keeps the last view on screen when the connection drops, and says so', async () => {
    const wrapper = mountShell();
    tell(wrapper, stateFrame());
    await nextTick();
    tell(wrapper, stateFrame({ phase: 'lost', notice: 'The connection dropped.' }));
    await nextTick();
    expect(wrapper.text()).toContain('The connection dropped.');
    expect(wrapper.find('.said').text()).toBe('the fire is low');
    wrapper.unmount();
  });

  it('says so when the host never speaks, rather than showing an empty world', async () => {
    vi.useFakeTimers();
    const wrapper = mountShell();
    vi.advanceTimersByTime(20_000);
    await nextTick();
    expect(wrapper.text()).toContain('has not sent it any state');
    expect(wrapper.find('.rooms').exists()).toBe(false);
    wrapper.unmount();
  });

  it('hands the same world to a nested component through useWorld()', async () => {
    const wrapper = mountNested('nested-seat', (world) => String(world.seat.value));
    await drawn(wrapper, stateFrame());
    expect(wrapper.find('.nested-seat').text()).toBe('4');
    wrapper.unmount();
  });

  it('refuses to be used outside a shell rather than answering an empty world', () => {
    const Loose = defineComponent({
      setup() {
        useWorld();
        return () => h('div');
      },
    });
    expect(() => mount(Loose)).toThrow(/outside a WorldShell/);
  });

  it('refuses a host request rather than answering it with nothing, since a world has no host ops (#897)', async () => {
    let bridge!: DebugBridge;
    const Asker = defineComponent({
      setup() {
        bridge = useDebugBridge();
        return () => h('div');
      },
    });
    const wrapper = mount(WorldShell, {
      props: { uis: defineGameUIs({ Asker: defaultUI(Asker) }), displayName: 'Gloamhall' },
    });
    await drawn(wrapper, stateFrame());

    await expect(bridge.customDebug()).rejects.toThrow(/requires a host bridge/);
    wrapper.unmount();
  });
});

describe('WorldShell — narration (#331)', () => {
  function narrate(wrapper: ReturnType<typeof mount>, events: unknown[]) {
    tell(wrapper, { source: WORLD_HOST_SOURCE, type: 'world_events', events });
  }

  it('hands the log to the game\'s UI as a prop, oldest first', async () => {
    const wrapper = mountShell();
    tell(wrapper, stateFrame());
    narrate(wrapper, [{ scope: 'room:hall', payload: { said: 'hello' } }]);
    narrate(wrapper, [{ scope: 'world', payload: { dawn: true } }]);
    await flushPromises();

    expect(wrapper.find('.narration').text()).toBe(
      'room:hall:{"said":"hello"}|world:{"dawn":true}',
    );
    wrapper.unmount();
  });

  it('hands it to a nested component through useWorld() as well', async () => {
    const wrapper = mountNested('nested-narration', (world) =>
      world.events.value.map((event) => event.scope).join(','),
    );
    tell(wrapper, stateFrame());
    narrate(wrapper, [
      { scope: 'room:hall', payload: {} },
      { scope: 'world', payload: {} },
    ]);
    await flushPromises();

    expect(wrapper.find('.nested-narration').text()).toBe('room:hall,world');
    wrapper.unmount();
  });

  it('does not draw a board on narration alone, because narration is not a view', async () => {
    const wrapper = mountShell();
    narrate(wrapper, [{ scope: 'world', payload: { dawn: true } }]);
    await nextTick();

    expect(wrapper.find('.rooms').exists()).toBe(false);
    expect(wrapper.text()).toContain('Looking around');
    wrapper.unmount();
  });
});

describe('WorldShell — the shared chrome (#170)', () => {
  // The order book outlives a mount, so an unanswered command would replay into the next case (#195).
  beforeEach(() => localStorage.clear());

  it('draws the seat list, the log and the action bar the table draws', async () => {
    const wrapper = mountShell();
    await drawn(wrapper, stateFrame());
    expect(wrapper.find('[data-testid="bs-seats"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="bs-log"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="bs-action-panel"]').exists()).toBe(true);
    wrapper.unmount();
  });

  it('starts the action bar down when the game asks, and the player can still open it (#1439)', async () => {
    const wrapper = mount(WorldShell, {
      props: { uis: ROOMS_REGISTRY, displayName: 'Gloamhall', actionBarStartsCollapsed: true, preferences: definePlayerPreferences('gloamhall', {}) },
    });
    await drawn(wrapper, stateFrame());
    const bar = () => wrapper.get('[data-testid="bs-actionbar"]');
    expect(bar().classes()).toContain('collapsed');
    await wrapper.get('[data-testid="bs-actionbar-toggle"]').trigger('click');
    expect(bar().classes()).not.toContain('collapsed');
    wrapper.unmount();
  });

  it('starts the sidebar as the rail when the game asks, and the player can still open it (#1529)', async () => {
    const wrapper = mount(WorldShell, {
      props: { uis: ROOMS_REGISTRY, displayName: 'Gloamhall', sidebarStartsCollapsed: true },
    });
    await drawn(wrapper, stateFrame());
    const sidebar = () => wrapper.get('[data-testid="bs-seats"]');
    expect(sidebar().classes()).toContain('rail');
    await sidebar().get('.side-edge').trigger('click');
    expect(sidebar().classes()).not.toContain('rail');
    wrapper.unmount();
  });

  it('offers the seat its enumerated actions in the shared panel', async () => {
    const wrapper = mountShell();
    tell(wrapper, stateFrame());
    await nextTick();
    expect(wrapper.find('[data-testid="bs-action-panel"]').text().toLowerCase()).toContain('look');
    wrapper.unmount();
  });

  it("shows a world verb's grouped choices as categories in the shared panel (#1441)", async () => {
    const recruit = worldAction('recruit')
      .needs(() => [PARTITION])
      .chooseFrom('unit', {
        choices: ['Scout', 'Rifleman', 'Tank'],
        group: (unit) => (unit === 'Scout' ? [] : unit === 'Tank' ? ['Vehicles', 'Heavy'] : ['Infantry']),
      })
      .execute(() => {});
    // Through JSON, as the host relays the offer frame.
    const actions = JSON.parse(JSON.stringify(await offersFor([recruit], 'shell-groups')));
    const wrapper = mountShell();
    await drawn(wrapper, stateFrame({ actions }));
    const shown = () =>
      wrapper.findAll('.selection-input .choice-btn:not(.skip-btn)').map((button) => {
        const category = button.attributes('data-bs-choice-group');
        return category ? `[${category}]` : button.text();
      });
    const press = async (selector: string) => {
      await wrapper.get(selector).trigger('click');
      await flushPromises();
    };

    await press('[data-bs-action="recruit"]');
    expect(shown()).toEqual(['Scout', '[Infantry]', '[Vehicles]']);
    await press('[data-bs-choice-group="Vehicles"]');
    expect(shown()).toEqual(['[Heavy]']);
    await press('[data-bs-choice-group="Heavy"]');
    expect(shown()).toEqual(['Tank']);
    wrapper.unmount();
  });

  it('names the seats when the host says who they are, and numbers them when it does not', async () => {
    const numbered = mountShell();
    tell(numbered, stateFrame());
    await nextTick();
    expect(numbered.find('[data-testid="bs-seats"]').text()).toContain('Seat 4');
    numbered.unmount();

    const named = mountShell();
    tell(named, stateFrame({ players: [{ seat: 4, name: 'Ivy' }, { seat: 2, name: 'Rook' }] } as never));
    await nextTick();
    expect(named.find('[data-testid="bs-seats"]').text()).toContain('Ivy');
    named.unmount();
  });

  it('never invents "Player N" for a seat whose host sent an empty name (#1044)', async () => {
    const wrapper = mountShell();
    tell(wrapper, stateFrame({ players: [{ seat: 4, name: '' }, { seat: 2, name: 'Rook' }] } as never));
    await nextTick();
    const seats = wrapper.find('[data-testid="bs-seats"]').text();
    expect(seats).toContain('Rook');
    expect(seats).not.toContain('Player 4');
    wrapper.unmount();
  });

  it.each(['', '   '])('names a seat whose host sent the blank name %j "Seat N" (#1115)', async (blank) => {
    const wrapper = mountShell();
    tell(wrapper, stateFrame({ seat: 7, presence: [2, 7], players: [{ seat: 7, name: blank }, { seat: 2, name: 'Rook' }] } as never));
    await nextTick();
    const names = wrapper.findAll('[data-testid="bs-seats"] .player-name').map((n) => n.text());
    expect(names).toEqual(['Seat 7', 'Rook']);
    wrapper.unmount();
  });

  it('gives an unnamed seat its number as a token and a named seat its first letter (#1140)', async () => {
    const wrapper = mountShell();
    tell(wrapper, stateFrame({ seat: 7, presence: [2, 7], players: [{ seat: 7, name: '' }, { seat: 2, name: 'Rook' }] } as never));
    await nextTick();
    const tokens = wrapper.findAll('[data-testid="bs-seats"] .player-card .tok').map((t) => t.text());
    expect(tokens).toEqual(['7', 'R']);
    wrapper.unmount();
  });

  it('marks who is here on the seat rows rather than in a list of its own', async () => {
    const wrapper = mountShell();
    tell(wrapper, stateFrame({ players: [{ seat: 2, name: 'Rook' }, { seat: 4, name: 'Ivy' }] } as never));
    await nextTick();
    expect(wrapper.findAll('[data-testid="bs-seats"] .conn-status.is-online').length).toBe(2);
    wrapper.unmount();
  });

  it('puts a narration line in the log ONLY when the game wrote one', async () => {
    const wrapper = mountShell();
    tell(wrapper, stateFrame());
    tell(wrapper, {
      source: WORLD_HOST_SOURCE,
      type: 'world_events',
      events: [
        { scope: 'room:hall', payload: { said: 'hello' } },
        { scope: 'room:hall', payload: { said: 'hello' }, text: 'Rook says hello.' },
      ],
    });
    await nextTick();
    const log = wrapper.find('[data-testid="bs-log"]').text();
    expect(log).toContain('Rook says hello.');
    expect(log).not.toContain('{');
    wrapper.unmount();
  });

  it('trims a full tail without redrawing the lines it keeps (#1066)', async () => {
    // Text-less events share the tail with lines, so the offset must count lines, not events.
    const wrapper = mountShell();
    tell(wrapper, stateFrame());
    for (let n = 0; n < 150; n += 1) {
      tell(wrapper, {
        source: WORLD_HOST_SOURCE,
        type: 'world_events',
        events: [{ scope: 'world', payload: { n } }, { scope: 'world', payload: { n }, text: `line ${n}` }],
      });
    }
    await nextTick();
    const lineTexts = () => wrapper.findAll('[data-testid="bs-log"] .message .text').map((line) => line.text());
    expect(lineTexts()).toHaveLength(100);
    expect(lineTexts()[0]).toBe('line 50');
    const kept = wrapper.findAll('[data-testid="bs-log"] .message').map((line) => line.element);

    tell(wrapper, {
      source: WORLD_HOST_SOURCE,
      type: 'world_events',
      events: [{ scope: 'world', payload: {} }, { scope: 'world', payload: {}, text: 'line 150' }],
    });
    await nextTick();

    const lines = wrapper.findAll('[data-testid="bs-log"] .message');
    expect(lineTexts()[0]).toBe('line 51');
    expect(lineTexts()[lineTexts().length - 1]).toBe('line 150');
    // The same nodes: a role="log" region announces inserted nodes, not kept ones.
    expect(lines).toHaveLength(kept.length);
    expect(lines.slice(0, -1).every((line, i) => line.element === kept[i + 1])).toBe(true);
    wrapper.unmount();
  });

  it('says what an empty world log means, which is not what an empty table log means', async () => {
    const wrapper = mountShell();
    tell(wrapper, stateFrame());
    await nextTick();
    expect(wrapper.find('[data-testid="bs-log"]').text()).toContain('since you arrived');
    wrapper.unmount();
  });

  it('folds an offered-but-refused action, with its reason, into "not available yet" rather than hiding it (#1638)', async () => {
    const wrapper = mountShell();
    tell(wrapper, stateFrame({
      actions: [{ name: 'look', selections: [] }, { name: 'move', selections: [], disabled: 'the door is barred' }],
    }));
    await nextTick();
    await wrapper.get('[data-bs-unavailable-toggle]').trigger('click');
    expect(wrapper.find('[data-testid="bs-action-panel"]').html()).toContain('the door is barred');
    wrapper.unmount();
  });

  async function refusedAfter(
    press: (wrapper: ReturnType<typeof mountShell>) => Promise<void>,
    sentence: string,
  ): Promise<{ messages: unknown[]; types: unknown[]; assertive: string }> {
    const { toasts } = useToast();
    const before = toasts.value.length;
    const { wrapper, posted, done } = await watching();

    await press(wrapper);
    await nextTick();

    const command = posted.find((m) => m.type === 'world_command');
    expect(command, 'pressing it sends the world a command').toBeTruthy();
    tell(wrapper, {
      source: WORLD_HOST_SOURCE,
      type: 'world_response',
      requestId: command.requestId,
      ok: false,
      message: sentence,
    });
    // A panel submit is several awaits deep before the refusal lands, so drain the queue rather than count ticks.
    await flushPromises();

    const said = toasts.value.slice(before);
    const assertive = wrapper.get('[data-bs-live-region="assertive"]').text();
    done();
    return { messages: said.map((t) => t.message), types: said.map((t) => t.type), assertive };
  }

  it('speaks a post-hoc refusal through the toast a table refuses through', async () => {
    const said = await refusedAfter(
      async (wrapper) => void (await wrapper.find('.go').trigger('click')),
      'Your holding is bare.',
    );
    expect(said.messages).toContain('Your holding is bare.');
    expect(said.types).toContain('error');
    // A toast inserted with its text already in it is often not read, so a screen reader hears the live region (#1464).
    expect(said.assertive).toBe('Your holding is bare.');
  });

  it('speaks a refusal of an action taken through the shared panel, which is all a generic board has', async () => {
    const said = await refusedAfter(async (wrapper) => {
      const look = wrapper
        .findAll('[data-testid="bs-action-panel"] button')
        .find((button) => button.text().toLowerCase().includes('look'));
      expect(look, "the shared panel offers the world's enumerated action").toBeTruthy();
      await look!.trigger('click');
    }, 'It is too dark to see anything.');
    expect(said.messages).toContain('It is too dark to see anything.');
    expect(said.types).toContain('error');
    expect(said.assertive).toBe('It is too dark to see anything.');
  });

  it('speaks a refusal execute() makes before sending, for a button that ignores the result (#1342)', async () => {
    const { toasts } = useToast();
    const before = toasts.value.length;
    const { wrapper, posted, done } = await watching();
    tell(wrapper, stateFrame({
      revision: 2,
      actions: [{ name: 'look', selections: [] }, { name: 'move', selections: [], disabled: 'the door is barred' }],
    }));
    await flushPromises();

    await (wrapper.vm as any).actionController.execute('move', { to: 'cellar' });
    await flushPromises();

    const said = toasts.value.slice(before);
    expect(posted.some((m) => m.type === 'world_command')).toBe(false);
    expect(said.map((t) => t.message)).toEqual(['the door is barred']);
    expect(said.map((t) => t.type)).toEqual(['error']);
    expect(wrapper.get('[data-bs-live-region="assertive"]').text()).toBe('the door is barred');
    done();
  });

  it('names the fix rather than rendering blank when the registry resolves to nothing', async () => {
    const wrapper = mount(WorldShell, {
      props: {
        uis: { names: ['Broken'], defaultName: 'Broken', phoneName: null, entries: { Broken: { component: null, devOnly: false } } },
        displayName: 'Gloamhall',
      },
    });
    await drawn(wrapper, stateFrame());
    expect(wrapper.text()).toContain('defaultUI()');
    wrapper.unmount();
  });

  it('shows a board that throws in place of the board, keeps the panel, and draws it again on the next view (#1149)', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const Fragile = defineComponent({
      props: { gameView: { type: null, required: true } },
      setup: (props) => () => {
        if ((props.gameView as { said?: string })?.said === 'boom') throw new Error('no room here');
        return h('p', { class: 'fragile' }, 'drawn');
      },
    });
    const wrapper = mount(WorldShell, { props: { uis: defineGameUIs({ Fragile: defaultUI(Fragile) }), displayName: 'Gloamhall' } });
    await drawn(wrapper, stateFrame({ view: { phase: 'watching', state: { said: 'boom' } } }));
    expect(wrapper.find('[data-testid="bs-board-error"]').text()).toContain('no room here');
    expect(consoleError).toHaveBeenCalledTimes(1);
    expect(wrapper.find('[data-testid="bs-action-panel"]').text().toLowerCase()).toContain('look');
    await drawn(wrapper, stateFrame({ revision: 2 }));
    expect(wrapper.find('[data-testid="bs-board-error"]').exists()).toBe(false);
    expect(wrapper.find('.fragile').exists()).toBe(true);
    consoleError.mockRestore();
    wrapper.unmount();
  });

  it('lists a large pick in the panel while the board shows its error, and hands it back when the board draws (#1153)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const Fragile = defineComponent({
      props: { gameView: { type: null, required: true } },
      setup: (props) => {
        const board = useBoardInteraction();
        return () => {
          if ((props.gameView as { said?: string })?.said === 'boom') throw new Error('no room here');
          return h('p', { class: 'fragile' }, [
            'drawn',
            ...board.validElements.map(({ ref }) => h('button', { ...anchorAttrs(ref), ...candidateAttrs(board.candidateLabel(ref)) })),
          ]);
        };
      },
    });
    const rooms = Array.from({ length: 50 }, (_, i) => ({
      value: `r${i}`,
      display: `Room ${i}`,
      refs: [{ ref: { notation: `r${i}` }, role: 'target' }],
    }));
    const walk = { name: 'walk', prompt: 'Walk', selections: [{ name: 'room', type: 'choice', prompt: 'Which room?', choices: rooms }] };
    const wrapper = mount(WorldShell, { props: { uis: defineGameUIs({ Fragile: defaultUI(Fragile) }), displayName: 'Gloamhall' } });
    await drawn(wrapper, stateFrame({ actions: [walk], view: { phase: 'watching', state: { said: 'boom' } } }));
    const panel = () => wrapper.find('[data-testid="bs-action-panel"]');
    await panel().findAll('button').find((b) => b.text().includes('Walk'))!.trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-testid="bs-board-error"]').exists()).toBe(true);
    expect(panel().find('.board-handoff-btn').exists(), 'there is no board to choose on').toBe(false);
    expect(panel().findAll('.anchored-choice-btn')).toHaveLength(50);

    await drawn(wrapper, stateFrame({ actions: [walk], revision: 2 }));
    expect(wrapper.find('.fragile').exists()).toBe(true);
    expect(panel().findAll('.anchored-choice-btn')).toHaveLength(0);
    expect(panel().find('.board-handoff-btn').text()).toBe('Choose on the board (50)');
    wrapper.unmount();
  });

  it('renders the default UI and never a devUI() entry: a world has no dev UI switcher (#896)', async () => {
    const DevBoard = defineComponent({ setup: () => () => h('p', { class: 'dev-board' }, 'dev') });
    const wrapper = mount(WorldShell, {
      props: {
        uis: defineGameUIs({ Dev: devUI(async () => ({ default: DevBoard })), Rooms: defaultUI(Rooms) }),
        displayName: 'Gloamhall',
      },
    });
    await drawn(wrapper, stateFrame());
    expect(wrapper.find('.rooms').exists()).toBe(true);
    expect(wrapper.find('.dev-board').exists()).toBe(false);
    wrapper.unmount();
  });
});

describe('WorldShell — the chrome has tokens to be drawn in', () => {
  it('emits the theme on mount, as the table shell does', async () => {
    document.getElementById('bsg-tokens')?.remove();
    const wrapper = mountShell();
    await nextTick();
    const style = document.getElementById('bsg-tokens');
    expect(style, 'no --bsg-* tokens: the shared chrome would render unstyled').not.toBeNull();
    expect(style!.textContent).toContain('--bsg-bg');
    wrapper.unmount();
  });
});

describe('WorldShell — recovering an order left over from the last page (#195)', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => localStorage.clear());

  function leaveUnanswered(action: string, args: Record<string, unknown>): void {
    localStorage.setItem(
      orderBookKey(location.pathname),
      JSON.stringify([{ id: 'o-left-over', seat: 4, at: 1, action, args }]),
    );
  }

  it('asks the world again, with the same order and the same arguments', async () => {
    leaveUnanswered('found', { name: 'Ceres' });
    const { wrapper, posted, done } = await watching();

    const command = posted.find((m) => m.type === 'world_command');
    expect(command).toMatchObject({
      order: { id: 'o-left-over', at: 1 },
      action: 'found',
      args: { name: 'Ceres' },
    });
    expect(wrapper.text()).toContain('Checking what became of something you sent');
    done();
  });

  it('says an order had already gone through, rather than letting it be pressed again', async () => {
    leaveUnanswered('found', {});
    const { toasts } = useToast();
    const before = toasts.value.length;
    const { wrapper, posted, done } = await watching();
    const command = posted.find((m) => m.type === 'world_command');
    tell(wrapper, {
      source: WORLD_HOST_SOURCE,
      type: 'world_response',
      requestId: command.requestId,
      ok: true,
      replayed: true,
    });
    await flushPromises();

    const said = toasts.value.slice(before).map((t) => t.message);
    expect(said.join(' ')).toContain('had already gone through');
    expect(wrapper.get('[data-bs-live-region="polite"]').text()).toContain('had already gone through');
    expect(wrapper.text()).not.toContain('Checking what became of something you sent');
    done();
  });

  it('says nothing at all when there is nothing to recover', async () => {
    const { toasts } = useToast();
    const before = toasts.value.length;
    const wrapper = mountShell();
    tell(wrapper, stateFrame());
    await flushPromises();
    expect(toasts.value.slice(before)).toEqual([]);
    expect(wrapper.text()).not.toContain('Checking what became of something you sent');
    wrapper.unmount();
  });
});

describe('WorldShell — the shell owns the modal host a board teleports into (#204)', () => {
  const Board = defineComponent({
    setup() {
      return () =>
        h('div', { class: 'rooms' }, [
          h(Teleport, { to: '#bs-game-modal' }, [h('p', { class: 'modal-line' }, 'A door.')]),
        ]);
    },
  });

  async function expectTeleportLands(frames: unknown[]) {
    const warnings: string[] = [];
    const warn = vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
      warnings.push(args.map(String).join(' '));
    });
    const errors: string[] = [];
    const error = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      errors.push(args.map(String).join(' '));
    });

    const wrapper = mount(WorldShell, {
      props: {
        uis: defineGameUIs({ Board: defaultUI(Board) }),
        displayName: 'Gloamhall',
      },
      attachTo: document.body,
    });
    for (const frame of frames) {
      tell(wrapper, frame);
      await flushPromises();
    }

    const said = [...warnings, ...errors].join('\n');
    expect(said).not.toContain('Failed to locate Teleport target');
    expect(said).not.toContain('Invalid Teleport target');

    const host = document.querySelector('#bs-game-modal');
    expect(host, 'the shell renders the modal host').not.toBeNull();
    expect(host?.querySelector('.modal-line')?.textContent).toBe('A door.');

    warn.mockRestore();
    error.mockRestore();
    wrapper.unmount();
  }

  it('mounts a board whose Teleport finds the shell\'s host, with no Vue warning', async () => {
    await expectTeleportLands([stateFrame()]);
  });

  it('waits for the host again when the chrome comes back after a refusal (#897)', async () => {
    await expectTeleportLands([
      stateFrame(),
      stateFrame({ phase: 'refused', view: null, notice: 'You are not a member of this world.', revision: 2 }),
      stateFrame({ revision: 3 }),
    ]);
  });
});

describe('WorldShell — the panel does not choose for the player (#212)', () => {
  beforeEach(() => localStorage.clear());

  const soleAction = {
    name: 'construct',
    prompt: 'Construct building',
    selections: [
      {
        name: 'plot',
        type: 'choice',
        prompt: 'Empty plot',
        choices: [{ value: 'plot-1', display: 'Plot 1' }],
      },
    ],
  };

  it('leaves a sole offered action unstarted until it is pressed', async () => {
    const wrapper = mountShell();
    await drawn(wrapper, stateFrame({ actions: [soleAction] }));

    await flushPromises();
    expect(wrapper.find('[data-testid="bs-action-panel"]').text()).toContain('Construct building');
    expect((wrapper.vm as any).actionController.currentAction.value).toBeNull();
    wrapper.unmount();
  });

  it('does not re-enter it when the world moves under the player', async () => {
    const wrapper = mountShell();
    await drawn(wrapper, stateFrame({ actions: [soleAction] }));
    tell(wrapper, stateFrame({ actions: [soleAction], view: { player: 4, state: { moved: 1 } } }));
    await flushPromises();

    expect((wrapper.vm as any).actionController.currentAction.value).toBeNull();
    wrapper.unmount();
  });
});

describe('WorldShell — a custom UI that prefills every selection (#226)', () => {
  // The order book outlives a mount, so an unanswered command would replay into the next case (#195).
  beforeEach(() => localStorage.clear());

  const buildAction = {
    name: 'build',
    prompt: 'Construct building',
    selections: [
      {
        name: 'plot',
        type: 'choice',
        prompt: 'Empty plot',
        choices: [
          { value: 'home:1@-2,1', display: 'Plot -2,1' },
          { value: 'home:1@0,0', display: 'Plot 0,0' },
        ],
      },
      { name: 'building', type: 'choice', prompt: 'Building', choices: [] },
    ],
  };

  function answerBuildingPick(wrapper: ReturnType<typeof mountShell>, posted: any[]) {
    const ask = posted.find((m) => m.type === 'world_pick');
    expect(ask).toMatchObject({ action: 'build', selection: 'building', args: { plot: 'home:1@-2,1' } });
    tell(wrapper, {
      source: WORLD_HOST_SOURCE,
      type: 'world_pick_result',
      requestId: ask.requestId,
      ok: true,
      selection: {
        name: 'building',
        type: 'choice',
        prompt: 'Building',
        choices: [
          { value: 'university', display: 'University' },
          { value: 'mine', display: 'Mine' },
        ],
      },
    });
    return ask;
  }

  it('sends one command carrying both prefilled selections', async () => {
    const posted: any[] = [];
    const spy = vi.spyOn(window.parent, 'postMessage').mockImplementation((m) => posted.push(m));
    const wrapper = mountShell();
    await drawn(wrapper, stateFrame({ actions: [buildAction] }));

    void (wrapper.vm as any).actionController.start('build', {
      prefill: { plot: 'home:1@-2,1', building: 'university' },
    });
    await flushPromises();

    answerBuildingPick(wrapper, posted);
    await flushPromises();

    const commands = posted.filter((m) => m.type === 'world_command');
    expect(commands).toHaveLength(1);
    expect(commands[0]).toMatchObject({
      action: 'build',
      args: { plot: 'home:1@-2,1', building: 'university' },
    });
    expect((wrapper.vm as any).actionController.currentPick.value).toBeNull();

    spy.mockRestore();
    wrapper.unmount();
  });

  it('names the prefill that has to be corrected instead of dropping it in silence', async () => {
    const posted: any[] = [];
    const spy = vi.spyOn(window.parent, 'postMessage').mockImplementation((m) => posted.push(m));
    const { toasts } = useToast();
    const before = toasts.value.length;
    const wrapper = mountShell();
    await drawn(wrapper, stateFrame({ actions: [buildAction] }));

    void (wrapper.vm as any).actionController.start('build', {
      prefill: { plot: 'home:1@-2,1', building: 'observatory' },
    });
    await flushPromises();

    answerBuildingPick(wrapper, posted);
    await flushPromises();

    expect(posted.filter((m) => m.type === 'world_command')).toHaveLength(0);
    expect((wrapper.vm as any).actionController.currentPick.value?.name).toBe('building');
    expect(toasts.value.slice(before).map((t) => t.message)).toContain(
      'Cannot prefill "Building" with "observatory". Pick one of: University, Mine.'
    );

    spy.mockRestore();
    wrapper.unmount();
  });
});

describe('WorldShell — the panel says when the verbs are still arriving (#282)', () => {
  function tellState(wrapper: ReturnType<typeof mount>, over: Record<string, unknown> = {}) {
    const { actions: _enumerated, ...state } = stateFrame(over);
    (wrapper.vm as any).host.handleMessage({ source: window.parent, origin: 'https://shufflewick.pub', data: state });
  }

  function tellOffers(
    wrapper: ReturnType<typeof mount>,
    revision: number,
    names: readonly string[],
  ) {
    (wrapper.vm as any).host.handleMessage({
      source: window.parent,
      origin: 'https://shufflewick.pub',
      data: {
        source: WORLD_HOST_SOURCE,
        type: 'world_offers',
        revision,
        actions: names.map((name) => ({ name, selections: [] })),
      },
    });
  }

  const verbsOn = (wrapper: ReturnType<typeof mount>): string[] =>
    wrapper.findAll('[data-bs-action]').map((button) => button.attributes('data-bs-action') ?? '');

  const stillArriving = (wrapper: ReturnType<typeof mount>): boolean =>
    wrapper.find('[data-testid="bs-actions-pending"]').exists();

  it('says the verbs are still being worked out instead of drawing an empty panel', async () => {
    const wrapper = mountShell();
    tellState(wrapper, { revision: 7 });
    await flushPromises();

    expect(verbsOn(wrapper)).toEqual([]);
    expect(stillArriving(wrapper)).toBe(true);
    const pending = wrapper.find('[data-testid="bs-actions-pending"]');
    expect(pending.text()).toBe('Working out what you can do here…');
    expect(pending.attributes('role')).toBe('status');

    wrapper.unmount();
  });

  it('stops saying it the moment the verbs land', async () => {
    const wrapper = mountShell();
    tellState(wrapper, { revision: 7 });
    await flushPromises();
    tellOffers(wrapper, 7, ['look', 'move']);
    await flushPromises();

    expect(verbsOn(wrapper)).toEqual(['look', 'move']);
    expect(stillArriving(wrapper)).toBe(false);

    wrapper.unmount();
  });

  it('is never silently empty across a world that pushes three times', async () => {
    const wrapper = mountShell();
    const readings: { verbs: string[]; arriving: boolean }[] = [];
    const read = () => readings.push({ verbs: verbsOn(wrapper), arriving: stillArriving(wrapper) });

    const pushes: [number, string[]][] = [
      [1, ['look']],
      [2, ['look', 'move']],
      [3, ['look', 'move', 'trade']],
    ];
    for (const [revision, names] of pushes) {
      tellState(wrapper, { revision });
      await flushPromises();
      read();
      tellOffers(wrapper, revision, names);
      await flushPromises();
      read();
    }

    expect(readings.filter((r) => !r.arriving).map((r) => r.verbs)).toEqual([
      ['look'],
      ['look', 'move'],
      ['look', 'move', 'trade'],
    ]);
    expect(readings.every((r) => r.verbs.length > 0 || r.arriving)).toBe(true);

    wrapper.unmount();
  });
});

describe('WorldShell — the page\'s singletons are mounted at its root (#308)', () => {
  function mountWatchingWarnings(warnings: string[]) {
    return mount(WorldShell, {
      props: { uis: ROOMS_REGISTRY, displayName: 'Gloamhall' },
      global: { config: { warnHandler: (msg) => { warnings.push(msg); } } },
    });
  }

  it('has both before the host has said anything, when there is no PlayShell yet', async () => {
    const warnings: string[] = [];
    const wrapper = mountWatchingWarnings(warnings);
    await nextTick();
    expect(countPageSingletons(wrapper)).toEqual({ toast: 1, tooltip: 1 });
    expect(unresolvedComponents(warnings)).toEqual([]);
    wrapper.unmount();
  });

  it('has exactly one of each once the chrome is drawn', async () => {
    const warnings: string[] = [];
    const wrapper = mountWatchingWarnings(warnings);
    await drawn(wrapper, stateFrame());
    expect(countPageSingletons(wrapper)).toEqual({ toast: 1, tooltip: 1 });
    expect(unresolvedComponents(warnings)).toEqual([]);
    wrapper.unmount();
  });
});

describe('WorldShell — the controls menu (#1443)', () => {
  beforeEach(() => {
    localStorage.clear();
    document.body.innerHTML = '';
  });

  const menuItems = () => Array.from(document.body.querySelectorAll<HTMLElement>('[role="menu"] [role^="menuitem"]'));
  const menuItem = (text: string) => menuItems().find((el) => el.textContent?.includes(text));

  async function mountWithPreferences(over: Record<string, unknown> = {}, frame: Record<string, unknown> = {}) {
    const preferences = definePlayerPreferences('gloamhall', {
      torchlight: { label: 'Torchlight', description: 'Flickering light in the halls', default: true },
    });
    const Hall = defineComponent({
      setup() {
        const torchlight = preferences.use('torchlight');
        return () => h('div', { 'data-testid': 'hall' }, `torchlight:${torchlight.value}`);
      },
    });
    const wrapper = mount(WorldShell, {
      props: { uis: defineGameUIs({ Hall: defaultUI(Hall) }), displayName: 'Gloamhall', preferences, ...over },
      attachTo: document.body,
    });
    await drawn(wrapper, stateFrame(frame));
    await wrapper.get('button[aria-label="Game controls"]').trigger('click');
    return wrapper;
  }

  it('lists Reduce motion, Sound and then the world\'s own preferences, and none of a table\'s controls', async () => {
    const wrapper = await mountWithPreferences();
    expect(menuItems().map((el) => el.textContent?.trim())).toEqual(['Reduce motion', 'Sound', 'Torchlight']);
    expect(document.body.querySelector('[role="menu"]')!.textContent).not.toMatch(/Auto end turn|Undo|Zoom/);
    wrapper.unmount();
  });

  it('changes what the board reads the moment the player flips a preference', async () => {
    const wrapper = await mountWithPreferences();
    expect(wrapper.get('[data-testid="hall"]').text()).toBe('torchlight:true');
    menuItem('Torchlight')!.click();
    await nextTick();
    expect(wrapper.get('[data-testid="hall"]').text()).toBe('torchlight:false');
    expect(localStorage.getItem('boardsmith-preference:gloamhall:torchlight')).toBe('false');
    wrapper.unmount();
  });

  it("shows a world verb's help in the panel once the player turns on action help in the menu (#1449)", async () => {
    const search = worldAction('search')
      .needs(() => [PARTITION])
      .help('Look under the floorboards for anything hidden.')
      .execute(() => {});
    // Through JSON, as the host relays the offer frame.
    const actions = JSON.parse(JSON.stringify(await offersFor([search], 'shell-help')));
    actionHelpPreference().use('actionHelp').value = false;
    const wrapper = await mountWithPreferences({}, { actions });
    expect(wrapper.find('.action-help-btn').exists()).toBe(false);

    menuItem('Show action help')!.click();
    await nextTick();
    await wrapper.get('.action-help-btn').trigger('click');
    await nextTick();
    expect(document.body.querySelector('[role="tooltip"]')!.textContent).toContain('Look under the floorboards for anything hidden.');
    wrapper.unmount();
  });

  it("runs a world board's own command from the menu and hands focus back (#1448)", async () => {
    let searched = 0;
    const Hall = defineComponent({
      setup() {
        useMenuCommands(() => [{ label: 'Search the hall', run: () => searched++ }]);
        return () => h('div');
      },
    });
    const wrapper = mount(WorldShell, {
      props: { uis: defineGameUIs({ Hall: defaultUI(Hall) }), displayName: 'Gloamhall' },
      attachTo: document.body,
    });
    await drawn(wrapper, stateFrame());
    const trigger = wrapper.get<HTMLButtonElement>('button[aria-label="Game controls"]');
    trigger.element.focus();
    await trigger.trigger('click');
    await nextTick();
    menuItem('Search the hall')!.click();
    await nextTick();
    expect(searched).toBe(1);
    expect(document.body.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(trigger.element);
    wrapper.unmount();
  });

  it("hides the players panel and the action bar while a world board asks (#1538)", async () => {
    const fieldOnly = ref(true);
    const Hall = defineComponent({
      setup() {
        useHideChrome(() => fieldOnly.value);
        return () => h('div');
      },
    });
    const wrapper = mount(WorldShell, {
      props: { uis: defineGameUIs({ Hall: defaultUI(Hall) }), displayName: 'Gloamhall' },
      attachTo: document.body,
    });
    await drawn(wrapper, stateFrame());
    // jsdom applies no stylesheet: the class is what PlayShell's CSS hides the chrome under.
    const hidden = () => wrapper.get('.game-shell__game').classes().includes('chrome-hidden');
    expect(hidden()).toBe(true);
    fieldOnly.value = false;
    await nextTick();
    expect(hidden()).toBe(false);
    wrapper.unmount();
  });

  it("greys out the actions a world board holds, with the reason, until the hold lifts (#1450)", async () => {
    const replaying = ref(false);
    let boardSees: unknown;
    const Hall = defineComponent({
      props: { disabledActions: { type: Object, default: undefined } },
      setup(props) {
        useActionHolds(() => (replaying.value ? { move: 'Moving waits until the replay ends.' } : null));
        return () => {
          boardSees = props.disabledActions;
          return h('div');
        };
      },
    });
    const wrapper = mount(WorldShell, { props: { uis: defineGameUIs({ Hall: defaultUI(Hall) }), displayName: 'Gloamhall' } });
    await drawn(wrapper, stateFrame());
    const move = () => wrapper.get('[data-bs-action="move"]');
    expect(move().attributes('aria-disabled')).toBeUndefined();

    replaying.value = true;
    await nextTick();
    await wrapper.get('[data-bs-unavailable-toggle]').trigger('click');
    expect(move().attributes('aria-disabled')).toBe('true');
    expect(move().attributes('data-bs-disabled-reason')).toBe('Moving waits until the replay ends.');
    expect(boardSees).toEqual({ move: 'Moving waits until the replay ends.' });

    replaying.value = false;
    await nextTick();
    expect(move().attributes('aria-disabled')).toBeUndefined();
    wrapper.unmount();
  });

  it('cancels an open action a world board holds, and tells the player why without an error (#1461)', async () => {
    const replaying = ref(false);
    const Hall = defineComponent({
      setup() {
        useActionHolds(() => (replaying.value ? { move: 'Moving waits until the replay ends.' } : null));
        return () => h('div');
      },
    });
    const { toasts } = useToast();
    const before = toasts.value.length;
    const move = { name: 'move', prompt: 'Move', selections: [{ name: 'room', type: 'choice', prompt: 'Which room?', choices: [{ value: 'hall', display: 'Hall' }, { value: 'cellar', display: 'Cellar' }] }] };
    const wrapper = mount(WorldShell, { props: { uis: defineGameUIs({ Hall: defaultUI(Hall) }), displayName: 'Gloamhall' } });
    await drawn(wrapper, stateFrame({ actions: [{ name: 'look', selections: [] }, move] }));
    await wrapper.get('[data-bs-action="move"]').trigger('click');
    await nextTick();
    expect(wrapper.find('.cancel-btn').exists()).toBe(true);

    replaying.value = true;
    await nextTick();
    expect(wrapper.find('.cancel-btn').exists()).toBe(false);
    expect(toasts.value.slice(before).map((t) => [t.type, t.message])).toEqual([['info', 'Moving waits until the replay ends.']]);
    await flushPromises();
    expect(wrapper.get('[data-bs-live-region="polite"]').text()).toBe('Moving waits until the replay ends.');
    wrapper.unmount();
  });

  it('keeps the menu on the collapsed action bar', async () => {
    const wrapper = await mountWithPreferences({ actionBarStartsCollapsed: true });
    expect(wrapper.get('[data-testid="bs-actionbar"]').classes()).toContain('collapsed');
    expect(menuItem('Torchlight')).toBeDefined();
    wrapper.unmount();
  });
});

describe('WorldShell — a game may keep a put-down bar down when an action starts (#1519)', () => {
  async function askFromTheBoard(over: Record<string, unknown>) {
    const Hall = defineComponent({
      setup() {
        const { actionController } = usePlayContext();
        return () => h('button', { 'data-testid': 'ask', onClick: () => actionController.start('move') }, 'Move');
      },
    });
    const move = { name: 'move', prompt: 'Move', selections: [{ name: 'room', type: 'choice', prompt: 'Which room?', choices: [{ value: 'hall', display: 'Hall' }, { value: 'cellar', display: 'Cellar' }] }] };
    const wrapper = mount(WorldShell, {
      props: { uis: defineGameUIs({ Hall: defaultUI(Hall) }), displayName: 'Gloamhall', actionBarStartsCollapsed: true, preferences: definePlayerPreferences('gloamhall', {}), ...over },
    });
    await drawn(wrapper, stateFrame({ actions: [{ name: 'look', selections: [] }, move] }));
    await wrapper.get('[data-testid="ask"]').trigger('click');
    await flushPromises();
    return wrapper;
  }
  const barIsDown = (wrapper: ReturnType<typeof mount>) =>
    wrapper.get('[data-testid="bs-actionbar"]').classes().includes('collapsed');

  it('opens the put-down bar for a question when the game says nothing', async () => {
    const wrapper = await askFromTheBoard({});
    expect(barIsDown(wrapper)).toBe(false);
    wrapper.unmount();
  });

  it('keeps the put-down bar down for a question when the game opts out', async () => {
    const wrapper = await askFromTheBoard({ actionBarOpensForActions: false });
    expect(barIsDown(wrapper)).toBe(true);
    expect(wrapper.find('[data-testid="bs-actionbar-attention"]').exists()).toBe(true);
    wrapper.unmount();
  });
});

describe('WorldShell — how the action panel starts (#1826)', () => {
  beforeEach(() => {
    localStorage.clear();
    document.body.innerHTML = '';
  });
  const barIsDown = (wrapper: ReturnType<typeof mount>) =>
    wrapper.get('[data-testid="bs-actionbar"]').classes().includes('collapsed');
  const panelChoice = (label: string) =>
    Array.from(document.body.querySelectorAll<HTMLElement>('[role="group"][aria-label="Action panel"] [role="menuitemradio"]'))
      .find((el) => el.textContent?.trim() === label);

  function mountWorld(board: Parameters<typeof defaultUI>[0]) {
    return mount(WorldShell, {
      props: {
        uis: defineGameUIs({ Board: defaultUI(board) }),
        displayName: 'Gloamhall',
        actionBarStartsCollapsed: true,
        preferences: definePlayerPreferences('gloamhall', {}),
      },
      attachTo: document.body,
    });
  }

  it('offers Open and Closed in the menu, and the pick moves the bar', async () => {
    const wrapper = mountWorld(defineComponent({ setup: () => () => h('div', 'hall') }));
    await drawn(wrapper, stateFrame());
    expect(barIsDown(wrapper)).toBe(true);
    await wrapper.get('button[aria-label="Game controls"]').trigger('click');
    panelChoice('Open')!.click();
    await nextTick();
    expect(barIsDown(wrapper)).toBe(false);
    wrapper.unmount();
  });

  it('starts as the host says for a player who has not chosen', async () => {
    const wrapper = mountWorld(defineComponent({ setup: () => () => h('div', 'hall') }));
    tell(wrapper, { source: WORLD_HOST_SOURCE, type: 'init', actionPanel: 'open' });
    await drawn(wrapper, stateFrame());
    expect(barIsDown(wrapper)).toBe(false);
    wrapper.unmount();
  });

  it('always starts open on the automatic UI', async () => {
    const wrapper = mountWorld(AutoUI);
    await drawn(wrapper, stateFrame());
    expect(barIsDown(wrapper)).toBe(false);
    wrapper.unmount();
  });
});
