import { detached, type Json, type State } from './state.js';

declare const EVENTS: unique symbol;

/** The events a game's rules may emit, declared once with `events<...>()` and passed to `rulesFor`. */
export interface EventTypes<E> {
  readonly [EVENTS]?: E;
}

/**
 * Declare the events a game emits for its UI to animate, as a union of objects each with its own
 * `type`. Carry the pieces themselves, not their ids: the UI gets each event typed from this.
 */
export function events<E extends { readonly type: string }>(): EventTypes<E> {
  return {};
}

/** An event or log line, and the seats it is for. With no `to` it is for everyone, spectators included. */
export interface Addressed<X> {
  readonly what: X;
  readonly to?: readonly number[];
}

// Methods rather than function properties, so a game with its own events still passes where any game is expected.
/** What a move's apply and the game's `after` may tell the table. Neither is stored in the game state. */
export interface Effects<E> {
  /** Emit an event for the UI to animate, to everyone or only the seats in `to`. */
  emit(event: E, options?: { readonly to: readonly number[] }): void;
  /** Write a line to the message log, for everyone or only the seats in `to`. */
  log(text: string, options?: { readonly to: readonly number[] }): void;
}

export interface Told<E> {
  readonly events: readonly Addressed<E>[];
  readonly log: readonly Addressed<string>[];
}

/** What one seat, or a spectator, is told of a list of events or log lines. */
export function addressedTo<X>(items: readonly Addressed<X>[], audience: number | 'spectator'): X[] {
  return items.filter(({ to }) => to === undefined || (audience !== 'spectator' && to.includes(audience))).map(({ what }) => what);
}

/** Collects what one move or start tells the table, checking each seat it is addressed to. */
export function telling<E>(state: State<unknown>): { readonly effects: Effects<E>; readonly told: Told<E> } {
  const seats = Object.keys(state.steps).map(Number);
  const emitted: Addressed<E>[] = [];
  const logged: Addressed<string>[] = [];
  const addressed = <X>(what: X, options: { readonly to: readonly number[] } | undefined, where: string): Addressed<X> => {
    if (!options) return { what };
    const stray = options.to.find((seat) => !seats.includes(seat));
    if (stray !== undefined) throw new Error(`${where} is addressed to seat ${stray}, but this game's seats are ${seats.join(', ')}.`);
    return { what, to: [...options.to] };
  };
  return {
    told: { events: emitted, log: logged },
    effects: {
      emit: (event, options) => emitted.push(addressed(detached(event as Json, 'event') as E, options, `The ${(event as { type: string }).type} event`)),
      log: (text, options) => logged.push(addressed(text, options, `The log line "${text}"`)),
    },
  };
}
