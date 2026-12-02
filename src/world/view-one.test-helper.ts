import { seatView } from "../engine/element/seat-placeholders.js";
import type { WorldEngine } from "./contract.js";

export async function viewOne(engine: Pick<WorldEngine, "viewsFor">, player: string): Promise<unknown> {
  const { bodies, seats } = await engine.viewsFor([player]);
  const seat = seats[0]!;
  if (seat.refused) throw seat.failure;
  return seatView(bodies[seat.at], seat.placeholders);
}
