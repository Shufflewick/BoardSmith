import { defineSchema, perSeat, worldRulesFor, value, wakes, type Json } from '../index.js';

// example-mud's notes as a world: a note waits in its seat's box, a partition only that seat sees, until the seat arrives and reads it.

export const WANDERERS = 3;
export const NOTES_KEPT = 5;
export const REMIND_MS = 60_000;

type Note = { readonly from: number; readonly text: string };

const schema = defineSchema({
  // A seat's box exists once somebody first writes to it, and the seat that arrives empties it.
  boxes: perSeat(value<Note[]>(), { see: 'owner' }),
});

type Reminder = { readonly seat: number };

// A wake's args come back from the host's store, which outlives the code that wrote them.
function reminderArgs(stored: Json): Reminder {
  const seat = typeof stored === 'object' && stored !== null && !Array.isArray(stored) ? (stored as { readonly [key: string]: Json })['seat'] : undefined;
  if (typeof seat === 'number' && Number.isInteger(seat) && seat >= 1 && seat <= WANDERERS) return { seat };
  throw new Error(`A reminder names the seat it is for, from 1 to ${WANDERERS}; this one gives ${JSON.stringify(stored)}.`);
}

const rules = worldRulesFor(schema, { wakes: wakes<{ remind: Reminder }>() });
const wanderers = () => Array.from({ length: WANDERERS }, (_, i) => i + 1);
const reminderKey = (seat: number) => `remind:${seat}`;

const note = rules
  .move({ label: 'Leave a note', who: wanderers })
  .number('to', () => ({ min: 1, max: WANDERERS }), 'Which seat is it for?')
  .text('text', () => ({ minLength: 1, maxLength: 200 }), 'What does it say?')
  .check(({ seat, picks }) => (picks.to === seat ? 'That is your own seat. A note is for somebody else.' : true))
  .apply(({ draft, seat, picks, log }) => {
    // A full box drops its oldest note, so a seat gone for a month never stops anybody writing to it.
    draft.boxes[picks.to] = [...(draft.boxes[picks.to] ?? []), { from: seat, text: picks.text }].slice(-NOTES_KEPT);
    log(`Seat ${seat} left you a note: ${picks.text}`, { to: [picks.to] });
  });

const remind = rules.move({ label: 'Remind me in a minute', who: wanderers }).apply(({ seat, now, wake }) => {
  wake(reminderKey(seat), { at: now + REMIND_MS, move: 'remind', args: { seat } });
});

export const notes = rules.world({
  name: 'Notes',
  seats: WANDERERS,
  setup: () => ({ boxes: {} }),
  moves: { note, remind },
  wakes: {
    remind: rules.wake({
      args: reminderArgs,
      apply: ({ args, log }) => log('A minute has passed. Look at your notes.', { to: [args.seat] }),
    }),
  },
  presence: {
    arrive: ({ draft, seat, log }) => {
      const waiting = draft.boxes[seat] ?? [];
      log(waiting.length === 0 ? 'You wake. Nobody has left you a note.' : `You wake and find ${waiting.length} ${waiting.length === 1 ? 'note' : 'notes'} waiting.`, { to: [seat] });
      for (const { from, text } of waiting) log(`You read a note from Seat ${from}: ${text}`, { to: [seat] });
      delete draft.boxes[seat];
    },
    depart: ({ seat, log }) => {
      log(`Seat ${seat} dozes off where they stand.`, { to: wanderers().filter((other) => other !== seat) });
    },
    // The seat goes to somebody else next, so nothing of the last wanderer's is kept for them.
    leave: ({ draft, seat, unwake }) => {
      delete draft.boxes[seat];
      unwake(reminderKey(seat));
    },
  },
});
