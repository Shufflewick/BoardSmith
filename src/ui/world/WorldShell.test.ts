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

/**
 * THE SHELL A BUNDLE MOUNTS FOR A RESIDENT WORLD (ShufflewickPub #128).
 *
 * What is proved here is the three states a game must never have to write --
 * a silent host, a refusal, a dropped connection -- and that everything else
 * is the game's own UI with the world in its props.
 */

/**
 * A world BOARD that renders what it was handed, so the props are visible in
 * the markup rather than asserted against the component's internals.
 *
 * Since #170 a world board is reached through the registry, exactly as a
 * table's is, and it declares the SHARED board-area props rather than the
 * hand-rolled prop bag `WorldShell` used to pass. Everything it used to draw
 * for itself -- the world's name, the seat, presence, the log, the refusal --
 * is the shell's now, which is the whole point of the ticket. What it still
 * gets are the world-only props no table has.
 */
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

/** Mount the shell over the registry, the way a bundle's `world.html` does. */
function mountShell() {
  return mount(WorldShell, { props: { uis: ROOMS_REGISTRY, displayName: 'Gloamhall' } });
}

function stateFrame(over: Record<string, unknown> = {}) {
  return {
    source: WORLD_HOST_SOURCE,
    type: 'world_state',
    phase: 'watching',
    // a `viewsFor` body is `{state, phase}` and `state` is the serialized element
    // tree -- the SAME call a table's `PlayerGameState.view` carries, which is what
    // lets AutoUI be a world's default board. Who is looking is NOT in it
    // (ShufflewickPub #408); `seat` beside it is where that lives.
    view: { phase: 'watching', state: { said: 'the fire is low' } },
    placeholders: [],
    seat: 4,
    // #244: the offers ride their own frame now, and `tell` below splits this
    // literal into the two the host actually sends. Composed together here
    // because a case's subject is "the host said the world is THIS and the
    // seat may do THAT", which is one fact from a test's point of view.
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
  // A COMMITTED STATE AND ITS OFFERS, IN THE ORDER THE HOST SENDS THEM (#244):
  // the projection first, then the verbs enumerated over it, stamped with the
  // same revision so the page applies them.
  const { actions, ...state } = frame;
  send(state);
  send({
    source: WORLD_HOST_SOURCE,
    type: 'world_offers',
    revision: state.revision,
    actions: actions ?? [],
  });
}

/**
 * Tell the shell what the world is, and wait for the BOARD.
 *
 * Two ticks, and the second is #204: the chrome arrives with the first view,
 * and a board mounts one tick after it so a game's documented
 * `<Teleport to="#bs-game-modal">` finds a host that is already in the
 * document. A case that only wants the chrome (a seat list, a notice) still
 * uses `tell` and one tick.
 */
async function drawn(wrapper: ReturnType<typeof mount>, data: unknown): Promise<void> {
  tell(wrapper, data);
  await flushPromises();
}

/**
 * A shell whose UI is a component NESTED inside another, reading the world
 * through `useWorld()` rather than through its props.
 *
 * The nesting is the point: `provide` reaches any depth, which is what saves a
 * world UI from threading `view` and `act` through every component it is made
 * of. `read` is what the nested component prints, so each case asserts on one
 * class name and one value.
 */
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

/**
 * A MOUNTED SHELL THAT HAS BEEN TOLD WHAT THE WORLD IS, with everything it
 * posts to the host recorded.
 *
 * Four cases need exactly this and differ only in what they do next, so it is
 * written once: a second copy is a copy free to drift into proving something
 * the first does not.
 */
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

  it('says hello to the host on mount so a quiet world still draws', () => {
    const posted: unknown[] = [];
    const spy = vi.spyOn(window.parent, 'postMessage').mockImplementation((m) => posted.push(m));
    const wrapper = mountShell();
    expect(posted).toContainEqual({ source: WORLD_UI_SOURCE, type: 'world_ready' });
    spy.mockRestore();
    wrapper.unmount();
  });

  it('renders the game\'s own UI with the world in its props', async () => {
    const wrapper = mountShell();
    await drawn(wrapper, stateFrame());
    expect(wrapper.find('.rooms').exists()).toBe(true);
    expect(wrapper.find('.seat').text()).toBe('4');
    expect(wrapper.find('.title').text()).toBe('Gloamhall Rooms');
    expect(wrapper.find('.verbs').text()).toBe('look,move');
    // The world's name, the seat list and the log are the SHELL's now — the
    // board no longer has to draw any of them, and no longer can lose them.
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

/**
 * ShufflewickPub #331: A WORLD'S NARRATION REACHES THE GAME'S OWN UI.
 *
 * The shell is what turns the wire into props, and until #331 there was no
 * wire to turn: the platform routed every event to the seats that could see
 * it and the host page dropped the payloads. A game could not draw a line of
 * chat, an emote or a blow landing without writing it into its own stored
 * state first.
 */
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
    // A frame that has only been narrated at has been told nothing about what
    // the world IS. Drawing the game's UI over a null view would put an empty
    // room on screen for a world that simply has not answered yet.
    const wrapper = mountShell();
    narrate(wrapper, [{ scope: 'world', payload: { dawn: true } }]);
    await nextTick();

    expect(wrapper.find('.rooms').exists()).toBe(false);
    expect(wrapper.text()).toContain('Looking around');
    wrapper.unmount();
  });
});

