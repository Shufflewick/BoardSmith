// Playwright runs these in the page, so each is self-contained, and each is one look so a vanishing element cannot hang it (#464).

export interface PageControl {
  readonly index: number;
  readonly label: string;
  readonly key: string;
  readonly enabled: boolean;
  readonly keyboardOnly: boolean;
  readonly candidate: boolean;
  readonly onBoard: boolean;
  readonly answers?: { readonly pick: string; readonly kind: 'text' | 'number' | 'choice' };
  readonly marked: boolean;
}

export const PRESS_MARK = 'data-bs-smoke-press';

// A game-over card's Close would hide the end (#462), and nothing inside an inert subtree is reachable (#461).
export function pageControls(elements: Element[], mark?: { key: string; index: number; mark: string }): PageControl[] {
  const found: Array<Omit<PageControl, 'marked'>> = [];
  const answersOf = (html: HTMLElement): Pick<PageControl, 'answers'> => {
    const pick = html.getAttribute('data-bs-answers');
    const type = html.getAttribute('data-bs-answers-type');
    const kind: 'text' | 'number' | 'choice' = type === 'text' || type === 'number' ? type : 'choice';
    return pick === null ? {} : { answers: { pick, kind } };
  };
  elements.forEach((element, index) => {
    if (element.closest('.game-over-card, [inert]') !== null) return;
    const html = element as HTMLElement;
    const label = (html.getAttribute('aria-label') ?? html.getAttribute('title') ?? html.innerText).replace(/\s+/g, ' ').trim();
    const id = html.getAttribute('data-bs-el-id');
    const candidate = html.getAttribute('data-bs-candidate');
    const key = id !== null ? `element:${id}` : candidate !== null ? `candidate:${candidate}` : `label:${label}`;
    const enabled = html.getAttribute('aria-disabled') !== 'true' && !(html as HTMLButtonElement).disabled;
    const keyboardOnly =
      getComputedStyle(html).pointerEvents === 'none' && !html.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    const onBoard = html.closest('[data-testid="bs-board"]') !== null;
    found.push({ index, label, key, enabled, keyboardOnly, candidate: candidate !== null, onBoard, ...answersOf(html) });
  });
  const pick = mark && (found.find((c) => c.key === mark.key && c.index === mark.index) ?? found.find((c) => c.key === mark.key));
  if (mark && pick) elements[pick.index].setAttribute('data-bs-smoke-press', mark.mark);
  return found.map((c) => ({ ...c, marked: c === pick }));
}

interface PageDialog {
  readonly index: number;
  readonly name: string;
}

export const MODAL_DIALOGS = '[aria-modal="true"], dialog:modal';

export function pageDialogs(elements: Element[]): PageDialog[] {
  const found: PageDialog[] = [];
  elements.forEach((element, index) => {
    if (element.closest('.game-over-card') !== null) return;
    const labelledBy = element.ownerDocument.getElementById(element.getAttribute('aria-labelledby') ?? '');
    const heading = element.querySelector('h1, h2, h3, h4, h5, h6');
    const name = element.getAttribute('aria-label') ?? (labelledBy ?? heading)?.textContent ?? '';
    found.push({ index, name: name.replace(/\s+/g, ' ').trim() });
  });
  return found;
}

export type Reached = 'it' | 'toast' | 'other' | 'nothing';

interface ClickGuard {
  hit: boolean;
  clicked: boolean;
  missed: Exclude<Reached, 'it' | 'nothing'> | undefined;
  remove: () => void;
}

type GuardedWindow = Window & { __boardsmithSmokeGuard?: ClickGuard };

// Stops every event bound elsewhere, as Playwright's click does, so a click on something moved under the pointer does nothing (#468).
export function guardClicks(element: Element | null): void {
  const view = (element?.ownerDocument.defaultView ?? window) as GuardedWindow;
  const types = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'];
  const guard: ClickGuard = { hit: false, clicked: false, missed: undefined, remove: () => types.forEach((type) => view.removeEventListener(type, stop, true)) };
  function stop(event: Event): void {
    const target = event.target as Element | null;
    if (element !== null && target !== null && (target === element || element.contains(target))) {
      guard.hit = true;
      if (event.type === 'click') guard.clicked = true;
      return;
    }
    if (guard.missed !== 'toast') guard.missed = target?.closest?.('.toast') ? 'toast' : 'other';
    event.stopImmediatePropagation();
    event.preventDefault();
  }
  types.forEach((type) => view.addEventListener(type, stop, true));
  view.__boardsmithSmokeGuard = guard;
}

export function clickArrived(): boolean {
  return (window as GuardedWindow).__boardsmithSmokeGuard?.clicked === true;
}

export function clickReached(): Reached {
  const view = window as GuardedWindow;
  const guard = view.__boardsmithSmokeGuard;
  if (guard === undefined) throw new Error("the game's page was replaced before the walk could read what the click reached");
  guard.remove();
  delete view.__boardsmithSmokeGuard;
  return guard.missed ?? (guard.hit ? 'it' : 'nothing');
}

interface PointerTrace {
  pointing: () => boolean;
  starts: () => () => void;
}

type TracedWindow = Window & { __boardsmithSmokePointerTrace?: PointerTrace };

