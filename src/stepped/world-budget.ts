import { audienceOf } from './partitions.js';
import { schemaJson, type FieldJson, type Schema } from './schema.js';
import type { Json } from './state.js';

// How many times its own size a view of something hidden may take: an empty zone nobody sees into is `{}`, and its view `{"hidden":true,"count":0}`. AROUND keeps 15 bytes for the outermost one, so this holds at any depth.
const HIDDEN_VIEW = 5;

// What the state and its views write around one partition besides its key: at most `{"faceDown":false,"id":,"piece":},` in a view, and commas.
const AROUND = 64;

// What they write around one field besides its name: at most `:{"mine":,"others":{}},` in each.
const AROUND_FIELD = 24;

// The most the state keeps beside its data, always counted whole, so a change that adds to it makes no seat's call larger than was checked.
const ENGINE_ROOM = 1024;
const ENGINE_ROOM_PER_SEAT = 32;

/** The seat whose own partitions add most to its call, and how much. */
export interface Heaviest {
  readonly seat: number;
  readonly cost: number;
}

/** Everyone, or the seats a partition is shown to. */
export type Audience = 'everyone' | readonly number[];

/** A partition as a host stores it. */
export interface Partition {
  readonly name: string;
  readonly body: string;
  readonly audience: Audience;
  /** The most bytes it adds to the call of a seat that sees it: its state and that seat's view, and the spectators' view too when everyone sees it. */
  readonly cost: number;
}

const utf8Bytes = (text: string): number => new TextEncoder().encode(text).byteLength;
const jsonBytes = (value: unknown): number => utf8Bytes(JSON.stringify(value));

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * How large the call that shows a world's seat what it sees may grow, against the most bytes (`limit`) a host carries. The call holds the partitions the seat sees, the seat's view of them and the spectators' view.
 * The most each partition adds is measured alone, as it is written, and the call is at most their sum, so no view is built to check a change, however many seats a world has.
 */
export class WorldBudget {
  // The fields whose partitions a view never writes out larger than they are, as nothing inside them is hidden from anyone who sees them.
  private readonly plain: ReadonlySet<string>;
  private readonly frame: number;
  private readonly engineRoom: number;

  constructor(private readonly schema: Schema<unknown>, private readonly seats: number, private readonly limit: number) {
    const { fields, pieces } = schemaJson(schema);
    // `seen` is the pieces already looked in, each once: one that hides something ends the search.
    const isPlain = (field: FieldJson, seen: Set<number>): boolean => {
      switch (field.kind) {
        case 'value':
          return true;
        case 'zone':
          return field.see === 'secret' || (field.see === 'everyone' && plainPiece(field.of, seen));
        case 'perSeat':
          return field.see === 'everyone' && isPlain(field.of, seen);
        case 'piece':
          return plainPiece(field.piece, seen);
      }
    };
    const plainPiece = (piece: number, seen: Set<number>): boolean => {
      if (seen.has(piece)) return true;
      seen.add(piece);
      return Object.values(pieces[piece]!).every((field) => isPlain(field, seen));
    };
    // A world keeps each piece of a zone, and each seat's copy, as a partition of its own.
    const plainPartition = (field: FieldJson) => (field.kind === 'zone' ? plainPiece(field.of, new Set()) : isPlain(field.kind === 'perSeat' ? field.of : field, new Set()));
    this.plain = new Set(Object.keys(fields).filter((name) => plainPartition(fields[name]!)));
    this.engineRoom = ENGINE_ROOM + ENGINE_ROOM_PER_SEAT * seats;
    this.frame = Object.keys(fields).reduce((bytes, name) => bytes + 3 * (jsonBytes(name) + AROUND_FIELD), jsonBytes([{ data: {} }, {}, {}]) + this.engineRoom);
  }

  /** The partition `name` as it is stored. Rules may name a seat twice or one there is none of, which sees nothing. */
  partition(name: string, value: Json): Partition {
    const named = audienceOf(this.schema, name, value);
    const audience = named === 'everyone' ? named : [...new Set(named)].filter((seat) => Number.isInteger(seat) && seat >= 1 && seat <= this.seats);
    const body = JSON.stringify(value);
    return { name, body, audience, cost: this.cost(name, body, audience === 'everyone') };
  }

  private cost(name: string, body: string, everyone: boolean): number {
    const cut = name.indexOf('/');
    const [field, key] = cut === -1 ? [name, name] : [name.slice(0, cut), name.slice(cut + 1)];
    const bytes = utf8Bytes(body);
    const views = everyone ? 2 : 1;
    return bytes + views * bytes * (this.plain.has(field) ? 1 : HIDDEN_VIEW) + (views + 1) * jsonBytes(key) + AROUND;
  }

  /** The most bytes a seat's call takes, whose partitions add `shared` for those everyone sees and `own` for the rest. */
  total(shared: number, own: number): number {
    return shared + own + this.frame;
  }

  /** Why a world that keeps `engine` beside its data could not be shown to a seat, or null when it could to each. */
  refusal(engine: object, shared: number, heaviest: Heaviest | undefined): string | null {
    const kept = jsonBytes(engine);
    if (kept > this.engineRoom) return `what the game's rules keep beside its data would take ${kept.toLocaleString('en-US')} bytes, over the ${this.engineRoom.toLocaleString('en-US')} the platform keeps for it. For the game's developer: only the engine may change those fields.`;
    const everySeat = this.total(shared, 0) > this.limit;
    const bytes = this.total(shared, everySeat ? 0 : (heaviest?.cost ?? 0));
    if (bytes <= this.limit) return null;
    // Just over the limit, both sizes round to the same words.
    const size = formatBytes(bytes) === formatBytes(this.limit) ? (count: number) => `${count.toLocaleString('en-US')} bytes` : formatBytes;
    return `what ${everySeat ? 'every seat' : `seat ${heaviest!.seat}`} sees of the world may take ${size(bytes)}, over the ${size(this.limit)} the platform carries. For the game's developer: show each seat fewer or smaller partitions.`;
  }
}
