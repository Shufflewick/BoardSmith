import { createApp, h, nextTick } from 'vue';
import type { RealtimeClientOptions, RealtimeGame, RealtimeView } from '../../realtime/index.js';
import { outcomeOf } from '../../realtime/game.js';
import type { InputValue } from '../../realtime/protocol.js';
import type { RealtimeUi } from '../define-ui.js';
import RealtimeShell from './RealtimeShell.vue';

/** The moment a test draws: the state, and whatever of the view differs from seat 1 playing at the end of a step. */
export type ShownMoment<State> = Pick<RealtimeView<State>, 'current'> & Partial<Omit<RealtimeView<State>, 'seats'>>;

/** BoardSmith's page around a game's own parts, joined to no match: the test says what it shows. */
export interface RealtimeTestPage<State, Input extends InputValue> {
  /** The whole page. Find the game's parts by their own markup, and BoardSmith's buttons by their names. */
  readonly element: HTMLElement;
  /** Draw this moment, as the page does after a step, and wait for it to be on the page. */
  show(view: ShownMoment<State>): Promise<void>;
  /** What the page would send for the next step, from the controls held now or pressed since the last call. */
  input(): Input | null;
  /** A seat's open card, with its `stats` and `details`. */
  card(seat: number): HTMLElement;
  /** A seat's token in the phone strip, with its compact `stats`. */
  token(seat: number): HTMLElement;
  /** Take the page away. */
  close(): void;
}

// jsdom lays nothing out, so it has no ResizeObserver and no size ever changes.
class StillResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

/** Draw a real-time game's page in a test, from the game and what its `src/ui/index.ts` exports. */
export function realtimePage<State, Input extends InputValue>(
  game: RealtimeGame<State, Input>,
  ui: RealtimeUi<State, Input>,
  { seats }: { readonly seats: number },
): RealtimeTestPage<State, Input> {
  globalThis.ResizeObserver ??= StillResizeObserver;
  const element = document.createElement('div');
  document.body.append(element);
  let joined!: RealtimeClientOptions<State, Input>;
  let shown: RealtimeView<State> | null = null;
  const start = (options: RealtimeClientOptions<State, Input>) => {
    joined = options;
    return { stop: () => {}, control: () => {} };
  };
  const app = createApp(() => h(RealtimeShell<State, Input>, { game, displayName: 'The game', ui, start }));
  app.mount(element);

  function seatPart(selector: string, seat: number, whyNone: string): HTMLElement {
    if (!Number.isInteger(seat) || seat < 1 || seat > seats) throw new Error(`There is no seat ${seat} on the page, which has ${seats} seats.`);
    if (shown === null) throw new Error('The page shows nothing yet: call `show` first.');
    const part = element.querySelector<HTMLElement>(`${selector}[data-seat="${seat}"]`);
    if (part !== null) return part;
    if (element.querySelector(selector) === null) throw new Error(`Seat ${seat} has ${whyNone}`);
    throw new Error(`Seat ${seat} is not on the page, which draws only some of its ${seats} seats and counts the rest.`);
  }

  return {
    element,
    async show(view) {
      shown = {
        previous: view.current,
        alpha: 1,
        seat: 1,
        names: Array.from({ length: seats }, (_, index) => `Seat ${index + 1}`),
        bots: [],
        status: 'playing',
        stepsPerSecond: 20,
        outcome: outcomeOf(game, { seed: '', seats }, view.current),
        ...view,
        seats,
      };
      joined.draw(shown);
      await nextTick();
    },
    // As the match's own client does, which never asks a watcher or a seat a bot plays.
    input: () => (shown === null || shown.seat === null || shown.bots.includes(shown.seat) ? null : joined.readInput()),
    card: (seat) => seatPart('.player-card', seat, 'no open card: the sidebar is collapsed. Click its "Expand panel" button first.'),
    token: (seat) => seatPart('.mobile-strip .pt', seat, 'no token: the phone menu is open. Close it first.'),
    close() {
      app.unmount();
      element.remove();
    },
  };
}
