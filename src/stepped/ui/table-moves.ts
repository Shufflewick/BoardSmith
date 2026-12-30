import { computed } from 'vue';
import type { DrawnZone } from '../drawn.js';
import { hexGrid, squareGrid, type Board } from '../grids.js';
import { key, type Offer, type PickOffer } from '../moves.js';
import type { Json } from '../state.js';
import { optionsOf, same, type Seat } from './seat.js';

export const boardOf = ({ cols, rows, hex }: NonNullable<DrawnZone['grid']>): Board => (hex ? hexGrid : squareGrid)(cols, rows);

// What pressing a piece or a cell does, worked out from the seat the Action Panel shares. Only the zones a pick names are lit for it, so an option that merely looks like a piece's id is left to a button.
export function tableMoves(seat: Seat<unknown>, destructive: () => readonly string[]) {
  const drawn = computed(() => seat.table?.drawn);
  const fieldsOf = (move: string, pick: string): readonly string[] => drawn.value?.picks[move]?.[pick] ?? [];
  const cells = computed(() => new Map(Object.values(drawn.value?.zones ?? {}).flatMap((zone) => (zone.grid === undefined ? [] : [[zone, new Set(boardOf(zone.grid).cells)] as const]))));
  const stands = (zone: DrawnZone, value: Json): boolean => typeof value === 'string' && (Object.hasOwn(zone.names, value) || cells.value.get(zone)?.has(value) === true);

  // Whether every option of a pick is a piece or cell the table shows, or a path of them, so nothing is left to choose elsewhere.
  const isPlaced = (move: string, next: PickOffer): boolean => {
    const fields = fieldsOf(move, next.name);
    const zones = Object.values(drawn.value?.zones ?? {}).filter((zone) => fields.includes(zone.field));
    const placed = (value: Json) => zones.some((zone) => stands(zone, value));
    const options = optionsOf(next);
    return options.length > 0 && options.every((option) => (next.kind === 'choose' && Array.isArray(option) ? option.length > 0 && option.every(placed) : placed(option)));
  };

  // What starts each open move: its options, or the first square of each path.
  const starts = computed(() => [...(seat.table?.opening ?? [])].map(([move, first]) => ({ move, first, by: new Set(optionsOf(first).map((option) => key(first.kind === 'choose' && Array.isArray(option) ? option[0] : option))) })));
  // The moves a press on the table starts: every option is on it, and none could start another move too. A pick that may be left empty, and a move its button warns of, keep a button.
  const direct = computed(() => starts.value.filter(({ move, first, by }) => isPlaced(move, first) && !(first.kind === 'chooseMany' && first.min === 0) && !destructive().includes(move) && !starts.value.some((other) => other.move !== move && [...by].some((one) => other.by.has(one)))));

  return {
    // The open moves nothing on the table starts, for buttons.
    listed: computed((): readonly Offer[] => seat.moves.filter((offer) => offer.available && !direct.value.some(({ move }) => move === offer.move))),
    // The open moves a press on the table starts.
    direct: computed((): readonly Offer[] => seat.moves.filter((offer) => offer.available && direct.value.some(({ move }) => move === offer.move))),
    // Whether the pick being made is made wholly on the table.
    onTable: computed(() => seat.making !== null && isPlaced(seat.making.move, seat.making.next)),
    lit(zone: DrawnZone, value: string): boolean {
      const { making } = seat;
      if (making === null) return direct.value.some(({ move, first, by }) => fieldsOf(move, first.name).includes(zone.field) && by.has(key(value)));
      return fieldsOf(making.move, making.next.name).includes(zone.field) && (seat.isTarget(value as never) || seat.canExtend(value as never));
    },
    picked(zone: DrawnZone, value: string): boolean {
      const { making } = seat;
      if (making === null) return false;
      const holds = (made: Json): boolean => same(made, value) || (Array.isArray(made) && made.some((one) => same(one, value)));
      const now = [...making.path, ...making.marked];
      return Object.entries({ ...making.picks, [making.next.name]: now }).some(([pick, made]) => fieldsOf(making.move, pick).includes(zone.field) && holds(made));
    },
    press: (value: string): Promise<void> => (seat.isTarget(value as never) ? seat.pick(value as never) : seat.extend(value as never)),
  };
}
export type TableMoves = ReturnType<typeof tableMoves>;