/**
 * #170: A WORLD GETS THE TABLE'S CHROME, AND THE GAME SUPPLIES THE BOARD.
 *
 * Four bundles were each hand-writing the same masthead, the same refusal line
 * and the same "waiting for your projection" panel against an untyped prop bag
 * that did not even match. These are the surfaces they no longer have to.
 */
describe('WorldShell — the shared chrome (#170)', () => {
  // A page finds the orders the LAST page left unanswered (#195), and these
  // cases are about the press, not about recovery -- so each starts with a
  // book nothing is outstanding in.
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
    // presence is [2, 4]: both here.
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

  /**
   * PRESS SOMETHING, HAVE THE WORLD REFUSE IT, AND ANSWER WHAT THE PLAYER WAS
   * TOLD.
   *
   * One helper for both roads into a refusal because the two tests below differ
   * only in WHICH CONTROL is pressed -- everything after the press is the same
   * frame answered the same way, and writing it twice would let one copy drift
   * into proving something the other does not.
   */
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
    // The host answers the request that press just sent.
    tell(wrapper, {
      source: WORLD_HOST_SOURCE,
      type: 'world_response',
      requestId: command.requestId,
      ok: false,
      message: sentence,
    });
    // A panel submit is several awaits deep in the controller before the
    // refusal lands, so drain the queue rather than counting ticks.
    await flushPromises();

    const said = toasts.value.slice(before);
    const assertive = wrapper.get('[data-bs-live-region="assertive"]').text();
    done();
    return { messages: said.map((t) => t.message), types: said.map((t) => t.type), assertive };
  }

  it('speaks a post-hoc refusal through the toast a table refuses through', async () => {
    const said = await refusedAfter(
      // The board's own control, which EMITS through `useWorld().act()`.
      async (wrapper) => void (await wrapper.find('.go').trigger('click')),
      'Your holding is bare.',
    );
    expect(said.messages).toContain('Your holding is bare.');
    expect(said.types).toContain('error');
    // A toast inserted with its text already in it is often not read, so a screen reader hears the live region (#1464).
    expect(said.assertive).toBe('Your holding is bare.');
  });

  /**
   * THE OTHER HALF OF #169.
   *
   * #169 fixed the board that EMITS: `useWorld().act()` used to drop its
   * outcome on the floor. But a world with no board of its own -- the supported
   * shape since #170/#181 -- never calls `act()` at all. Its player presses the
   * SHARED ACTION PANEL, which goes through `useActionController`, and a refusal
   * there set `lastError` and bumped `errorTick` with nobody in this shell
   * watching. So on the generic board a refused command was invisible in the
   * DOM: ShufflewickPub's e2e had to read the refusal off the `world_response`
   * frame because the page never said it (its docs/E2E-TESTING.md notes this as
   * a real gap upstream).
   */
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
    // Once it draws, it offers every room, as `useSelectable` does (#1644).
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
    // 50 rooms, each offered on the board, so the panel would hand the pick to the board.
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

/**
 * The shared chrome is drawn in `--bsg-*` tokens, and something has to emit
 * them. `GameShell` calls `applyTheme()` on mount; before #170 a world shell had
 * no chrome of its own so it never needed to, and the first browser pass over a
 * world showed exactly that: a seat list, a log and an action bar with no
 * surface, no lines and no colour, because every token resolved to nothing.
 */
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

/**
 * #195: A PAGE THAT RELOADED MID-ORDER FINISHES THE SENTENCE.
 *
 * The shell's own half of it: what the player SEES while an uncertain order is
 * being asked about again, and what they are told when the world answers. What
 * they are never shown is the order itself -- no sequence number, no retry
 * button, no question in the middle of a game.
 */
describe('WorldShell — recovering an order left over from the last page (#195)', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => localStorage.clear());

  /** The book the shipped order book keeps, as the last page left it. */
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

/**
 * #204: A WORLD'S CUSTOM BOARD MAY USE THE DOCUMENTED PLAIN TELEPORT.
 *
 * `<Teleport to="#bs-game-modal">` is what a game is told to write, and the
 * HOST is the shell's (`PlayShell` renders it). A board that mounts in the same
 * pass as the shell resolves that selector against a document the shell's own
 * DOM is not in yet: Vue mounts the Teleport with a null target, warns twice,
 * and the modal is simply absent when the player opens it.
 *
 * `GameShell` has held the board back one tick for exactly this since it was
 * written. This is the same guarantee, in the shell a world gets -- asserted
 * with a REAL Teleport rather than a stub, and with no target pre-created by
 * the test, because a pre-created one is the bug wearing a fixture's clothes.
 */
describe('WorldShell — the shell owns the modal host a board teleports into (#204)', () => {
  const Board = defineComponent({
    setup() {
      return () =>
        h('div', { class: 'rooms' }, [
          h(Teleport, { to: '#bs-game-modal' }, [h('p', { class: 'modal-line' }, 'A door.')]),
        ]);
    },
  });

  /** Mount the board, send `frames` in turn, and check its Teleport found the shell's host with no warning. */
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

    // AND IT LANDED IN THE HOST, which is the half a silent warning would hide.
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

/**
 * #212: A WORLD NEVER STARTS AN ACTION THE PLAYER DID NOT.
 *
 * The board bridge auto-starts a seat's SOLE available action, which is right
 * for a table -- one obvious move, pressed twice for no reason -- and wrong for
 * a world. A world's offer is enumerated over what one seat can SEE, so "the
 * only action" is a fact about a moment; a player who had just paid for a
 * building was put straight back into choosing another plot, and the surface
 * read as an order they never placed.
 */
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

    // The panel OFFERS it and has not ENTERED it: the controller holds no
    // action, which is what "the player has not started one" means.
    await flushPromises();
    expect(wrapper.find('[data-testid="bs-action-panel"]').text()).toContain('Construct building');
    expect((wrapper.vm as any).actionController.currentAction.value).toBeNull();
    wrapper.unmount();
  });

  it('does not re-enter it when the world moves under the player', async () => {
    // The shape of the report: a paid order lands, the world pushes a frame,
    // and the panel must not read that as the player asking to go again.
    const wrapper = mountShell();
    await drawn(wrapper, stateFrame({ actions: [soleAction] }));
    tell(wrapper, stateFrame({ actions: [soleAction], view: { player: 4, state: { moved: 1 } } }));
    await flushPromises();

    expect((wrapper.vm as any).actionController.currentAction.value).toBeNull();
    wrapper.unmount();
  });
});

