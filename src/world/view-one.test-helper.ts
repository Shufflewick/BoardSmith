import { seatView } from "../engine/element/seat-placeholders.js";
import type { WorldEngine } from "./contract.js";

/**
 * ONE PLAYER'S VIEW, asked the way a host asks: an audience of one through
 * `viewsFor`, with that seat's placeholder ids put back. A refused seat throws
 * what the engine refused it with, so a test can expect the rejection.
 */
export async function viewOne(engine: Pick<WorldEngine, "viewsFor">, player: string): Promise<unknown> {
  const { bodies, seats } = await engine.viewsFor([player]);
  const seat = seats[0]!;
  if (seat.refused) throw seat.failure;
  return seatView(bodies[seat.at], seat.placeholders);
}
