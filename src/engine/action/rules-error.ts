import { isDevThrowEnabled } from '../../utils/dev.js';

export const NOTHING_CHANGED = 'Nothing was changed.';

// Kept apart from action.ts so the in-browser smoke walk can import it without the rest of the engine (#466).
export function rulesErrorSentence(actionName: string): string {
  return `The "${actionName}" action could not be completed because of an error in the game's rules.`;
}

export function withDevDetail(sentence: string, error: unknown): string {
  return isDevThrowEnabled() ? `${sentence} (${thrownText(error)})` : sentence;
}

function thrownText(error: unknown): string {
  if (error instanceof Error) return error.message;
  // A thrown value with no string form must not turn reporting the crash into a second one.
  try {
    return String(error);
  } catch {
    return Object.prototype.toString.call(error);
  }
}