/**
 * A CUSTOM UI THAT HANDS OVER EVERY SELECTION AT ONCE (#226).
 *
 * Lacuna's construction modal collects the plot and the building itself and
 * then starts the action with both already chosen. The first prefill landed
 * and the second was dropped, so the modal's "Construct building" button did
 * nothing: the panel went back to asking for a building the player had just
 * picked, and no command reached the world.
 *
 * The second selection is the one that goes over the wire. A world's offer is
 * enumerated with nothing bound, so the building list arrives only when the
 * panel re-asks with the plot bound (#378), and the prefill was being judged
 * against the empty offer while that answer was still in flight.
 */
describe('WorldShell — a custom UI that prefills every selection (#226)', () => {
  // The order book outlives a mount, so an unanswered command from one case
  // would be replayed into the next one's outbox (#195).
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
      // Enumerated with no plot bound, so the world has nothing to offer yet.
      { name: 'building', type: 'choice', prompt: 'Building', choices: [] },
    ],
  };

  /** Answer the panel's re-ask for the building list, the way the host does. */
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

    // Nothing was sent, the panel is still on the pick that needs correcting,
    // and the player is told which value it was.
    expect(posted.filter((m) => m.type === 'world_command')).toHaveLength(0);
    expect((wrapper.vm as any).actionController.currentPick.value?.name).toBe('building');
    expect(toasts.value.slice(before).map((t) => t.message)).toContain(
      'Cannot prefill "Building" with "observatory". Pick one of: University, Mine.'
    );

    spy.mockRestore();
    wrapper.unmount();
  });
});

