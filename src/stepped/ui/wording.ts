import type { DrawnTable, DrawnZone } from '../drawn.js';
import type { Json } from '../state.js';
import { plainly } from '../words.js';
import { withNames } from './seat-names.js';
import type { PanelLabels, Seat } from './seat.js';

// A piece's name with what tells it from another of the same name: its cell, and whose it is when it is not the viewer's.
export function pieceWords(zone: DrawnZone, id: string, viewer: number | null, names: (seat: number) => string): string {
  const cell = zone.cells?.[id];
  const owner = zone.owners?.[id] ?? zone.seat;
  return `${zone.names[id]}${cell === undefined ? '' : ` at ${cell}`}${owner === null || owner === viewer ? '' : ` (${names(owner)})`}`;
}

function optionWords(drawn: DrawnTable | undefined, move: string, pick: string, option: Json, names: (seat: number) => string): string {
  if (Array.isArray(option) && option.length > 0) return option.map((one: Json) => optionWords(drawn, move, pick, one, names)).join(' → ');
  const within = drawn?.picks[move]?.[pick] ?? [];
  const zone = typeof option === 'string' ? Object.values(drawn?.zones ?? {}).find((one) => within.includes(one.field) && Object.hasOwn(one.names, option)) : undefined;
  return zone === undefined ? plainly(option) : pieceWords(zone, option as string, drawn!.seat, names);
}

// The one place a move, a prompt and an option get their words, so the Action Panel and the table never word one two ways. The move being made is worded from the view its picks were made against, which the seat keeps until the table has checked them against a newer one.
export function wordingOf(seat: Seat<unknown>, labels: () => PanelLabels | undefined, names: (seat: number) => string) {
  return {
    move: (move: string, label: string, view: unknown = seat.view): string => withNames(labels()?.move?.({ move, view } as never) ?? label, names),
    prompt: (): string => {
      const { move, picks, next, view } = seat.making!;
      return withNames(labels()?.prompt?.({ move, pick: next.name, picks, view } as never) ?? next.prompt ?? next.name, names);
    },
    option: (option: Json): string => {
      const { move, picks, next, view } = seat.making!;
      const label = labels()?.option?.({ move, pick: next.name, option, picks, view } as never);
      return label === undefined ? optionWords(seat.table?.named, move, next.name, option, names) : withNames(label, names);
    },
  };
}
