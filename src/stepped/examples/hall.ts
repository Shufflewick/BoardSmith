import { defineSchema, piece, worldRulesFor, value, zone, type DeepReadonly, type StateOf } from '../index.js';

// example-mud's hall as a world: each room is a partition seen by whoever stands in it, and the moves name no partitions.

const roomPiece = piece({
  title: value<string>(),
  description: value<string>(),
  exits: value<string[]>(),
  // The seats standing here, who see the room.
  seenBy: value<number[]>(),
  lines: value<{ seat: number; text: string }[]>(),
});

export const schema = defineSchema({
  // Where each seat stands, by seat number.
  standing: value<Record<string, string>>(),
  rooms: zone(roomPiece, { see: 'each' }),
});
type Hall = StateOf<typeof schema>;

export const WANDERERS = 40;
export const LINES_KEPT = 8;
const SEATS = Array.from({ length: WANDERERS }, (_, i) => i + 1);

const rules = worldRulesFor(schema);
const wanderers = () => SEATS;
const standing = (state: DeepReadonly<Hall>, seat: number) => state.standing[seat]!;

const look = rules.move({ label: 'Look', who: wanderers }).apply(({ draft, seat, log }) => {
  const room = draft.rooms[standing(draft, seat)]!;
  log(`Seat ${seat} looks around ${room.title}.`, { to: room.seenBy });
});

const move = rules
  .move({ label: 'Move', who: wanderers })
  .choose('to', ({ state, seat }) => state.rooms[standing(state, seat)]!.exits)
  .apply(({ draft, seat, picks, log }) => {
    // Told by room id, which both rooms' exits show: a room's title is only for those who stand in it.
    const fromId = standing(draft, seat);
    const from = draft.rooms[fromId]!;
    const to = draft.rooms[picks.to]!;
    from.seenBy = from.seenBy.filter((other) => other !== seat);
    to.seenBy = [...to.seenBy, seat];
    draft.standing[seat] = picks.to;
    log(`Seat ${seat} leaves for the ${picks.to}.`, { to: from.seenBy });
    log(`Seat ${seat} arrives from the ${fromId}.`, { to: to.seenBy });
  });

const say = rules
  .move({ label: 'Say', who: wanderers })
  .text('line', () => ({ minLength: 1, maxLength: 240 }))
  .apply(({ draft, seat, picks, log }) => {
    const room = draft.rooms[standing(draft, seat)]!;
    room.lines = [...room.lines, { seat, text: picks.line }].slice(-LINES_KEPT);
    log(`Seat ${seat} says: ${picks.line}`, { to: room.seenBy });
  });

const ROOMS = {
  hall: { title: 'The Dusk Hall', description: 'A long room lit the colour of dusk. Stairs go down to the cellar; a door stands open on the garden.', exits: ['cellar', 'garden'] },
  cellar: { title: 'The Root Cellar', description: 'Cold, and it smells of earth and apples. The stairs go back up to the hall.', exits: ['hall'] },
  garden: { title: 'The Moonlit Garden', description: 'Wet grass and a broken sundial. The only way back in is the hall door.', exits: ['hall'] },
};

export const hall = rules.world({
  name: 'The Hall',
  seats: WANDERERS,
  setup: () => ({
    standing: Object.fromEntries(SEATS.map((seat) => [seat, 'hall'])),
    rooms: Object.fromEntries(Object.entries(ROOMS).map(([id, room]) => [id, { ...room, seenBy: id === 'hall' ? SEATS : [], lines: [] }])),
  }),
  moves: { look, move, say },
});