// Installed before the page's scripts, so a hover handler's deferred update is still tied to the pointer (#1484).
export function tracePointerWork(): void {
  const view = window as TracedWindow;
  const trace: PointerTrace = { pointing: () => false, starts: () => () => {} };
  view.__boardsmithSmokePointerTrace = trace;
  type Mark = PointerTrace['starts'];
  let running: Mark | undefined;
  const marking = () => running ?? (trace.pointing() ? trace.starts : undefined);
  const marked = <A extends unknown[], R>(callback: (...args: A) => R, by: Mark) =>
    function (this: unknown, ...args: A): R {
      if (by !== trace.starts) return callback.apply(this, args);
      const done = by();
      running = by;
      try {
        return callback.apply(this, args);
      } finally {
        queueMicrotask(() => {
          running = undefined;
          done();
        });
      }
    };
  const traced = <A extends unknown[], R>(callback: (...args: A) => R) => {
    const by = marking();
    return by ? marked(callback, by) : callback;
  };
  const timeout = view.setTimeout;
  view.setTimeout = ((handler: TimerHandler, ms?: number, ...args: unknown[]) =>
    timeout(typeof handler === 'function' ? traced(handler as (...a: unknown[]) => unknown) : handler, ms, ...args)) as typeof setTimeout;
  const frame = view.requestAnimationFrame;
  view.requestAnimationFrame = (callback) => frame(traced(callback));
  const ends = new Set(['transitionend', 'animationend']);
  const wrappers = new WeakMap<object, EventListener>();
  const add = EventTarget.prototype.addEventListener;
  const remove = EventTarget.prototype.removeEventListener;
  EventTarget.prototype.addEventListener = function (this: EventTarget, type, listener, options) {
    const by = ends.has(type) && typeof listener === 'function' ? marking() : undefined;
    if (by && typeof listener === 'function') {
      const wrapper = marked(listener, by);
      wrappers.set(listener, wrapper);
      listener = wrapper;
    }
    add.call(this, type, listener, options);
  };
  EventTarget.prototype.removeEventListener = function (this: EventTarget, type, listener, options) {
    remove.call(this, type, listener, options);
    const wrapper = listener && wrappers.get(listener);
    if (wrapper) remove.call(this, type, wrapper, options);
  };
  const posted = new WeakMap<MessagePort, Array<Mark | undefined>>();
  const partners = new WeakMap<MessagePort, MessagePort>();
  const marks = new WeakMap<Event, Mark>();
  const Channel = MessageChannel;
  globalThis.MessageChannel = class extends Channel {
    constructor() {
      super();
      for (const [port, partner] of [[this.port1, this.port2], [this.port2, this.port1]]) {
        posted.set(port, []);
        partners.set(port, partner);
        port.addEventListener('message', (event) => {
          const by = posted.get(port)?.shift();
          if (by) marks.set(event, by);
        });
      }
    }
  };
  const post = MessagePort.prototype.postMessage as (this: MessagePort, ...args: unknown[]) => void;
  MessagePort.prototype.postMessage = function (this: MessagePort, ...args: unknown[]) {
    const to = partners.get(this);
    if (to !== undefined) posted.get(to)?.push(marking());
    post.apply(this, args);
  } as typeof MessagePort.prototype.postMessage;
  const onmessage = Object.getOwnPropertyDescriptor(MessagePort.prototype, 'onmessage')!;
  Object.defineProperty(MessagePort.prototype, 'onmessage', {
    ...onmessage,
    set(this: MessagePort, handler: ((event: MessageEvent) => unknown) | null) {
      onmessage.set!.call(
        this,
        handler &&
          function (this: MessagePort, event: MessageEvent) {
            const by = marks.get(event);
            return (by ? marked(handler, by) : handler).call(this, event);
          },
      );
    },
  });
}

interface PointerWatch {
  element: Element;
  took: boolean;
  remove: () => void;
}

type WatchedWindow = TracedWindow & { __boardsmithSmokePointerWatch?: PointerWatch };

// A control a game's clock removes after the pointer arrived runs in the clock's work and is not counted (#1483).
export function watchThePointer(element: Element): void {
  const view = element.ownerDocument.defaultView as WatchedWindow;
  const trace = view.__boardsmithSmokePointerTrace;
  if (trace === undefined) throw new Error("the walk cannot watch the pointer in this page: its pointer trace was not added before the page's scripts ran");
  const old = view.__boardsmithSmokePointerWatch;
  if (old?.element === element) return;
  old?.remove();
  const types = ['pointerover', 'pointerenter', 'pointermove', 'mouseover', 'mouseenter', 'mousemove'];
  let pointing: Event | undefined;
  let shown = false;
  const pointed = (event: Event) => {
    pointing = event;
    shown = element.checkVisibility();
  };
  const dispatching = () => pointing !== undefined && pointing.eventPhase !== Event.NONE;
  const observer = new MutationObserver(() => {
    if (dispatching() && shown && !element.checkVisibility()) watch.took = true;
  });
  const watch: PointerWatch = {
    element,
    took: old?.took === true,
    remove: () => {
      types.forEach((type) => view.removeEventListener(type, pointed, true));
      observer.disconnect();
      trace.pointing = () => false;
      trace.starts = () => () => {};
    },
  };
  trace.pointing = dispatching;
  trace.starts = () => {
    const before = element.checkVisibility();
    return () => {
      if (before && !element.checkVisibility()) watch.took = true;
    };
  };
  types.forEach((type) => view.addEventListener(type, pointed, true));
  observer.observe(element.ownerDocument, { subtree: true, childList: true, attributes: true });
  view.__boardsmithSmokePointerWatch = watch;
}

export function pointerTookIt(): boolean {
  const view = window as WatchedWindow;
  const watch = view.__boardsmithSmokePointerWatch;
  watch?.remove();
  delete view.__boardsmithSmokePointerWatch;
  return watch?.took === true;
}

export function numberToEnter(input: HTMLInputElement, refused: number): string {
  const least = input.min === '' ? 1 : Number(input.min);
  const most = input.max === '' ? Infinity : Number(input.max);
  return String(Math.min((input.step === '1' ? Math.ceil(least) : least) + refused, most));
}
