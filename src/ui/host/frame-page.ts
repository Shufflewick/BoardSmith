import { posted, readFromPage, type FromHost, type FromPage } from './format.js';

/** A host page's side of the messages with a game page it frames. */
export interface FramedPage {
  post(message: FromHost): void;
  stop(): void;
}

/**
 * Hear a game page this page frames, and answer it. `page` gives the frame's window now, and `origin` is where the game is
 * served: only that window on that origin is heard, and nothing is posted to any other. Send everything the page needs each time it says `ready`: a page says it again until it is answered, and once reloaded.
 */
export function framePage(page: () => Window | null | undefined, origin: string, hear: (message: FromPage) => void): FramedPage {
  // A frame sandboxed without allow-same-origin has the origin 'null', which nothing can be sent to privately.
  if (!/^https?:\/\/[^/]+$/.test(origin)) {
    throw new Error(`[boardsmith] framePage takes the origin the game is served from, such as https://game.example, not ${JSON.stringify(origin)}. A sandboxed frame needs allow-same-origin to have one.`);
  }
  const listener = (event: MessageEvent) => {
    if (event.source === null || event.source !== page() || event.origin !== origin) return;
    let message: FromPage | null;
    try {
      message = readFromPage(event.data);
    } catch (error) {
      console.error((error as Error).message);
      return;
    }
    if (message !== null) hear(message);
  };
  window.addEventListener('message', listener);
  return {
    post(message) {
      page()?.postMessage(posted(message), origin);
    },
    stop: () => window.removeEventListener('message', listener),
  };
}
