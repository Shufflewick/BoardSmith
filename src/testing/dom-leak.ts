import type { Component, ComponentPublicInstance } from 'vue';
import type { VueWrapper } from '@vue/test-utils';
import type { default as AutoUIComponent } from '../ui/components/auto-ui/AutoUI.vue';
import type { GameRootView } from '../ui/types.js';
import { isEngineRootField, type AnimationEvent, type ElementJSON, type SeatViewJSON } from '../engine/index.js';
import { PERSIST_KEY } from '../persistence/persistence.js';
import { isSerializedReference } from '../engine/utils/serializer.js';
import { HIDDEN_PLACEHOLDER_ATTRIBUTE, isHiddenPlaceholder } from '../engine/element/hidden-placeholder.js';
import type { BoardInteraction } from '../ui/composables/useBoardInteraction.js';
import type { LiveRegion } from '../ui/composables/useAnnouncer.js';
import type { TableSeat } from '../ui/composables/useTableSeat.js';
import type { WorldSeatHost } from '../ui/world/useWorldHost.js';
import type { WorldSeat } from '../ui/world/useWorldSeat.js';
import type { LayoutSize } from '../ui/composables/useLayoutSize.js';
import type { UseActionControllerReturn } from '../ui/composables/useActionControllerTypes.js';
import { tableBoardProps, worldBoardProps, type TableBoardProps, type WorldBoardProps } from '../ui/board-props.js';
import type { GameState } from '../client/types.js';
import type { PlayerGameState } from '../session/types.js';
import { buildPlayerState } from '../session/utils.js';
import { PickHandler } from '../session/pick-handler.js';
import { WorldRefusal } from '../world/index.js';
import { messageOf } from '../world/host/index.js';
import { TestGame } from './test-game.js';
import { TestWorld, type WorldSeatView } from './test-world.js';
import { importProjectTestUtils } from '#testing/project-test-utils';

/**
 * WHAT THIS GATE CAN BE AIMED AT: a table, or a persistent world.
 *
 * `createTestGame` and `createTestWorld` both answer it, and both are the real
 * thing rather than a stand-in -- a `TestGame`'s projection is the one the
 * snapshot runner sends a client, and a `TestWorld`'s is the one a world host
 * sends a browser, assembled by the host core itself (#262).
 *
 * The two members are the two halves of the diff this gate performs: what the
 * game or world HOLDS, against what this seat is actually SENT. Nothing here
 * names an identity field, which is what keeps the scan honest as a game's
 * state changes shape.
 */
export interface HiddenInfoSubject {
  /**
   * What this seat is sent -- the same payload a real client receives.
   * `state` is the redacted per-seat tree, which the scan diffs and mounts.
   */
  getPlayerView(seat: number): SeatProjection | Promise<SeatProjection>;
  /**
   * EVERY ELEMENT THIS GAME OR WORLD HOLDS, UNREDACTED.
   *
   * The ground truth a seat's frame is diffed against. A table reads it off its
   * live tree; a world reads it out of its store, because a world is resident
   * one partition at a time and there is no moment at which an engine holds all
   * of it.
   */
  unredactedElements(): readonly ElementJSON[] | Promise<readonly ElementJSON[]>;
}

/**
 * One seat's frame, in the shape both subjects answer: the redacted per-seat
 * tree. Everything else a board is given comes from the subject itself --
 * `renderAsSeat` mounts a table seat as GameShell does (#390, #406) and a world
 * seat as WorldShell does (#413).
 */
export interface SeatProjection {
  /** The redacted per-seat element tree: the game root as `toJSONForPlayer` writes it. */
  readonly state: SeatViewJSON;
}

/**
 * The shape `renderAsSeat`/`assertNoHiddenInfoLeak`'s `gameViewOverride` (and
 * a board's `gameView` prop) accept: a game root as `Game.toJSON()` writes it,
 * an `ElementJSON` tree (id/className/attributes/children/childCount/name; a
 * hidden placeholder is marked by `attributes.__hidden`, read with
 * isHiddenPlaceholder) whose root also carries phase, isFinished and settings.
 * `game.toJSON()` and `getPlayerView(seat).state` are already assignable to it,
 * so a deliberately-leaky override built from either needs no cast (#615); the
 * name is for a test that builds a view by hand.
 */
export type HiddenInfoGameView = GameRootView;

