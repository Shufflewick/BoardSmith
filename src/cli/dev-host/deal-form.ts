// What Table setup's deal form holds for each seat, kept whole so a deal never asks for two seats to share an exclusive value.
import type { Json, SeatPicks } from '../../stepped/index.js';
import { seatDefault } from '../../stepped/options.js';
import type { DevTableShown } from './stepped-dev-table.js';

type SeatOptions = DevTableShown['seatOptions'];

const exclusive = (option: SeatOptions[number]): boolean => option.type === 'select' && option.exclusive === true;

// Dev plays every seat, so picking a value another seat holds hands that seat the picker's old value.
export function pickForSeat(options: SeatOptions, picks: SeatPicks, seat: number, id: string, value: Json): SeatPicks {
  const option = options.find((one) => one.id === id)!;
  const holder = exclusive(option) ? Object.keys(picks).map(Number).find((other) => other !== seat && picks[other]![id] === value) : undefined;
  const swapped = holder === undefined ? {} : { [holder]: { ...picks[holder], [id]: picks[seat]![id]! } };
  return { ...picks, ...swapped, [seat]: { ...picks[seat], [id]: value } };
}

// Each seat kept keeps its picks; an added seat gets the defaults and the first exclusive value no seat holds.
export function reseatPicks(options: SeatOptions, picks: SeatPicks, seats: number): SeatPicks {
  const kept: Record<number, Record<string, Json>> = {};
  for (let seat = 1; seat <= seats; seat += 1) {
    kept[seat] = Object.fromEntries(
      options.map((option) => {
        if (picks[seat] !== undefined && Object.hasOwn(picks[seat], option.id)) return [option.id, picks[seat][option.id]!];
        if (option.type !== 'select' || option.exclusive !== true) return [option.id, option.default];
        const held = Object.values(kept).map((values) => values[option.id]);
        return [option.id, option.choices.find(({ value }) => !held.includes(value))!.value];
      }),
    );
  }
  return kept;
}

// A seat option naming a seat the new count drops goes back to its default.
export function reseatOptions(options: DevTableShown['options'], values: Readonly<Record<string, Json>>, seats: number): Record<string, Json> {
  return Object.fromEntries(options.map(({ id, ...option }) => [id, option.type === 'seat' && (values[id] as number) > seats ? seatDefault(option, seats) : values[id]!]));
}