/**
 * #282: A PANEL THAT HAS NOT BEEN TOLD THE VERBS YET SAYS SO.
 *
 * A world host publishes a committed projection FIRST and the verbs
 * enumerated over it SECOND (#244), because enumeration is an unbounded cost
 * the view does not depend on -- measured at 3.3 to 13 seconds on a
 * 1,600-sector world whose twenty-seven verbs each declare their own
 * partitions. Every push is therefore a gap: state on screen, verbs still
 * being worked out. And a world that moves several times over an attach --
 * an arrival command, the clock starting, a tick draining -- opens that gap
 * once per push, which is what a player sees as the panel filling in waves.
 *
 * The gap is inherent and the waves are honest; what was NOT honest is the
 * panel during them. An empty button list is the same markup as "this seat may
 * do nothing", so a reader -- a person or a script -- could not tell a verb
 * that is still coming from a verb this seat does not have, and read a missing
 * control as a missing feature.
 *
 * `offersPending` already answered the question on `useWorldHost`; it simply
 * never reached the panel. These cases hold it there.
 */
describe('WorldShell — the panel says when the verbs are still arriving (#282)', () => {
  /** The projection frame ALONE, which is the first half of every push. */
  function tellState(wrapper: ReturnType<typeof mount>, over: Record<string, unknown> = {}) {
    const { actions: _enumerated, ...state } = stateFrame(over);
    (wrapper.vm as any).host.handleMessage({ source: window.parent, origin: 'https://shufflewick.pub', data: state });
  }

  /** The verbs frame that follows it, stamped with the state it was over. */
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
    // In words, and announced: a script reads the testid, a player reads this,
    // and a screen reader is told without the panel stealing focus.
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

  /**
   * THE WAVES THEMSELVES, COUNTED RATHER THAN TIMED.
   *
   * BoardSmith #281's lesson: a wall-clock assertion about this would be
   * measuring the machine. What the report is actually about is the SEQUENCE --
   * how many times the offered set is replaced across one attach and the
   * command resolutions after it, and what the panel says in between -- so that
   * is what is counted here. Three pushes, three gaps, and the invariant that
   * matters holds at every reading.
   */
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

    // The staged arrival is real and is the thing being explained: the offered
    // set was replaced once per push and grew every time.
    expect(readings.filter((r) => !r.arriving).map((r) => r.verbs)).toEqual([
      ['look'],
      ['look', 'move'],
      ['look', 'move', 'trade'],
    ]);
    // And at NO reading was the panel an empty list with nothing said about it.
    expect(readings.every((r) => r.verbs.length > 0 || r.arriving)).toBe(true);

    wrapper.unmount();
  });
});

/**
 * #308: THE TOAST AND THE DISABLED-REASON TOOLTIP ARE THE ROOT SHELL'S.
 *
 * They used to live in `PlayShell`, which this shell renders only once it has
 * a view -- so the silent, refused and waiting states had neither. Mounted at
 * the root they exist in every state, exactly once, and resolve.
 */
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
    // The held action sits in the panel's "not available yet" fold (#1638).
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
