import type { Json } from '../../stepped/index.js';
import type { DevTableShown } from './stepped-dev-table.js';
import { seatPage } from './seat-page.js';

// The host may have sent a table for the page's seat before, so the page answers each table with events once its frame plays nothing back, naming the newest (#2183).
export function pagePlayback() {
  let playing: number | undefined;
  let newest: number | undefined;
  // What came for the page while its first frame loaded, the setup's events for one, until the frame is loaded or replaced.
  let missed: Json[] | null = [];
  let deals: number | undefined;
  return {
    get playing(): number | undefined {
      return playing;
    },
    // The table to answer now, if any; a frame loading again plays nothing back.
    shown(table: DevTableShown & { readonly eventsId: number; readonly deals: number }, seat: number, frameReady: boolean): number | undefined {
      // A game dealt again while the frame loads leaves nothing of the one before it to play.
      const dropped = table.deals !== deals && !frameReady && missed !== null;
      deals = table.deals;
      if (dropped) {
        missed = [];
        playing = undefined;
      }
      if ([...Object.values(table.frames), table.watcher].some((frame) => frame.events.length > 0)) newest = table.eventsId;
      else if (!dropped) return undefined;
      const events = seatPage(table, seat).frame?.events ?? [];
      if (!frameReady) missed?.push(...events);
      if ((frameReady || missed !== null) && events.length > 0) playing = table.eventsId;
      return playing === undefined ? newest : undefined;
    },
    // The events the first frame has yet to play back, given once, as it loads.
    loaded(): readonly Json[] {
      const events = missed ?? [];
      missed = null;
      return events;
    },
    // The table to answer once the frame says it ended the playback of `eventsId`.
    ended(eventsId: number | undefined): number | undefined {
      if (playing === undefined || eventsId !== playing) return undefined;
      playing = undefined;
      return newest;
    },
    // A frame gone or loaded afresh plays nothing back, whatever the one before it played.
    reloaded(): number | undefined {
      playing = undefined;
      missed = null;
      return newest;
    },
  };
}