// AutoUI is imported dynamically: a static import would be evaluated before these jsdom stubs are installed.
function ensureBrowserApis(): void {
  if (typeof window === 'undefined') return;
  if (typeof window.matchMedia !== 'function') {
    window.matchMedia = ((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
  }
  if (typeof globalThis.ResizeObserver !== 'function') {
    class UnchangingSizeObserver {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    globalThis.ResizeObserver = UnchangingSizeObserver as unknown as typeof ResizeObserver;
    window.ResizeObserver = globalThis.ResizeObserver;
  }
}

let autoUIComponentPromise: Promise<typeof AutoUIComponent> | undefined;

function loadAutoUI(): Promise<typeof AutoUIComponent> {
  if (!autoUIComponentPromise) {
    ensureBrowserApis();
    autoUIComponentPromise = import('../ui/components/auto-ui/AutoUI.vue').then(
      (mod) => mod.default,
    );
  }
  return autoUIComponentPromise;
}

// Resolved from the project the tests run in, or a symlinked checkout's @vue/test-utils loads a second Vue (#389).
let mountFnPromise: Promise<typeof import('@vue/test-utils').mount> | undefined;

function loadMount(): Promise<typeof import('@vue/test-utils').mount> {
  mountFnPromise ??= loadProjectMount();
  return mountFnPromise;
}

async function loadProjectMount(): Promise<typeof import('@vue/test-utils').mount> {
  const { mount } = await importProjectTestUtils();
  await requireOneVue(mount);
  return mount;
}

// The check is a render because Vue shares the current instance across copies, so getCurrentInstance cannot tell them apart.
async function requireOneVue(mount: typeof import('@vue/test-utils').mount): Promise<void> {
  const { h, ref } = await import('vue');
  const shown = ref('before');
  const probe = mount({ render: () => h('i', shown.value) });
  shown.value = 'after';
  await probe.vm.$nextTick();
  const oneVue = probe.text() === 'after';
  probe.unmount();
  if (oneVue) return;
  throw new Error(
    "renderAsSeat found two copies of Vue in this test run: BoardSmith's UI uses one and your project's " +
      '@vue/test-utils loads another, so a board would render once and then never update. ' +
      "Make every import of 'vue' resolve to your project's one copy: keep `resolve: { dedupe: ['vue'] }` " +
      'in the vite config your vitest config uses (the one `boardsmith init` writes has it), and do not ' +
      'alias `vue` to another build of it. Then run the tests again.',
  );
}

function requireDom(): void {
  if (typeof document === 'undefined') {
    throw new Error(
      'renderAsSeat/assertNoHiddenInfoLeak require a DOM environment. ' +
        'Add `// @vitest-environment jsdom` as the first line of this test file.',
    );
  }
}

type ShellKind = 'table' | 'world';

const SHELL_NAME: Record<ShellKind, string> = { table: 'GameShell', world: 'WorldShell' };

let shellProvidedKeysPromise: Promise<Record<ShellKind, ReadonlySet<symbol>>> | undefined;

export function shellProvidedKeys(): Promise<Record<ShellKind, ReadonlySet<symbol>>> {
  shellProvidedKeysPromise ??= Promise.all([
    import('../ui/composables/useBoardInteraction.js'),
    import('../ui/composables/useGameContext.js'),
    import('../ui/composables/useAnimationEvents.js'),
    import('../ui/composables/useAnnouncer.js'),
    import('../ui/composables/useGameOverReveal.js'),
    import('../ui/composables/menuCommands.js'),
    import('../ui/composables/hideChrome.js'),
    import('../ui/composables/actionHolds.js'),
    import('../ui/world/useWorld.js'),
    import('../ui/composables/requestHostState.js'),
    import('../ui/composables/actionBarStart.js'),
  ]).then(([interaction, context, animation, announcer, gameOver, menu, hideChrome, holds, world, hostState, barStart]) => {
    const key = (k: unknown) => k as symbol;
    const allContext = Object.values(context.GAME_CONTEXT_KEYS).map(key);
    const playContext = context.PLAY_CONTEXT_KEY_NAMES.map((name) => key(context.GAME_CONTEXT_KEYS[name]));
    return {
      table: new Set([
        key(interaction.BOARD_INTERACTION_KEY),
        key(animation.ANIMATION_EVENTS_KEY),
        key(announcer.ANNOUNCER_KEY),
        key(gameOver.GAME_OVER_HOLDS_KEY),
        key(menu.MENU_COMMANDS_KEY),
        key(hideChrome.HIDE_CHROME_KEY),
        key(holds.ACTION_HOLDS_KEY),
        key(hostState.REQUEST_HOST_STATE_KEY),
        key(barStart.AUTO_UI_ON_SCREEN),
        ...allContext,
      ]),
      world: new Set([
        key(interaction.BOARD_INTERACTION_KEY),
        key(announcer.ANNOUNCER_KEY),
        key(menu.MENU_COMMANDS_KEY),
        key(hideChrome.HIDE_CHROME_KEY),
        key(holds.ACTION_HOLDS_KEY),
        key(barStart.AUTO_UI_ON_SCREEN),
        ...playContext,
        key(world.WORLD_CONTEXT_KEY),
      ]),
    };
  });
  return shellProvidedKeysPromise;
}

function keyTheShellLacks(kind: ShellKind, caller: string, key: string): string {
  const shell = SHELL_NAME[kind];
  const where = kind === 'world' ? 'in a real world' : 'at a real table';
  const instead =
    kind === 'world'
      ? "A world's board reads the world with useWorld() and the play context with usePlayContext(); " +
        'useGameContext() reads a table\'s whole context and throws in a world.'
      : "If this board belongs to a world, stub a world's shell with worldShellContext (or renderAsSeat with the TestWorld).";
  return (
    `${caller} was asked to provide ${key}, which ${shell} never provides, so a board that reads it would ` +
    `pass this test and throw ${where}. ${instead} Remove ${key} from provide.`
  );
}

async function refuseKeysTheShellLacks(kind: ShellKind, provide: Record<string | symbol, unknown>, caller: string): Promise<void> {
  const keys = await shellProvidedKeys();
  const other: ShellKind = kind === 'table' ? 'world' : 'table';
  for (const key of Object.getOwnPropertySymbols(provide)) {
    if (keys[other].has(key) && !keys[kind].has(key)) {
      throw new Error(keyTheShellLacks(kind, caller, key.description ?? key.toString()));
    }
  }
}

let seatRendererPromise: Promise<void> | undefined;

/**
 * Load everything `renderAsSeat` and `assertNoHiddenInfoLeak` render with:
 * your project's `@vue/test-utils`, AutoUI's module graph, the
 * board-interaction module and the table and world seat wiring.
 *
 * Call it with a top-level `await` in a test file that renders:
 *
 * ```ts
 * await preloadSeatRenderer();
 * ```
 *
 * Loading AutoUI compiles and evaluates its Vue components the first time, and
 * that is by far the slowest part of a render: seconds on a busy machine,
 * against a render of a few milliseconds (#354). Without this call the first
 * test in the file pays it inside its own timeout. At the top level it runs
 * while Vitest collects the file, where no test timeout applies. It loads once
 * per test file, and every later call returns the same promise.
 *
 * @throws Outside a jsdom test environment, with the same message a render gives.
 *   The promise rejects when the project has no `@vue/test-utils` installed, or
 *   when it and BoardSmith's UI run on two copies of Vue; each message says what
 *   to change.
 */
export function preloadSeatRenderer(): Promise<void> {
  requireDom();
  seatRendererPromise ??= Promise.all([
    loadMount(),
    loadAutoUI(),
    import('../ui/composables/useBoardInteraction.js'),
    import('../ui/composables/useTableSeat.js'),
    import('../ui/composables/useTurnDeadline.js'),
    import('../ui/world/useWorldSeat.js'),
    shellProvidedKeys(),
    import('../ui/components/LiveRegions.vue'),
  ]).then(() => undefined);
  return seatRendererPromise;
}

/**
 * The instance type of the component `renderAsSeat` mounted.
 *
 * A game passing its own board gets a wrapper over THAT board -- so
 * `wrapper.props('actionController')` names a prop the board declares. Before
 * this the return type was hard-wired to AutoUI's instance no matter what was
 * mounted, which made every custom-board caller's `props()` call a type error
 * the moment its tests were type-checked (ShufflewickPub #260).
 */
type RenderedInstance<C> = C extends abstract new (...args: never[]) => infer I ? I : unknown;

/**
 * What to render for a seat. `component` is the seam that lets this utility
 * check a game's OWN board instead of AutoUI — see {@link renderAsSeat}.
 */
export interface RenderAsSeatOptions<C extends Component = Component> {
  /**
   * TESTING-ONLY: render this view instead of the real per-seat view.
   *
   * Exists ONLY so `assertNoHiddenInfoLeak`'s own tests can prove the matcher
   * fails on a deliberately-injected leak (a leak-detector with no failing
   * case is unproven) — real callers should never pass it, since it renders
   * something other than what a real client would receive.
   */
  gameViewOverride?: GameRootView | null;
  /**
   * The game's own root UI component. When omitted, AutoUI is rendered.
   *
   * A game with a custom board is exactly the case where a hidden-info leak
   * matters most, and AutoUI's markup says nothing about markup the game
   * wrote itself: a card AutoUI never renders can still be painted, face-up,
   * by a custom renderer. Pass the component a real client mounts (the one
   * `src/ui/uis.ts` registers) and the scan runs against that instead.
   */
  component?: C;
  /**
   * Props merged OVER the standard contract props this function supplies:
   * `TableBoardProps` for a table seat and `WorldBoardProps` for a world seat,
   * exactly as the shell binds them. Use it for props specific to your
   * component.
   *
   * `gameView` is deliberately re-applied after this merge and cannot be
   * overridden here: rendering anything but the real per-seat view would make
   * a green result meaningless. Use `gameViewOverride` if you genuinely need
   * to (its own doc explains why you almost certainly do not).
   */
  componentProps?: Record<string, unknown>;
  /**
   * Values to `provide` to the mounted tree, merged OVER the defaults this
   * function supplies.
   *
   * A board reads some of what it needs from props and the rest by injection,
   * from what its shell provides. So this function stands in for the shell and
   * provides the same things, built by the same function. A table seat gets
   * what `<GameShell>` gives it (`useTableSeat`, #406): board interaction, the
   * game context (`useGameContext()`), the announcer and animation events. A
   * world seat gets what `<WorldShell>` gives it (`useWorldSeat`, #413): board
   * interaction, the shared half of the game context and the world itself
   * (`useWorld()`). A board that runs inside its shell mounts here with no
   * wiring from the caller.
   *
   * Pass your own interaction under `BOARD_INTERACTION_KEY` to hold a handle on
   * it: it is then the one the seat's controller drives, as the shell's is, so
   * its targets come from starting an action on the controller rather than
   * from pre-loading. Pass anything else your own board asks for.
   *
   * A key only the OTHER shell provides is refused (#453): a world's board
   * handed a table's `gameState` would pass here and throw in a real world.
   */
  provide?: Record<string | symbol, unknown>;
  /**
   * An action to open on the seat's controller once the board has mounted, as
   * a player would by choosing it (#405, #413 for a world seat).
   *
   * A board draws its targets while an action is open, and a target can carry
   * what it hides -- a blind pick labelled with the card's face. Those targets
   * come from the seat's own controller, as in GameShell, so this is the way to
   * render or scan that state: the targets and their labels are the game's own.
   * `args` fills the action's first picks, as `actionController.start(name,
   * { args })` does, to reach a later one.
   *
   * The action must be one the seat may take now and must still be open once
   * started; an action with nothing left to choose completes at once, and the
   * controller refuses to take a move, so that is an error rather than a render.
   * A world action that quotes stays open awaiting confirmation, with the
   * world's own quote for the draft.
   */
  startAction?: { name: string; args?: Record<string, unknown> };
}

/**
 * Mount a game UI headlessly as `seat`, using the real per-seat wire view
 * (`testGame.getPlayerView(seat).state`) unless `gameViewOverride` is given.
 *
 * Renders AutoUI by default, or `options.component` when supplied — the
 * latter is how a game checks the surface its players actually look at. The
 * board is given the seat's own actions and a real action controller, wired as
 * its shell wires it (see `seatContextFor`); the controller refuses to take a
 * move, so rendering never changes the game or the world. The seat's live
 * regions are drawn beside the board, as its shell draws them; read what the
 * board announces with `watchLiveRegion`.
 * The seat's `#bs-game-modal` host is put in the page, so a board's Teleported
 * modal renders there; unmount the wrapper to take it out of the page.
 *
 * @param subject - The TestGame or TestWorld to render from
 * @param seat - The seat to render as
 * @param options - What to render (see {@link RenderAsSeatOptions})
 * @throws If called outside a jsdom test environment (WR-03) — this file's
 *   own `// @vitest-environment jsdom` pragma only applies to tests IN THIS
 *   FILE, not to a caller's test file.
 */
export async function renderAsSeat<C extends Component = typeof AutoUIComponent>(
  subject: HiddenInfoSubject,
  seat: number,
  options: RenderAsSeatOptions<C> = {},
): Promise<VueWrapper<RenderedInstance<C>>> {
  const { wrapper } = await mountForSeat(subject, seat, options);
  return wrapper;
}

/**
 * What {@link tableShellContext} and {@link worldShellContext} take: values to
 * provide over the shell's own, as {@link RenderAsSeatOptions.provide} takes
 * them. A key the shell provides may be replaced (your own board interaction,
 * or a recording action controller), and a key no shell provides (your game's
 * own) may be added. A key only the other shell provides is refused.
 */
export interface ShellContextOptions {
  provide?: Record<string | symbol, unknown>;
}

/** A seat's shell context, for a test that mounts a component itself. */
export interface ShellContext {
  /**
   * Pass as `global.provide` to `mount()`. It holds exactly the keys the real
   * shell provides the board it mounts, built by the function the shell builds
   * them with, plus what `options.provide` added.
   */
  readonly provide: Record<string | symbol, unknown>;
  /** The seat's action controller, the one `provide` holds, for a board's `actionController` prop. */
  readonly actionController: UseActionControllerReturn;
  /** Stops the seat's watchers. Call it once the component is unmounted. */
  stop(): void;
}

async function shellContext(
  subject: HiddenInfoSubject,
  seat: number,
  options: ShellContextOptions,
  caller: string,
): Promise<ShellContext> {
  const seatContext = await stubbedSeat(subject, seat, options, caller);
  return { provide: seatContext.provide, actionController: seatContext.controller, stop: seatContext.stop };
}

/**
 * THE TABLE STUB (#453): what `GameShell` provides the board it mounts, for a
 * test that mounts a component with `mount()` rather than
 * {@link renderAsSeat}, built for `seat` of `game` by `useTableSeat`, the one
 * function GameShell builds it with. Use it instead of providing
 * `GAME_CONTEXT_KEYS` by hand: a hand-built context can offer what the shell
 * does not, and the board then passes its test and throws in play.
 *
 * @example
 * ```ts
 * const shell = await tableShellContext(testGame, 1);
 * const wrapper = mount(ScorePanel, { global: { provide: shell.provide } });
 * // ...
 * wrapper.unmount();
 * shell.stop();
 * ```
 * @throws Outside jsdom, for a subject that is not a TestGame, and for a
 *   provided key only a world's shell gives.
 */
export function tableShellContext(game: TestGame, seat: number, options: ShellContextOptions = {}): Promise<ShellContext> {
  if (!(game instanceof TestGame)) {
    return Promise.reject(
      new Error('tableShellContext stubs a table seat: hand it the TestGame from createTestGame. For a world, use worldShellContext.'),
    );
  }
  return shellContext(game, seat, options, 'tableShellContext');
}

/**
 * THE WORLD STUB (#453): what `WorldShell` provides the board it mounts, built
 * for `seat` of `world` by `useWorldSeat`, the one function WorldShell builds it
 * with. A world provides only the shared half of the game context, never a
 * table's `gameState`, `dueSeats`, `timeTravelDiff` or `turnDeadline`, so a
 * component that calls `useGameContext()` throws here exactly as it does in a
 * real world.
 *
 * @throws Outside jsdom, for a subject that is not a TestWorld, and for a
 *   provided key only a table's shell gives.
 */
export function worldShellContext(world: TestWorld, seat: number, options: ShellContextOptions = {}): Promise<ShellContext> {
  if (!(world instanceof TestWorld)) {
    return Promise.reject(
      new Error('worldShellContext stubs a world seat: hand it the TestWorld from createTestWorld. For a table, use tableShellContext.'),
    );
  }
  return shellContext(world, seat, options, 'worldShellContext');
}

interface MountedForSeat<C extends Component> {
  readonly wrapper: VueWrapper<RenderedInstance<C>>;
  readonly raised: unknown[];
  readonly boardPrompt: () => string | null;
  readonly spoken: readonly Spoken[];
  readonly modalHost: HTMLElement;
}

interface Spoken {
  level: keyof LiveRegion;
  text: string;
}

async function raiseWhatTheBoardDeferred(raised: unknown[], seat: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  const failures = raised.splice(0, raised.length);
  const first = failures[0];
  if (first === undefined) return;
  const detail = first instanceof Error ? first.message : String(first);
  const others = failures.length > 1 ? ` (and ${failures.length - 1} more after it)` : '';
  throw new Error(
    `The board rendered for seat ${seat} failed after it rendered${others}: ${detail}\n` +
      'It is raised here, as a failed assertion, because a failure that arrives after this ' +
      'assertion has resolved is reported as an unhandled rejection and leaves the run GREEN -- ' +
      'so the hidden-information scan would have reported a clean result having checked nothing. ' +
      "Fix the board's deferred work (an async lifecycle hook, a watcher, or a promise started " +
      'in setup()), then run this scan again.',
    { cause: first },
  );
}

// Deferred errors are collected and raised, since one escaping as an unhandled rejection lets the test pass unchecked (#267).
async function mountForSeat<C extends Component = typeof AutoUIComponent>(
  subject: HiddenInfoSubject,
  seat: number,
  options: RenderAsSeatOptions<C> = {},
): Promise<MountedForSeat<C>> {
  const mount = await loadMount();
  const component: Component = options.component ?? (await loadAutoUI());

  const seatContext = await stubbedSeat(subject, seat, options, 'renderAsSeat');
  const { gameView, provide } = seatContext;

  // Filtered to declared props, since an undeclared one lands on the root as a DOM attribute this scan would inspect.
  const props: Record<string, unknown> = options.component
    ? {
        ...retainDeclaredProps(options.component, {
          ...seatContext.contract,
          ...options.componentProps,
        }),
        gameView,
      }
    : { gameView, playerSeat: seat };

  const raised: unknown[] = [];
  const frame = document.createElement('div');
  const removeRegions = await drawLiveRegions(seatContext.liveRegion, frame);
  const { spoken, stopRecording } = await recordAnnouncements(seatContext.liveRegion);
  const { queuePostFlushCb } = await import('vue');
  const modalHost = openModalHost();
  const stopSeat = () => {
    seatContext.stop();
    removeRegions();
    stopRecording();
  };
  const claim = () => {
    claimModalHost(modalHost);
    queuePostFlushCb(() => claimModalHost(modalHost));
  };
  let wrapper: VueWrapper<RenderedInstance<C>>;
  try {
    wrapper = mount<Component>(component, {
      props,
      attachTo: frame,
      global: {
        provide,
        config: { errorHandler: (error: unknown) => raised.push(error) },
        plugins: [
          {
            install: (app) => {
              // Before each render and teardown, so a Teleport finds this seat's host and not another mounted seat's.
              app.mixin({
                beforeMount: claim,
                beforeUpdate: claim,
                beforeUnmount: claim,
                unmounted(this: ComponentPublicInstance) {
                  if (this.$parent === null) closeModalHost(modalHost);
                },
              });
              app.onUnmount(stopSeat);
            },
          },
        ],
      },
    }) as VueWrapper<RenderedInstance<C>>;
  } catch (failure) {
    stopSeat();
    closeModalHost(modalHost);
    throw failure;
  }

  try {
    await raiseWhatTheBoardDeferred(raised, seat);
    if (options.startAction) {
      await seatContext.openAction(options.startAction);
      await raiseWhatTheBoardDeferred(raised, seat);
    }
  } catch (failure) {
    wrapper.unmount();
    throw failure;
  }
  return { wrapper, raised, boardPrompt: seatContext.boardPrompt, spoken, modalHost };
}

const modalHosts: HTMLElement[] = [];
let modalHostHolder: HTMLElement | null = null;

// In the page so a Teleport's document-wide lookup finds it; the board is not, since seats mounted together would share ids.
function openModalHost(): HTMLElement {
  const host = document.createElement('div');
  document.body.append(host);
  modalHosts.push(host);
  return host;
}

function claimModalHost(host: HTMLElement): void {
  if (modalHostHolder === host || !modalHosts.includes(host)) return;
  modalHostHolder?.removeAttribute('id');
  host.id = 'bs-game-modal';
  modalHostHolder = host;
}

function closeModalHost(host: HTMLElement): void {
  const at = modalHosts.indexOf(host);
  if (at === -1) return;
  modalHosts.splice(at, 1);
  host.remove();
  if (modalHostHolder !== host) return;
  modalHostHolder = null;
  const latest = modalHosts.at(-1);
  if (latest) claimModalHost(latest);
}

async function recordAnnouncements(liveRegion: LiveRegion): Promise<{ spoken: Spoken[]; stopRecording: () => void }> {
  const { watch } = await import('vue');
  const spoken: Spoken[] = [];
  const stops = (['polite', 'assertive'] as const).map((level) =>
    watch(liveRegion[level], (text) => {
      if (text) spoken.push({ level, text });
    }, { flush: 'sync' }),
  );
  return { spoken, stopRecording: () => stops.forEach((stop) => stop()) };
}

async function drawLiveRegions(liveRegion: LiveRegion, frame: HTMLElement): Promise<() => void> {
  const [{ h, render }, { default: LiveRegions }] = await Promise.all([
    import('vue'),
    import('../ui/components/LiveRegions.vue'),
  ]);
  const element = document.createElement('div');
  const Regions = { render: () => h(LiveRegions, { polite: liveRegion.polite.value, assertive: liveRegion.assertive.value }) };
  render(h(Regions), element);
  frame.append(element);
  return () => render(null, element);
}

interface SeatContext {
  readonly gameView: GameRootView | null;
  readonly contract: TableBoardProps | WorldBoardProps;
  readonly controller: UseActionControllerReturn;
  readonly provide: Record<string | symbol, unknown>;
  readonly openAction: (request: NonNullable<RenderAsSeatOptions['startAction']>) => Promise<void>;
  readonly boardPrompt: () => string | null;
  readonly liveRegion: LiveRegion;
  readonly stop: () => void;
}

// A key only the other shell provides is refused, since a board reading it would pass its test and throw in play.
async function stubbedSeat(
  subject: HiddenInfoSubject,
  seat: number,
  options: Pick<RenderAsSeatOptions<Component>, 'provide' | 'gameViewOverride'>,
  caller: string,
): Promise<SeatContext> {
  requireDom();
  ensureBrowserApis();
  const shell = shellOf(subject, seat, caller);
  await refuseKeysTheShellLacks(shell.kind, options.provide ?? {}, caller);
  const { BOARD_INTERACTION_KEY, createBoardInteraction } = await import('../ui/composables/useBoardInteraction.js');
  const boardInteraction =
    (options.provide?.[BOARD_INTERACTION_KEY as symbol] as BoardInteraction | undefined) ?? createBoardInteraction();
  const seatContext = await seatContextFor(shell, seat, options, boardInteraction);
  const [{ AUTO_UI_ON_SCREEN }, { ref }] = await Promise.all([import('../ui/composables/actionBarStart.js'), import('vue')]);
  return {
    ...seatContext,
    provide: {
      [AUTO_UI_ON_SCREEN as symbol]: ref(0),
      ...seatContext.provide,
      ...options.provide,
      [BOARD_INTERACTION_KEY as symbol]: boardInteraction,
    },
  };
}

type ShellSubject = { kind: 'table'; table: TestGame } | { kind: 'world'; world: TestWorld };

function shellOf(subject: HiddenInfoSubject, seat: number, caller: string): ShellSubject {
  if (subject instanceof TestGame) return { kind: 'table', table: subject };
  if (subject instanceof TestWorld) return { kind: 'world', world: subject };
  throw new Error(
    `${caller} mounts a seat of a table or a world, built with createTestGame or createTestWorld, and ` +
      `seat ${seat}'s subject is neither. Hand it the TestGame or TestWorld your test drove.`,
  );
}

// Seat actions come from the published frame, not getPlayerView, which carries them under flowState (#390).
async function seatContextFor(
  shell: ShellSubject,
  seat: number,
  options: Pick<RenderAsSeatOptions<Component>, 'gameViewOverride'>,
  boardInteraction: BoardInteraction,
): Promise<SeatContext> {
  if (shell.kind === 'table') {
    const { table } = shell;
    const seatState = buildPlayerState(table.runner, seat, { includeActionMetadata: true });
    new PickHandler(table.runner).answerOpeningPicks(seat, seatState.actionMetadata);
    const gameView =
      options.gameViewOverride !== undefined ? options.gameViewOverride : seatState.view;
    return wireTableSeat(table, seat, seatState, gameView, boardInteraction);
  }
  const frame = await shell.world.getPlayerView(seat);
  const gameView = options.gameViewOverride !== undefined ? options.gameViewOverride : frame.state;
  return wireWorldSeat(shell.world, seat, frame, gameView, boardInteraction);
}

// Auto mode is off and the transport refuses moves, so a hidden-information scan never changes the game.
async function wireTableSeat(
  table: TestGame,
  seat: number,
  seatState: PlayerGameState,
  gameView: GameRootView | null,
  boardInteraction: BoardInteraction,
): Promise<SeatContext> {
  const [{ computed, effectScope, ref }, [{ useTableSeat }, { useTurnDeadline }], { useLayoutSize }] = await Promise.all([
    import('vue'),
    Promise.all([
      import('../ui/composables/useTableSeat.js'),
      import('../ui/composables/useTurnDeadline.js'),
    ]),
    import('../ui/composables/useLayoutSize.js'),
  ]);
  const picks = new PickHandler(table.runner);
  const frame = {
    flowState: table.runner.getFlowState(),
    state: seatState,
    playerSeat: seat,
    isSpectator: false,
  } as GameState;
  let boardPrompt: string | null = null;
  const scope = effectScope(true);
  let tableSeat!: TableSeat;
  let layout!: LayoutSize;
  scope.run(() => {
    layout = useLayoutSize();
    tableSeat = useTableSeat({
      state: ref(frame),
      gameView: computed(() => gameView),
      playerSeat: ref(seat),
      isMyTurn: ref(seatState.isMyTurn),
      boardInteraction,
      autoEndTurn: ref(false),
      isViewingHistory: ref(false),
      timeTravelDiff: ref(null),
      platformRequest: async (op) => {
        throw new Error(
          `renderAsSeat mounted seat ${seat}'s board with no host page, so the host request "${op}" has ` +
            'nothing to answer it. It is made by the debug tools, which run only inside boardsmith dev.',
        );
      },
      requestHostState: () => {
        throw new Error(
          `renderAsSeat mounted seat ${seat}'s board with no host page, so asking the host to re-send the game state ` +
            'has nothing to answer it. The auto-UI asks only when no state has come, and renderAsSeat always hands it one.',
        );
      },
      presentation: ref(undefined),
      debugHighlight: ref(null),
      turnDeadline: useTurnDeadline(ref(null)),
      sendAction: async (actionName) => ({
        success: false,
        error:
          `renderAsSeat mounted seat ${seat}'s board to render it, so "${actionName}" was not sent to the game. ` +
          `Take the move with testGame.doAction(${seat}, '${actionName}', args), then render the seat again.`,
      }),
      fetchPickChoices: async (actionName, pickName, player, args) =>
        picks.getPickChoices(actionName, pickName, player, args),
    });
  });
  return {
    gameView,
    contract: tableBoardProps(tableSeat, layout, {
      state: frame,
      players: tableSeat.players.value,
      myPlayer: tableSeat.myPlayer.value,
      gameView,
      playerSeat: seat,
      isViewingHistory: false,
      undo: async () => {
        throw new Error(
          `renderAsSeat mounted seat ${seat}'s board to render it, and a rendered seat has no session ` +
            'to undo against. Test undo through a session (createHeadlessSession), not a rendered board.',
        );
      },
      setBoardPrompt: (prompt) => {
        boardPrompt = prompt;
      },
    }),
    controller: tableSeat.controller,
    provide: Object.fromEntries(tableSeat.provisions),
    openAction: (request) => openSeatAction(tableSeat.controller, request, seat, seatState.availableActions ?? []),
    boardPrompt: () => boardPrompt,
    liveRegion: tableSeat.liveRegion,
    stop: () => scope.stop(),
  };
}

// Refuses to take a move, since a render that changed the world would not be a render.
async function wireWorldSeat(
  world: TestWorld,
  seat: number,
  frame: WorldSeatView,
  gameView: GameRootView | null,
  boardInteraction: BoardInteraction,
): Promise<SeatContext> {
  const [{ effectScope, ref, shallowRef }, { useWorldSeat }, { useLayoutSize }] = await Promise.all([
    import('vue'),
    import('../ui/world/useWorldSeat.js'),
    import('../ui/composables/useLayoutSize.js'),
  ]);
  const host: WorldSeatHost = {
    phase: ref('watching'),
    view: shallowRef(Object.assign({}, frame.view, { state: gameView })),
    seat: ref(seat),
    actions: shallowRef(frame.offers),
    offersPending: ref(false),
    notice: ref(null),
    worldName: ref(null),
    presence: ref(frame.presence),
    players: shallowRef([]),
    events: shallowRef([]),
    linesDropped: ref(0),
    acting: ref(false),
    act: async (command) => ({
      ok: false,
      message:
        `renderAsSeat mounted seat ${seat}'s board to render it, so "${command}" was not sent to the world. ` +
        `Take the move with world.take(${seat}, '${command}', args), then render the seat again.`,
    }),
    resolvePick: async (action, selection, args) => {
      try {
        return { ok: true, selection: await world.resolvePick(seat, action, selection, args) };
      } catch (error) {
        return refusedQuestion(error);
      }
    },
    quoteDraft: async (action, args) => {
      try {
        return { ok: true, quote: await world.quote(seat, action, args) };
      } catch (error) {
        return refusedQuestion(error);
      }
    },
  };
  const scope = effectScope(true);
  let worldSeat!: WorldSeat;
  let layout!: LayoutSize;
  scope.run(() => {
    layout = useLayoutSize();
    worldSeat = useWorldSeat({ host, boardInteraction });
  });
  return {
    gameView,
    contract: worldBoardProps(worldSeat, layout, host),
    controller: worldSeat.controller,
    provide: Object.fromEntries(worldSeat.provisions),
    openAction: (request) =>
      openSeatAction(worldSeat.controller, request, seat, worldSeat.play.availableActions.value),
    boardPrompt: () => null,
    liveRegion: worldSeat.liveRegion,
    stop: () => scope.stop(),
  };
}

function refusedQuestion(error: unknown): { ok: false; message: string; code?: string } {
  return { ok: false, message: messageOf(error), ...(error instanceof WorldRefusal ? { code: error.code } : {}) };
}

async function openSeatAction(
  controller: UseActionControllerReturn,
  { name, args }: NonNullable<RenderAsSeatOptions['startAction']>,
  seat: number,
  seatActions: readonly string[],
): Promise<void> {
  const mayTake = seatActions.length > 0 ? seatActions.map((action) => `"${action}"`).join(', ') : 'nothing';
  if (!seatActions.includes(name)) {
    throw new Error(
      `renderAsSeat could not open "${name}" for seat ${seat}: it is not offered to that seat now. ` +
        `startAction opens an action the seat may take now, and seat ${seat} may take ${mayTake}.`,
    );
  }
  await controller.start(name, args ? { args } : undefined);
  await new Promise((resolve) => setTimeout(resolve, 0));
  if (controller.currentAction.value !== name) {
    const held = controller.holdNotice.value?.reason;
    if (held) throw new Error(`"${name}" did not stay open for seat ${seat}: ${held}. The board holds it (useActionHolds), so open one it does not hold.`);
    const reason = controller.lastError.value ?? 'it completed or was cancelled as soon as it started';
    throw new Error(
      `"${name}" did not stay open for seat ${seat}: ${reason}. startAction holds an action open so the ` +
        'board shows its choices, and an action with nothing left to choose completes at once. Open one ' +
        'with a choice still to make (leave out any `args` that fill its last pick).',
    );
  }
}

// Props that cannot be introspected are all kept: filtering to nothing would scan an empty board and prove nothing.
function retainDeclaredProps(
  component: Component,
  candidate: Record<string, unknown>,
): Record<string, unknown> {
  const declared = (component as { props?: string[] | Record<string, unknown> }).props;
  if (declared === undefined) return candidate;

  const names = new Set(Array.isArray(declared) ? declared : Object.keys(declared));
  if (names.size === 0) return candidate;

  return Object.fromEntries(Object.entries(candidate).filter(([key]) => names.has(key)));
}

/**
 * A predicate allowlist: returns `true` for a marker that is a known,
 * legitimate false positive (e.g. a visible turn counter that happens to
 * equal a hidden card's rank) and should NOT fail the assertion.
 *
 * A narrow predicate (scoped to specific marker values/attributes) cannot
 * silently mask a real leak the way a broad allowlist could — the allowlist
 * test in dom-leak.test.ts proves a real leak still fails when a legitimate
 * overlapping value is exempted.
 *
 * **Scope allowances to `elementId`, not just `attribute`.** An attribute-wide
 * exemption (e.g. `ctx.attribute === 'rank'`) allows that attribute for EVERY
 * element, including ones the predicate's author never reasoned about — a
 * future element with a same-named attribute would be silently exempted too.
 * Prefer proving redundancy per-element, using `ctx.elementId` to look up
 * something you already know is safe about THAT specific element:
 *
 * ```ts
 * // Build elementId -> compound-name map from the actual game state.
 * const cardNamesById = new Map<number, string>();
 * for (const card of testGame.game.all(Card)) {
 *   if (card.name) cardNamesById.set(card.id, card.name);
 * }
 *
 * const allow: HiddenInfoLeakAllowPredicate = (marker, ctx) => {
 *   if (ctx.attribute !== 'rank' && ctx.attribute !== 'suit') return false;
 *   // Only exempt THIS element's rank/suit, and only because its own
 *   // compound `name` (a superset) is proven to already cover it.
 *   const name = cardNamesById.get(ctx.elementId);
 *   return typeof name === 'string' && name.includes(marker);
 * };
 * ```
 *
 * This still cannot detect a leak of the bare rank/suit *without* the
 * compound name also leaking (structurally redundant fields are redundant by
 * definition) — pair a scoped allowlist like this with a dedicated
 * regression test that injects a bare-field-only leak (no `allow` predicate)
 * to prove that gap is covered too. See go-fish's
 * `tests/no-hidden-info-dom-leak.test.ts` for a worked example of both.
 *
 * Each marker is asked about once with no `announcement`, which exempts it
 * everywhere, and again with `announcement` set for each announcement that
 * says it, which exempts it in that announcement only (#1472). A hidden value
 * that is also an ordinary word ("Will" in "you will draw") is accepted that
 * way; the failure message prints the exact entry.
 */
export type HiddenInfoLeakAllowPredicate = (
  marker: string,
  context: { attribute?: string; elementId: number; elementLabel: string; announcement?: string },
) => boolean;

export interface AssertNoHiddenInfoLeakOptions extends RenderAsSeatOptions {
  /** Caller-supplied allowlist predicate — see {@link HiddenInfoLeakAllowPredicate}. */
  allow?: HiddenInfoLeakAllowPredicate;
}

interface ForbiddenMarker {
  value: string;
  attribute?: string;
  elementId: number;
  elementLabel: string;
}

function indexNodesById(node: ElementJSON, into: Map<number, ElementJSON>): void {
  into.set(node.id, node);
  if (node.children) {
    for (const child of node.children) {
      indexNodesById(child, into);
    }
  }
}

function stringifyScalar(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return String(value);
  return undefined;
}

function stringifyImageValue(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object' && 'sprite' in (value as Record<string, unknown>)) {
    const sprite = (value as { sprite?: unknown }).sprite;
    return typeof sprite === 'string' ? sprite : undefined;
  }
  return undefined;
}

// $images.back is not identity: every hidden card of a type shows the same back.
function extractIdentityCandidates(
  json: ElementJSON,
): Array<{ attribute?: string; value: string }> {
  const candidates: Array<{ attribute?: string; value: string }> = [];

  if (json.name) {
    candidates.push({ attribute: 'name', value: json.name });
  }

  for (const [key, value] of Object.entries(json.attributes ?? {})) {
    if (key === '$image') {
      const s = stringifyImageValue(value);
      if (s) candidates.push({ attribute: '$image', value: s });
      continue;
    }
    if (key === '$images') {
      const images = value as Record<string, unknown> | undefined;
      if (images && typeof images === 'object') {
        for (const [side, imgVal] of Object.entries(images)) {
          if (side === 'back') continue;
          const s = stringifyImageValue(imgVal);
          if (s) candidates.push({ attribute: `$images.${side}`, value: s });
        }
      }
      continue;
    }
    if (key.startsWith('$')) continue;
    for (const s of identityStringsIn(value)) {
      candidates.push({ attribute: key, value: s });
    }
  }

  return candidates;
}

export const _identityCandidatesForTests = extractIdentityCandidates;

// Element and player references are skipped: their ids and seats are public, short numbers that collide.
function identityStringsIn(value: unknown, seen = new Set<unknown>()): string[] {
  const direct = stringifyScalar(value);
  if (direct !== undefined) return [direct];
  return nestedIdentityStrings(value, seen);
}

// Short numbers from inside a container collide with counters and scores on any page, so they are not markers.
const MIN_NESTED_NUMERIC_MARKER_DIGITS = 3;

function nestedIdentityStrings(value: unknown, seen: Set<unknown>): string[] {
  if (value === null || typeof value !== 'object') return [];
  if (isSerializedReference(value)) return [];
  if (seen.has(value)) return [];
  seen.add(value);

  const entries = Array.isArray(value) ? value : Object.values(value as Record<string, unknown>);
  return entries.flatMap((entry) => {
    const scalar = stringifyScalar(entry);
    if (scalar === undefined) return nestedIdentityStrings(entry, seen);
    if (typeof entry === 'number' && scalar.replace('-', '').length < MIN_NESTED_NUMERIC_MARKER_DIGITS) {
      return [];
    }
    return [scalar];
  });
}

function collectSurvivingValues(node: ElementJSON): Set<string> {
  const values = new Set<string>();
  if (node.name) values.add(node.name);

  for (const [key, value] of Object.entries(node.attributes ?? {})) {
    if (key === HIDDEN_PLACEHOLDER_ATTRIBUTE) continue;
    if (key === '$images' && value && typeof value === 'object') {
      for (const imgVal of Object.values(value as Record<string, unknown>)) {
        const s = stringifyImageValue(imgVal);
        if (s) values.add(s);
      }
      continue;
    }
    if (key === '$image') {
      const s = stringifyImageValue(value);
      if (s) values.add(s);
      continue;
    }
    // Must match the forbidden-marker extraction, or nested values that survived would read as forbidden (#20).
    for (const identity of identityStringsIn(value)) {
      values.add(identity);
    }
  }

  return values;
}

// The seat view drops these on purpose without them being secrets (#908); the sealed persistPrivate half still is one.
function isRootBookkeeping(key: string): boolean {
  return isEngineRootField(key) || key === PERSIST_KEY;
}

type SeatRootField = Exclude<keyof SeatViewJSON, keyof ElementJSON>;

// satisfies Record, so a field added to or dropped from the seat view fails the type check here.
const SEAT_ROOT_FIELDS = Object.keys({
  phase: true,
  isFinished: true,
  settings: true,
  animationEvents: true,
} satisfies Record<SeatRootField, true>) as SeatRootField[];

function comparableRootField(root: SeatViewJSON, field: SeatRootField): unknown {
  if (field !== 'animationEvents') return root[field];
  return root.animationEvents?.map(({ id: _id, seatIds: _seatIds, ...event }: AnimationEvent) => event);
}

function rootFieldCandidates(root: SeatViewJSON, seatView: SeatViewJSON): Array<{ attribute: string; value: string }> {
  const sent = new Set(identityStringsIn(seatView));
  return SEAT_ROOT_FIELDS.flatMap((field) =>
    identityStringsIn(comparableRootField(root, field))
      .filter((value) => !sent.has(value))
      .map((value) => ({ attribute: field, value })),
  );
}

interface LeakDetectionData {
  markers: ForbiddenMarker[];
  ownValuesById: Map<number, Set<string>>;
}

// Exempts only an owner's own values containing the marker, never a whole surface just because ids differ (#1720).
function deriveLeakDetectionData(
  unredacted: readonly ElementJSON[],
  finalTree: SeatViewJSON,
): LeakDetectionData {
  const nodesById = new Map<number, ElementJSON>();
  indexNodesById(finalTree, nodesById);

  const markers: ForbiddenMarker[] = [];
  const ownValuesById = new Map<number, Set<string>>();

  for (const unfiltered of unredacted) {
    const isRoot = unfiltered.id === finalTree.id;
    const candidates = extractIdentityCandidates(unfiltered).filter(
      (c) => !(isRoot && c.attribute !== undefined && isRootBookkeeping(c.attribute)),
    );
    const elementLabel = `${unfiltered.className}#${unfiltered.id}`;
    if (isRoot) {
      for (const c of rootFieldCandidates(unfiltered as SeatViewJSON, finalTree)) {
        markers.push({ ...c, elementId: unfiltered.id, elementLabel });
      }
    }
    if (candidates.length === 0) continue;

    const node = nodesById.get(unfiltered.id);
    const elementHidden = !node || isHiddenPlaceholder(node);

    if (elementHidden) {
      for (const c of candidates) {
        markers.push({
          value: c.value,
          attribute: c.attribute,
          elementId: unfiltered.id,
          elementLabel,
        });
      }
    } else {
      const surviving = collectSurvivingValues(node);
      ownValuesById.set(unfiltered.id, surviving);
      for (const c of candidates) {
        if (!surviving.has(c.value)) {
          markers.push({
            value: c.value,
            attribute: c.attribute,
            elementId: unfiltered.id,
            elementLabel,
          });
        }
      }
    }
  }

  return { markers: markers.filter((m) => m.value.length > 0), ownValuesById };
}

// AutoUI renderers write element identity into these attributes, so a leak here would otherwise go unseen.
const IDENTITY_BEARING_ATTRS = ['aria-label', 'alt', 'title', 'aria-description', 'aria-roledescription'];

const MODAL_WITHOUT_OWNER =
  "the seat's modal, where no data-element-id says which element it shows " +
  "(a board's modal is outside the board, so put data-element-id on what it shows if that is the seat's own element)";

interface SurfaceString {
  value: string;
  ownerId?: number;
  source?: string;
}

function findOwningElementId(el: Element): number | undefined {
  let current: Element | null = el;
  while (current) {
    const raw = current.getAttribute('data-element-id');
    if (raw !== null) {
      const parsed = Number(raw);
      if (!Number.isNaN(parsed)) return parsed;
    }
    current = current.parentElement;
  }
  return undefined;
}

// Not a blind text search: short numeric ranks collide with turn counters and scores on any page.
function collectScopedSurfaceStrings(root: Element): SurfaceString[] {
  const surfaces: SurfaceString[] = [];

  const visit = (el: Element) => {
    const ownerId = findOwningElementId(el);
    for (const attr of Array.from(el.attributes)) {
      if (attr.name.startsWith('data-')) {
        surfaces.push({ value: attr.value, ownerId });
      }
    }
    for (const attrName of IDENTITY_BEARING_ATTRS) {
      const value = el.getAttribute(attrName);
      if (value) surfaces.push({ value, ownerId });
    }
    if (el.tagName === 'IMG') {
      const src = el.getAttribute('src');
      if (src) surfaces.push({ value: src, ownerId });
    }
    const style = el.getAttribute('style');
    if (style && style.includes('background-image')) {
      surfaces.push({ value: style, ownerId });
    }
  };

  visit(root);
  root.querySelectorAll('*').forEach(visit);

  return surfaces;
}

// A spoken sentence is full of short words and numbers, so a one- or two-character marker proves nothing.
const MIN_SPOKEN_MARKER_LENGTH = 3;

function spokenForms(word: string): string[] {
  const base = word.toLowerCase();
  return [base, `${base}s`, ...(/(s|x|z|ch|sh)$/.test(base) ? [`${base}es`] : [])];
}

function saysWord(text: string, word: string): boolean {
  const said = text.toLowerCase();
  const joined = (char: string | undefined) => char !== undefined && /[\p{L}\p{N}]/u.test(char);
  return spokenForms(word).some((form) => {
    for (let at = said.indexOf(form); at !== -1; at = said.indexOf(form, at + 1)) {
      if (!joined(said[at - 1]) && !joined(said[at + form.length])) return true;
    }
    return false;
  });
}

// A shorter own value is skipped because it could cut the marker apart and hide a leak.
function withoutOwnValues(text: string, own: Iterable<string> | undefined, marker: string): string {
  if (!own) return text;
  const covered = new Array<boolean>(text.length).fill(false);
  for (const value of own) {
    if (!value.includes(marker)) continue;
    for (let at = text.indexOf(value); at !== -1; at = text.indexOf(value, at + 1)) covered.fill(true, at, at + value.length);
  }
  return text
    .split('')
    .map((unit, at) => (covered[at] ? '\0' : unit))
    .join('');
}

function refuseSpokenLeak(
  spoken: readonly Spoken[],
  markers: readonly ForbiddenMarker[],
  ownValuesById: LeakDetectionData['ownValuesById'],
  seat: number,
  allow: HiddenInfoLeakAllowPredicate = () => false,
): void {
  const shown = new Set([...ownValuesById.values()].flatMap((values) => [...values].map((value) => value.toLowerCase())));
  for (const marker of markers) {
    if (marker.value.length < MIN_SPOKEN_MARKER_LENGTH || spokenForms(marker.value).some((form) => shown.has(form))) continue;
    const { value, attribute, elementId, elementLabel } = marker;
    const leak = spoken.find(
      ({ text }) =>
        saysWord(withoutOwnValues(text.toLowerCase(), shown, value.toLowerCase()), value) &&
        !allow(value, { attribute, elementId, elementLabel, announcement: text }),
    );
    if (leak) {
      const quote = JSON.stringify;
      throw new Error(
        `Hidden-info leak: "${value}"` +
          `${attribute ? ` (attribute "${attribute}")` : ''} ` +
          `from ${elementLabel} is announced to seat ${seat}. ` +
          `Leaked via the ${leak.level} live region (announce): ${leak.text.slice(0, 200)}\n` +
          `If the word here is ordinary speech and not the hidden value, accept this one announcement with ` +
          `allow: (marker, ctx) => marker === ${quote(value)} && ctx.elementId === ${elementId} && ctx.announcement === ${quote(leak.text)}`,
      );
    }
  }
}

/**
 * Render `testGame` as `seat` (headlessly, via `renderAsSeat`) and throw if
 * any hidden element's identity leaks into the rendered markup.
 *
 * By default this renders AutoUI. **If your game ships a custom board, pass
 * `options.component`** — otherwise a green result says nothing about the
 * surface your players actually look at, which for a hidden-information game
 * is the only surface that matters:
 *
 * ```ts
 * import GameTable from '../src/ui/components/GameTable.vue';
 *
 * await assertNoHiddenInfoLeak(testGame, 1, { component: GameTable });
 * ```
 *
 * The board contract (`TableBoardProps`, as GameShell binds it) is supplied
 * automatically from the real game state, so most games need nothing else; add
 * `options.componentProps` for props your component declares beyond it.
 *
 * Forbidden markers are auto-derived from the difference between each
 * element's FULL unfiltered `toJSON()` identity and what survives into
 * seat N's FINAL per-seat tree — see {@link deriveLeakDetectionData}. This
 * honors a game's `static playerView` hook (content the hook strips is
 * forbidden too) and never relies on a hardcoded identity-field list.
 *
 * KNOWN LIMITATION (WR-01): boolean-valued attributes are NEVER treated as
 * identity candidates (see {@link stringifyScalar}) — `true`/`false` collide
 * with near-universal DOM substrings (`data-animatable="true"`,
 * `aria-pressed="true"`, etc.), so including them would false-positive on
 * almost any rendered page. This is safe for boolean *state* flags like
 * `Card.faceUp`, but if your game's HIDDEN information is itself a boolean
 * (e.g. a secret "isSpy" role flag, a hidden coin-flip result), this
 * assertion will NEVER catch it leaking. Supplement with `assertHidden`/
 * `isElementVisible` checks (see `visibility.ts`) for boolean secrets.
 *
 * @param subject - The TestGame or TestWorld to render from
 * @param seat - The seat to check for leaks
 * @param options - Allowlist predicate + (test-only) render override
 * @throws If a forbidden marker appears in a scoped DOM surface (data-*
 *   attribute value, img[src], inline background-image style, or a
 *   text-bearing accessibility/metadata attribute — aria-label, alt, title,
 *   aria-description, aria-roledescription) or in the last prompt the board
 *   set with `setBoardPrompt`, naming the leaked marker, the
 *   owning element, the seat, and the DOM surface.
 * @throws If the board announces a marker to the seat's live regions (#1470):
 *   as a whole word in any case or as its s/es plural (#1471), three or more
 *   characters long, that the seat is not shown on any element it can see,
 *   naming the `allow` entry that accepts that one announcement (#1472).
 * @throws If called outside a jsdom test environment (WR-03) — add
 *   `// @vitest-environment jsdom` as the first line of your test file.
 */
export async function assertNoHiddenInfoLeak(
  subject: HiddenInfoSubject,
  seat: number,
  options: AssertNoHiddenInfoLeakOptions = {},
): Promise<void> {
  // Both halves of the diff come from the subject, never a hand-written field list or a second projection (#262).
  const unredacted = await subject.unredactedElements();
  // With no elements every marker set is empty, so the gate could never fail (#267).
  if (unredacted.length === 0) {
    throw new Error(
      'assertNoHiddenInfoLeak: the subject holds no elements at all, so there is nothing for ' +
        `seat ${seat}'s frame to be diffed against and this assertion cannot fail. Build the ` +
        'subject with createTestGame (a table) or createTestWorld (a world, whose genesis must ' +
        'have run), and check that the one handed here is the one the test drove.',
    );
  }
  const { markers, ownValuesById } = deriveLeakDetectionData(
    unredacted,
    (await subject.getPlayerView(seat)).state,
  );
  const { allow } = options;
  const activeMarkers = allow
    ? markers.filter(
        (m) =>
          !allow(m.value, {
            attribute: m.attribute,
            elementId: m.elementId,
            elementLabel: m.elementLabel,
          }),
      )
    : markers;

  // An allow predicate that filters every marker leaves a check that cannot fail, so it is refused.
  if (markers.length > 0 && activeMarkers.length === 0) {
    throw new Error(
      `assertNoHiddenInfoLeak: the \`allow\` predicate filtered out all ${markers.length} ` +
        `forbidden marker(s) for seat ${seat} -- the allowlist masked every marker, making ` +
        'this assertion a no-op. Scope the predicate to the exact elementId/attribute pair ' +
        'you intend to allowlist, not a condition broad enough to match every marker.',
    );
  }

  if (activeMarkers.length === 0) return;

  // Every render option is passed through; picking them one by one silently dropped provide (#405).
  const { wrapper, raised, boardPrompt, spoken, modalHost } = await mountForSeat(subject, seat, options);
  try {
    // Teleported modal content has none of the board's element ids as ancestors (#1717).
    const surfaces = [
      ...collectScopedSurfaceStrings(wrapper.element),
      ...collectScopedSurfaceStrings(modalHost).map((surface) =>
        surface.ownerId === undefined ? { ...surface, source: MODAL_WITHOUT_OWNER } : surface,
      ),
    ];
    // The action bar shows the board's prompt, so it is checked against every marker (#564).
    const prompt = boardPrompt();
    if (prompt !== null) surfaces.push({ value: prompt, source: 'the board prompt (setBoardPrompt)' });

    for (const marker of activeMarkers) {
      for (const surface of surfaces) {
        // A different owner's own values explain a collision, but an ancestor folding in a hidden child's name does not (#1720).
        const explained =
          surface.ownerId === undefined || surface.ownerId === marker.elementId
            ? undefined
            : ownValuesById.get(surface.ownerId);
        if (withoutOwnValues(surface.value, explained, marker.value).includes(marker.value)) {
          throw new Error(
            `Hidden-info leak: "${marker.value}"` +
              `${marker.attribute ? ` (attribute "${marker.attribute}")` : ''} ` +
              `from ${marker.elementLabel} is visible in the DOM rendered for seat ${seat}. ` +
              `Leaked via ${surface.source ?? 'surface'}: ${surface.value.slice(0, 200)}`,
          );
        }
      }
    }
    refuseSpokenLeak(spoken, activeMarkers, ownValuesById, seat, allow);
  } finally {
    wrapper.unmount();
  }
  // Checked after the scan, not in its finally, so a real leak is still the error reported.
  await raiseWhatTheBoardDeferred(raised, seat);
}
