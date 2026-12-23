import type { DevTableShown } from './stepped-dev-table.js';
import { seatPage } from './seat-page.js';

// What a dev page tells the host of its frame's playback. The host may have sent a table for the seat the page had before, so the page answers each table
// with events once nothing is playing back, naming the newest it was sent, and the host's wait for that table or an older one ends (#2183).
export function pagePlayback() {
  let playing: number | undefined;
  let newest: number | undefined;
  return {
    get playing(): boolean {
      return playing !== undefined;
    },
    // The table to answer now, if any; a frame still loading plays nothing back.
    shown(table: DevTableShown & { readonly eventsId: number }, seat: number, frameReady: boolean): number | undefined {
      if (![...Object.values(table.frames), table.watcher].some((frame) => frame.events.length > 0)) return undefined;
      newest = table.eventsId;
      if (frameReady && (seatPage(table, seat).frame?.events.length ?? 0) > 0) playing = table.eventsId;
      return playing === undefined ? newest : undefined;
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
      return newest;
    },
  };
}
