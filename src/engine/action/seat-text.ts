// A callback's text could name a hidden card the seat picked blind, so the seat reads the engine's text instead.
import { devWarn } from '../../utils/dev.js';
import { isElement } from '../element/game-element.js';

export const NEUTRAL_DISABLED = 'You cannot choose this one right now. Choose another.';

export function hidesFrom(seat: number, value: unknown): boolean {
  if (isElement(value)) return !value.isVisibleTo(seat);
  if (Array.isArray(value)) return value.some((one) => hidesFrom(seat, one));
  if (value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.values(value).some((one) => hidesFrom(seat, one));
  }
  return false;
}

export function seatText<N extends string | undefined>(
  authored: string,
  neutral: N,
  handedHidden: boolean,
  source: string,
): string | N {
  if (!handedHidden) return authored;
  devWarn(
    `seat-text:${source}`,
    `${source} was handed a card the player cannot see, so the player reads the engine's text ` +
      `instead of "${authored}". Text a player reads cannot depend on a card they cannot see (#1293).`,
  );
  return neutral;
}
