// @vitest-environment jsdom

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ref, nextTick, defineComponent, h } from 'vue';
import { mount } from '@vue/test-utils';
import { Game, Card, Deck, Hand, Space, Player, type GameOptions } from '../../engine/index.js';

vi.stubGlobal(
  'matchMedia',
  vi.fn(() => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })),
);

vi.stubGlobal(
  'ResizeObserver',
  vi.fn(() => ({
    observe: vi.fn(),
    unobserve: vi.fn(),
    disconnect: vi.fn(),
  })),
);

// vi.hoisted, so the state is reachable inside the vi.mock factory, which vitest hoists above the imports.
const devModeState = vi.hoisted(() => ({ override: null as boolean | null }));

vi.mock('../../utils/dev.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../utils/dev.js')>();
  return {
    ...actual,
    isDevMode: () => (devModeState.override !== null ? devModeState.override : actual.isDevMode()),
    isDevThrowEnabled: () => (devModeState.override !== null ? devModeState.override : actual.isDevThrowEnabled()),
  };
});

// Dynamic import: reducedMotion.js reads matchMedia at load, and a static import would hoist above the stubs.
const { useFlyingElements } = await import('./useFlyingElements.js');
const { enableAnimationTestMode, disableAnimationTestMode, getAnimationTrace, clearAnimationTrace } =
  await import('./useAnimationTestMode.js');
const { prefersReducedMotion } = await import('./reducedMotion.js');
const { provideBoardZoom } = await import('./boardRegionPin.js');
type AutoWatchGameElement = import('./useFlyingElements.js').AutoWatchGameElement;
type FlyConfig = import('./useFlyingElements.js').FlyConfig;

function makeContainer(): HTMLElement {
  const container = document.createElement('div');
  document.body.appendChild(container);
  return container;
}

// The autoWatch chain resolves across several microtask hops; a single nextTick() is not reliably enough.
async function waitFor(predicate: () => boolean, timeout = 500): Promise<void> {
  const start = Date.now();
  while (!predicate() && Date.now() - start < timeout) {
    await nextTick();
    await new Promise((r) => setTimeout(r, 5));
  }
}

function makeRect(overrides: Partial<DOMRect> = {}): DOMRect {
  const { left = 0, top = 0, width = 0, height = 0 } = overrides;
  // A real DOMRect: getRect() branches on `instanceof DOMRect`, and a cast plain object falls through.
  return new DOMRect(left, top, width, height);
}

describe('useFlyingElements', () => {
  beforeEach(() => {
    disableAnimationTestMode();
    clearAnimationTrace();
    devModeState.override = null;
  });

  afterEach(() => {
    disableAnimationTestMode();
    clearAnimationTrace();
    devModeState.override = null;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    );
    vi.stubGlobal(
      'ResizeObserver',
      vi.fn(() => ({
        observe: vi.fn(),
        unobserve: vi.fn(),
        disconnect: vi.fn(),
      })),
    );
    document.body.innerHTML = '';
  });

  describe('test mode - autoWatch (flagship assertion)', () => {
    it('records {kind:"fly", from:"opponentHand", to:"myHand"} when an element moves containers', async () => {
      const opponentHandEl = makeContainer();
      const myHandEl = makeContainer();
      vi.spyOn(opponentHandEl, 'getBoundingClientRect').mockReturnValue(
        makeRect({ left: 0, top: 0, width: 60, height: 84 })
      );
      vi.spyOn(myHandEl, 'getBoundingClientRect').mockReturnValue(
        makeRect({ left: 300, top: 0, width: 60, height: 84 })
      );

      const opponentHandRef = ref<HTMLElement | null>(opponentHandEl);
      const myHandRef = ref<HTMLElement | null>(myHandEl);

      const card: AutoWatchGameElement = { id: 42, name: 'card' };
      const opponentHandGameEl: AutoWatchGameElement = { id: 1, children: [card] };
      const myHandGameEl: AutoWatchGameElement = { id: 2, children: [] };

      // The watcher fires only on a change of gameView, not at setup, so start with no view.
      const gameViewRef = ref<AutoWatchGameElement | null>(null);

      useFlyingElements({
        autoWatch: {
          gameView: () => gameViewRef.value,
          containers: [
            { ref: opponentHandRef, name: 'opponentHand', element: () => opponentHandGameEl },
            { ref: myHandRef, name: 'myHand', element: () => myHandGameEl },
          ],
          getElementData: () => ({}),
        },
      });

      gameViewRef.value = {
        id: 0,
        children: [opponentHandGameEl, myHandGameEl],
      };
      await nextTick();
      expect(getAnimationTrace()).toHaveLength(0);

      opponentHandGameEl.children = [];
      myHandGameEl.children = [card];
      gameViewRef.value = {
        id: 0,
        children: [{ ...opponentHandGameEl }, { ...myHandGameEl }],
      };

      enableAnimationTestMode();
      await nextTick();
      await waitFor(() => getAnimationTrace().length > 0);

      expect(getAnimationTrace()).toContainEqual(
        expect.objectContaining({ kind: 'fly', element: '42', from: 'opponentHand', to: 'myHand' })
      );
    });

    it('does not fly from a stale container after the element passed through an untracked one (#867)', async () => {
      const handEl = makeContainer();
      const cribEl = makeContainer();
      vi.spyOn(handEl, 'getBoundingClientRect').mockReturnValue(makeRect({ width: 60, height: 84 }));
      vi.spyOn(cribEl, 'getBoundingClientRect').mockReturnValue(makeRect({ left: 300, width: 60, height: 84 }));
      const card: AutoWatchGameElement = { id: 42, name: 'card' };
      const handGameEl: AutoWatchGameElement = { id: 1, children: [card] };
      const tableGameEl: AutoWatchGameElement = { id: 3, children: [] };
      const cribGameEl: AutoWatchGameElement = { id: 2, children: [] };
      const gameViewRef = ref<AutoWatchGameElement | null>(null);
      const view = () => ({ id: 0, children: [{ ...handGameEl }, { ...tableGameEl }, { ...cribGameEl }] });

      useFlyingElements({
        autoWatch: {
          gameView: () => gameViewRef.value,
          containers: [
            { ref: ref(handEl), name: 'hand', element: () => handGameEl },
            { ref: ref(cribEl), name: 'crib', element: () => cribGameEl },
          ],
          getElementData: () => ({}),
        },
      });
      enableAnimationTestMode();

      gameViewRef.value = view();
      await nextTick();

      handGameEl.children = [];
      tableGameEl.children = [card];
      gameViewRef.value = view();
      await nextTick();

      tableGameEl.children = [];
      cribGameEl.children = [card];
      gameViewRef.value = view();
      await nextTick();

      cribGameEl.children = [];
      handGameEl.children = [card];
      gameViewRef.value = view();
      await nextTick();
      await waitFor(() => getAnimationTrace().length > 0);

      expect(getAnimationTrace()).toEqual([
        expect.objectContaining({ kind: 'fly', element: '42', from: 'crib', to: 'hand' }),
      ]);
    });
  });

  describe('autoWatch count-based routes (#1027)', () => {
    type Route = { from: string; to: string };
    const hidden = (id: number): AutoWatchGameElement => ({ id, attributes: { __hidden: true } });
    const card = (id: number): AutoWatchGameElement => ({ id, name: 'card' });
    const sizedContainer = () => {
      const el = makeContainer();
      vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(makeRect({ width: 60, height: 84 }));
      return el;
    };

    async function flightsAfter(
      piles: Record<string, AutoWatchGameElement>,
      routes: Route[],
      change: () => void,
    ): Promise<{ element: string | null; from?: string; to?: string }[]> {
      const probe = card(999);
      const all: Record<string, AutoWatchGameElement> = {
        ...piles,
        probeA: { id: 900, children: [probe] },
        probeB: { id: 901, children: [] },
      };
      const gameViewRef = ref<AutoWatchGameElement | null>(null);
      const view = () => ({ id: 0, children: Object.values(all).map((pile) => ({ ...pile })) });
      useFlyingElements({
        autoWatch: {
          gameView: () => gameViewRef.value,
          containers: Object.entries(all).map(([name, pile]) => ({ ref: ref(sizedContainer()), name, element: () => pile })),
          getElementData: () => ({}),
          countBasedRoutes: routes,
        },
      });
      enableAnimationTestMode();
      gameViewRef.value = view();
      await nextTick();

      change();
      all.probeA.children = [];
      all.probeB.children = [probe];
      gameViewRef.value = view();
      await nextTick();
      await waitFor(() => getAnimationTrace().some((t) => t.element === '999'));
      expect(getAnimationTrace()).toContainEqual(expect.objectContaining({ element: '999' }));
      return getAnimationTrace()
        .filter((t) => t.element !== '999')
        .map(({ element, from, to }) => ({ element, from, to }));
    }

    it('flies a card that appears in the hand from a pile that only reports its count', async () => {
      const pond: AutoWatchGameElement = { id: 1, childCount: 3 };
      const hand: AutoWatchGameElement = { id: 2, children: [] };
      const flights = await flightsAfter({ pond, hand }, [{ from: 'pond', to: 'hand' }], () => {
        pond.childCount = 2;
        hand.children = [card(7)];
      });

      expect(flights).toEqual([{ element: '7', from: 'pond', to: 'hand' }]);
    });

    it('flies a drawn card once when the pile shows hidden placeholders', async () => {
      const pond: AutoWatchGameElement = { id: 1, children: [hidden(-1), hidden(-2)] };
      const hand: AutoWatchGameElement = { id: 2, children: [] };
      const flights = await flightsAfter({ pond, hand }, [{ from: 'pond', to: 'hand' }], () => {
        pond.children = [hidden(-1)];
        hand.children = [card(7)];
      });

      expect(flights).toEqual([{ element: '7', from: 'pond', to: 'hand' }]);
    });

    it('does not fly a card that appears when no source lost one', async () => {
      const pond: AutoWatchGameElement = { id: 1, childCount: 3 };
      const hand: AutoWatchGameElement = { id: 2, children: [] };
      const flights = await flightsAfter({ pond, hand }, [{ from: 'pond', to: 'hand' }], () => {
        hand.children = [card(7)];
      });

      expect(flights).toEqual([]);
    });

    it('flies one card to each destination when one source loses two', async () => {
      const pond: AutoWatchGameElement = { id: 1, childCount: 3 };
      const hand: AutoWatchGameElement = { id: 2, children: [] };
      const table: AutoWatchGameElement = { id: 3, children: [] };
      const routes = [{ from: 'pond', to: 'hand' }, { from: 'pond', to: 'table' }];
      const flights = await flightsAfter({ pond, hand, table }, routes, () => {
        pond.childCount = 1;
        hand.children = [card(7)];
        table.children = [card(8)];
      });

      expect(flights).toEqual([
        { element: '7', from: 'pond', to: 'hand' },
        { element: '8', from: 'pond', to: 'table' },
      ]);
    });

    it('flies one card when a source loses one and cards appear in two containers', async () => {
      const pond: AutoWatchGameElement = { id: 1, childCount: 3 };
      const hand: AutoWatchGameElement = { id: 2, children: [] };
      const table: AutoWatchGameElement = { id: 3, children: [] };
      const routes = [{ from: 'pond', to: 'hand' }, { from: 'pond', to: 'table' }];
      const flights = await flightsAfter({ pond, hand, table }, routes, () => {
        pond.childCount = 2;
        hand.children = [card(7)];
        table.children = [card(8)];
      });

      expect(flights).toEqual([{ element: '7', from: 'pond', to: 'hand' }]);
    });

    it('does not fly again into a hand whose gain another flight already covers', async () => {
      const opponent: AutoWatchGameElement = { id: 1, children: [hidden(-1), hidden(-2)] };
      const pond: AutoWatchGameElement = { id: 2, childCount: 3 };
      const hand: AutoWatchGameElement = { id: 3, children: [] };
      const routes = [{ from: 'opponent', to: 'hand' }, { from: 'pond', to: 'hand' }];
      const flights = await flightsAfter({ opponent, pond, hand }, routes, () => {
        opponent.children = [hidden(-1)];
        pond.childCount = 2;
        hand.children = [card(7)];
      });

      expect(flights).toEqual([{ element: '7', from: 'opponent', to: 'hand' }]);
    });
  });

  describe('autoWatch between face-down piles, from real seat views (#1097)', () => {
    class TwoHandsGame extends Game<TwoHandsGame, Player> {
      constructor(options: GameOptions) {
        super(options);
        for (const seat of [1, 2, 3]) {
          const hand = this.create(Hand, `hand-${seat}`);
          hand.player = this.getPlayer(seat)!;
          hand.contentsVisibleToOwner();
          for (let i = 0; i < 3; i++) hand.create(Card, `card-${seat}-${i}`);
        }
        this.create(Space, 'books');
        const bag = this.create(Deck, 'bag');
        bag.contentsHidden();
        for (let i = 0; i < 3; i++) bag.create(Card, `bag-${i}`);
        this.create(Space, 'probe-a').create(Card, 'probe');
        this.create(Space, 'probe-b');
      }
    }

    async function flightsWhenGiven(from: string, to: string, routes: { from: string; to: string }[]) {
      const game = new TwoHandsGame({ playerCount: 3, seed: 'bs1097' });
      const gameViewRef = ref<AutoWatchGameElement | null>(null);
      const inView = (name: string) => () => gameViewRef.value?.children?.find((c) => c.name === name);
      const sized = () => {
        const el = makeContainer();
        vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(makeRect({ width: 60, height: 84 }));
        return ref(el);
      };
      useFlyingElements({
        autoWatch: {
          gameView: () => gameViewRef.value,
          containers: ['hand-1', 'hand-2', 'hand-3', 'bag', 'probe-a', 'probe-b'].map((name) => ({ ref: sized(), name, element: inView(name) })),
          getElementData: () => ({}),
          countBasedRoutes: routes,
        },
      });
      enableAnimationTestMode();
      gameViewRef.value = game.toJSONForPlayer(1);
      await nextTick();

      game.first(from)!.first(Card)!.putInto(game.first(to)!);
      game.first(Card, 'probe')!.putInto(game.first(Space, 'probe-b')!);
      gameViewRef.value = game.toJSONForPlayer(1);
      await nextTick();
      await waitFor(() => getAnimationTrace().some((t) => t.to === 'probe-b'));
      return getAnimationTrace().filter((t) => t.to !== 'probe-b').map(({ from, to }) => ({ from, to }));
    }

    it('flies nothing between two face-down hands when the first loses a card elsewhere', async () => {
      expect(await flightsWhenGiven('hand-2', 'books', [])).toEqual([]);
    });

    it('flies a card the seat receives from the face-down hand that gave it, not a later one', async () => {
      const routes = [{ from: 'hand-2', to: 'hand-1' }, { from: 'hand-3', to: 'hand-1' }];
      expect(await flightsWhenGiven('hand-2', 'hand-1', routes)).toEqual([{ from: 'hand-2', to: 'hand-1' }]);
    });

    it('flies one card between two face-down hands along a count-based route', async () => {
      const routes = [{ from: 'hand-2', to: 'hand-3' }];
      expect(await flightsWhenGiven('hand-2', 'hand-3', routes)).toEqual([{ from: 'hand-2', to: 'hand-3' }]);
    });

    it('flies nothing along a route out of a pile whose size the seat cannot see', async () => {
      expect(await flightsWhenGiven('bag', 'hand-1', [{ from: 'bag', to: 'hand-1' }])).toEqual([]);
    });
  });

  describe('autoWatch work per update (#868)', () => {
    async function handChildReadsPerUpdate(cardCount: number): Promise<number> {
      const cards: AutoWatchGameElement[] = Array.from({ length: cardCount }, (_, i) => ({ id: 100 + i }));
      let reads = 0;
      const handGameEl = { id: 1 } as AutoWatchGameElement;
      Object.defineProperty(handGameEl, 'children', { get: () => { reads++; return cards; } });
      const gameViewRef = ref<AutoWatchGameElement | null>(null);
      useFlyingElements({
        autoWatch: {
          gameView: () => gameViewRef.value,
          containers: [{ ref: ref(makeContainer()), name: 'hand', element: () => handGameEl }],
          getElementData: () => ({}),
        },
      });
      gameViewRef.value = { id: 0, children: [handGameEl] };
      await nextTick();
      reads = 0;
      gameViewRef.value = { id: 0, children: [handGameEl] };
      await nextTick();
      return reads;
    }

    it('reads a container a fixed number of times per update, however many elements it holds', async () => {
      const small = await handChildReadsPerUpdate(1);
      expect(small).toBeGreaterThan(0);
      expect(await handChildReadsPerUpdate(50)).toBe(small);
    });
  });

  describe('test mode - manual fly()', () => {
    it('records a {kind:"fly", element:id} trace and resolves immediately', async () => {
      const startEl = makeContainer();
      const endEl = makeContainer();

      const { fly } = useFlyingElements();

      enableAnimationTestMode();
      await fly({
        id: 'manual-fly-1',
        startRect: startEl,
        endRect: endEl,
        elementData: { faceUp: true },
      });

      const trace = getAnimationTrace();
      expect(trace).toHaveLength(1);
      expect(trace[0]).toMatchObject({ kind: 'fly', element: 'manual-fly-1' });
    });

    it('derives from/to from HTMLElement anchor attributes when no override is given', async () => {
      const startEl = makeContainer();
      startEl.setAttribute('data-element-id', 'deck');
      const endEl = makeContainer();
      endEl.setAttribute('data-element-id', 'hand');

      const { fly } = useFlyingElements();

      enableAnimationTestMode();
      await fly({
        id: 'manual-fly-2',
        startRect: startEl,
        endRect: endEl,
        elementData: { faceUp: true },
      });

      expect(getAnimationTrace()).toContainEqual(
        expect.objectContaining({ kind: 'fly', from: 'deck', to: 'hand' })
      );
    });

    it('leaves from/to undefined for a raw DOMRect target (no container/element identity)', async () => {
      const { fly } = useFlyingElements();

      enableAnimationTestMode();
      await fly({
        id: 'manual-fly-3',
        startRect: makeRect({ left: 0, top: 0, width: 10, height: 10 }),
        endRect: makeRect({ left: 50, top: 50, width: 10, height: 10 }),
        elementData: { faceUp: true },
      });

      expect(getAnimationTrace()).toContainEqual(
        expect.objectContaining({ kind: 'fly', from: undefined, to: undefined })
      );
    });

    it('skips the real stagger delay between elements in test mode (WR-02)', async () => {
      const { flyMultiple } = useFlyingElements();

      enableAnimationTestMode();
      // The stagger is a timer, so the proof is that none was scheduled, not how long the call took (#360).
      const timers = vi.spyOn(globalThis, 'setTimeout');
      await flyMultiple(
        [
          { id: 'stagger-1', startRect: makeRect(), endRect: makeRect(), elementData: {} },
          { id: 'stagger-2', startRect: makeRect(), endRect: makeRect(), elementData: {} },
          { id: 'stagger-3', startRect: makeRect(), endRect: makeRect(), elementData: {} },
        ],
        1234,
      );

      expect(timers.mock.calls.filter(([, delay]) => delay === 1234)).toEqual([]);
      expect(getAnimationTrace()).toHaveLength(3);
    });
  });

  describe('flyOnAppear', () => {
    function sourceAndTarget() {
      const sourceEl = makeContainer();
      const targetEl = makeContainer();
      vi.spyOn(sourceEl, 'getBoundingClientRect').mockReturnValue(
        makeRect({ left: 0, top: 0, width: 60, height: 84 })
      );
      vi.spyOn(targetEl, 'getBoundingClientRect').mockReturnValue(
        makeRect({ left: 200, top: 0, width: 60, height: 84 })
      );
      return { sourceEl, targetEl };
    }

    it('records a {kind:"fly"} trace in test mode even when reduced motion is preferred (CR-01)', async () => {
      const { sourceEl, targetEl } = sourceAndTarget();

      prefersReducedMotion.value = true;

      const { flyOnAppear } = useFlyingElements();
      const elementRef = ref<{ rank: string } | null>(null);

      flyOnAppear({
        element: elementRef,
        sourceRef: ref(sourceEl),
        targetRef: ref(targetEl),
        getElementData: (el) => ({ rank: el.rank }),
      });

      enableAnimationTestMode();
      elementRef.value = { rank: 'A' };
      await waitFor(() => getAnimationTrace().length > 0);

      expect(getAnimationTrace()).toContainEqual(
        expect.objectContaining({ kind: 'fly' })
      );

      prefersReducedMotion.value = false;
    });

    it('skips the real animation (does not throw, resolves) when reduced motion is preferred and test mode is off', async () => {
      const { sourceEl, targetEl } = sourceAndTarget();

      prefersReducedMotion.value = true;

      const { flyOnAppear, isAnimating } = useFlyingElements();
      const elementRef = ref<{ rank: string } | null>(null);

      flyOnAppear({
        element: elementRef,
        sourceRef: ref(sourceEl),
        targetRef: ref(targetEl),
        getElementData: (el) => ({ rank: el.rank }),
      });

      elementRef.value = { rank: 'A' };
      await nextTick();
      await new Promise((r) => setTimeout(r, 10));

      expect(isAnimating.value).toBe(false);
      expect(getAnimationTrace()).toHaveLength(0);

      prefersReducedMotion.value = false;
    });
  });

  describe('flyOnAppear ids (#868)', () => {
    it('two flights started in the same millisecond keep separate ghosts', async () => {
      const rafQueue: FrameRequestCallback[] = [];
      vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => rafQueue.push(cb));
      vi.stubGlobal('cancelAnimationFrame', vi.fn());
      vi.spyOn(Date, 'now').mockReturnValue(1_000);
      const sourceEl = makeContainer();
      const targetEl = makeContainer();
      vi.spyOn(sourceEl, 'getBoundingClientRect').mockReturnValue(makeRect({ width: 60, height: 84 }));
      vi.spyOn(targetEl, 'getBoundingClientRect').mockReturnValue(makeRect({ left: 200, width: 60, height: 84 }));

      const { flyOnAppear, flyingElements } = useFlyingElements({ duration: 50, holdDuration: 0 });
      const first = ref<{ rank: string } | null>(null);
      const second = ref<{ rank: string } | null>(null);
      for (const element of [first, second]) {
        flyOnAppear({ element, sourceRef: ref(sourceEl), targetRef: ref(targetEl), getElementData: (el) => ({ rank: el.rank }) });
      }
      first.value = { rank: 'A' };
      second.value = { rank: 'K' };
      await nextTick();
      expect(flyingElements.value).toHaveLength(2);

      rafQueue.shift()!(0);
      // The first flight's next frame, queued behind the second flight's first.
      rafQueue.pop()!(10_000);
      expect(flyingElements.value).toHaveLength(1);
    });
  });

  describe('real path (mocked RAF)', () => {
    it('drives the RAF chain to completion and resolves the fly promise', async () => {
      const rafQueue: FrameRequestCallback[] = [];
      vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
        rafQueue.push(cb);
        return rafQueue.length;
      });
      vi.stubGlobal('cancelAnimationFrame', vi.fn());

      const startEl = makeContainer();
      const endEl = makeContainer();
      vi.spyOn(startEl, 'getBoundingClientRect').mockReturnValue(
        makeRect({ left: 0, top: 0, width: 60, height: 84 })
      );
      vi.spyOn(endEl, 'getBoundingClientRect').mockReturnValue(
        makeRect({ left: 200, top: 200, width: 60, height: 84 })
      );

      const { fly, flyingElements } = useFlyingElements({ duration: 50, holdDuration: 0 });

      const flyPromise = fly({
        id: 'real-fly-1',
        startRect: startEl,
        endRect: endEl,
        elementData: { faceUp: true },
      });

      expect(flyingElements.value).toHaveLength(1);
      expect(rafQueue.length).toBeGreaterThan(0);

      rafQueue.shift()!(0);
      rafQueue.shift()!(10_000);

      await flyPromise;
      expect(flyingElements.value).toHaveLength(0);
      expect(getAnimationTrace()).toHaveLength(0);
    });

    // Frames stamped 5 s behind performance.now(), as jsdom's are under Vitest (#1968).
    function frameDrivenFlight(config: Pick<FlyConfig, 'duration' | 'holdDuration'>) {
      const rafQueue: FrameRequestCallback[] = [];
      vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => rafQueue.push(cb));
      vi.stubGlobal('cancelAnimationFrame', vi.fn());
      const now = vi.spyOn(performance, 'now').mockReturnValue(7_000);
      const { fly, flyingElements } = useFlyingElements();
      const flight = fly({
        id: 'frame-driven',
        startRect: makeRect({ width: 60, height: 84 }),
        endRect: makeRect({ left: 200, width: 60, height: 84 }),
        elementData: {},
        ...config,
      });
      const frame = (at: number) => {
        rafQueue.shift()!(2_000 + at);
        const ghost = flyingElements.value[0];
        return ghost && { progress: ghost.progress, opacity: ghost.style.opacity };
      };
      return { flight, frame, now };
    }

    it('times each phase by its frames, whatever the frame clock\'s origin (#1968)', async () => {
      const { flight, frame } = frameDrivenFlight({ duration: 200, holdDuration: 100 });

      expect([0, 100, 200, 250, 300].map(frame)).toEqual([
        { progress: 0, opacity: undefined },
        { progress: 0.875, opacity: undefined },
        { progress: 1, opacity: undefined },
        { progress: 1, opacity: 0.5 },
        undefined,
      ]);
      await flight;
    });

    it('lands a flight on its first frame when that frame comes after the flight\'s duration, as in a hidden tab', async () => {
      const { flight, frame, now } = frameDrivenFlight({ duration: 200, holdDuration: 0 });
      now.mockReturnValue(7_500);

      expect(frame(0)).toBeUndefined();
      await flight;
    });

    it('lands a zero-duration flight on its first frame and then holds it', async () => {
      const { flight, frame } = frameDrivenFlight({ duration: 0, holdDuration: 100 });

      expect([0, 50, 100].map(frame)).toEqual([
        { progress: 1, opacity: undefined },
        { progress: 1, opacity: 0.5 },
        undefined,
      ]);
      await flight;
    });
  });

  describe('board magnifier (#1664)', () => {
    function zoomedFlight(startRect: FlyConfig['startRect'], endRect: FlyConfig['endRect']): string[] {
      const rafQueue: FrameRequestCallback[] = [];
      vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => rafQueue.push(cb));
      vi.stubGlobal('cancelAnimationFrame', vi.fn());
      let flying!: ReturnType<typeof useFlyingElements>;
      const Board = defineComponent({
        setup() {
          flying = useFlyingElements({ duration: 50, holdDuration: 100 });
          return () => h('div');
        },
      });
      mount(defineComponent({
        setup() {
          provideBoardZoom(ref(2));
          return () => h(Board);
        },
      }));
      void flying.fly({ id: 'zoomed-fly', startRect, endRect, elementData: { faceUp: true } });
      const transform = () => flying.flyingElements.value[0]!.style.transform;
      const first = transform();
      rafQueue.shift()!(0);
      rafQueue.shift()!(25);
      const halfway = transform();
      rafQueue.shift()!(10_000);
      return [first, halfway, transform()];
    }

    it('scales a ghost flying across the board by the board zoom, from its first frame to its landing', () => {
      const frames = zoomedFlight(makeRect({ width: 120, height: 168 }), makeRect({ left: 400, top: 400, width: 120, height: 168 }));
      expect(frames.map((t) => t.match(/scale\((.*)\)/)![1])).toEqual(['2', '2', '2']);
    });

    it('shrinks a ghost flying off the board to an unzoomed panel, reading each element\'s own zoom', () => {
      const zoomContainer = document.createElement('div');
      zoomContainer.className = 'game-shell__zoom-container';
      zoomContainer.style.setProperty('--zoom-level', '2');
      const card = makeContainer();
      zoomContainer.appendChild(card);
      document.body.appendChild(zoomContainer);
      const panel = makeContainer();
      vi.spyOn(panel, 'getBoundingClientRect').mockReturnValue(makeRect({ left: 400, width: 60, height: 84 }));

      const [first, halfway, landed] = zoomedFlight(card, panel).map((t) => Number(t.match(/scale\((.*)\)/)![1]));
      expect(first).toBe(2);
      expect(halfway).toBeGreaterThan(1);
      expect(halfway).toBeLessThan(2);
      expect(landed).toBe(1);
    });
  });

  describe('unmount (#749)', () => {
    it('cancels running animation frames on unmount without autoWatch', async () => {
      const cancelFrame = vi.fn();
      vi.stubGlobal('requestAnimationFrame', () => 42);
      vi.stubGlobal('cancelAnimationFrame', cancelFrame);

      let flying!: ReturnType<typeof useFlyingElements>;
      const wrapper = mount(defineComponent({
        setup() {
          flying = useFlyingElements({ duration: 50, holdDuration: 0 });
          return () => h('div');
        },
      }));
      const flight = flying.fly({
        id: 'unmount-fly',
        startRect: makeRect({ width: 60, height: 84 }),
        endRect: makeRect({ left: 200, top: 200, width: 60, height: 84 }),
        elementData: { faceUp: true },
      });

      wrapper.unmount();

      expect(cancelFrame).toHaveBeenCalledWith(42);
      expect(flying.flyingElements.value).toHaveLength(0);
      await flight;
    });
  });

  describe('fail-loud missing start/end target', () => {
    it('throws in dev mode when the start target resolves to null', async () => {
      devModeState.override = true;

      const { fly } = useFlyingElements();
      const endEl = makeContainer();

      await expect(
        fly({
          id: 'throw-fly-1',
          startRect: () => null,
          endRect: endEl,
          elementData: { faceUp: true },
        })
      ).rejects.toThrow(/start/i);
    });

    it('throws in dev mode when the end target resolves to null', async () => {
      devModeState.override = true;

      const startEl = makeContainer();
      const { fly } = useFlyingElements();

      await expect(
        fly({
          id: 'throw-fly-2',
          startRect: startEl,
          endRect: () => null,
          elementData: { faceUp: true },
        })
      ).rejects.toThrow(/end/i);
    });

    it('console.errors and skips (does not throw) in prod mode', async () => {
      devModeState.override = false;
      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      const { fly, flyingElements } = useFlyingElements();
      const endEl = makeContainer();

      await expect(
        fly({
          id: 'throw-fly-3',
          startRect: () => null,
          endRect: endEl,
          elementData: { faceUp: true },
        })
      ).resolves.toBeUndefined();

      expect(consoleErrorSpy).toHaveBeenCalledTimes(1);
      expect(String(consoleErrorSpy.mock.calls[0]?.[0])).toMatch(/start/i);
      expect(flyingElements.value).toHaveLength(0);
    });
  });
});
