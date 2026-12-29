import type { Effects } from './events.js';
import type { WorldEnd } from './ending.js';
import { joined, type ClockOf } from './clock.js';
import { isSeat, type Draft, type Tools, type WorldState } from './state.js';

/** A referral reward the platform grants the inviter: its own id, which of the inviter's referrals it is, counted from 1, and when it was claimed. */
export interface ReferralGrant {
  readonly id: string;
  readonly ordinal: number;
  readonly claimedAt: number;
}

type HandlerContext<T, E, A> = Tools & Effects<E> & WorldEnd & ClockOf<A> & { readonly draft: Draft<T>; readonly seat: number };

/** What onJoin is handed: the referred seat, and the seat of the player who invited it, from the platform's own record. */
export type JoinContext<T, E, A> = HandlerContext<T, E, A> & { readonly inviterSeat: number };

/** What onGrant is handed: the inviter's seat, and the platform's grant. */
export type GrantContext<T, E, A> = HandlerContext<T, E, A> & { readonly grant: ReferralGrant };

/** How a world takes the referrals only the platform knows of. The platform runs onJoin and onGrant, which no seat is offered. */
export interface Referral<T, E, A, MoveName extends string> {
  /** The move a referred seat founds with: the first time that seat makes it, the platform claims the referral for its inviter. */
  readonly founding: MoveName;
  /** Runs once when a referred player is first given a seat, before its first view, so the world can place it near its inviter. */
  readonly onJoin?: (context: JoinContext<T, E, A>) => void;
  /**
   * Runs for the inviter's seat with each reward the platform grants. The platform delivers a grant until the world takes it, so it may
   * arrive more than once: keep the ids taken and do nothing for one seen before.
   */
  readonly onGrant: (context: GrantContext<T, E, A>) => void;
}

/** A referred seat the host runs onJoin for: the seat, the inviter's seat from the platform's record, and the time the host stamped on it. */
export interface JoinRun {
  readonly seat: number;
  readonly inviterSeat: number;
  readonly now: number;
}

/** A grant the host runs onGrant with: the inviter's seat, the platform's grant, and the time the host stamped on it. */
export interface GrantRun {
  readonly seat: number;
  readonly grant: ReferralGrant;
  readonly now: number;
}

/** A referral as GameRules keeps it, whatever the world's state type. */
export interface Referring {
  readonly founding: string;
  readonly onJoin?: unknown;
  readonly onGrant: unknown;
}

type AnyReferral = Referral<unknown, unknown, never, string>;
type Taking = { readonly name: string; readonly referral?: Referring };

type Handler = (context: HandlerContext<unknown, unknown, never>) => void;
type Found = { readonly ok: true; readonly handler: Handler } | { readonly ok: false; readonly reason: string };

const GRANT_ID_CHARS = 128;

function declared(game: Taking): AnyReferral | string {
  return (game.referral as AnyReferral | undefined) ?? `${game.name} takes no referrals: it declares no referral.`;
}

// The host's seats come from the platform's record, so they are checked, not trusted to fit this world.
export function joinToRun(game: Taking, state: WorldState<unknown>, run: JoinRun): Found {
  const referral = declared(game);
  if (typeof referral === 'string') return { ok: false, reason: referral };
  const { seat, inviterSeat } = run;
  if (!isSeat(state, inviterSeat)) return { ok: false, reason: `Seat ${seat} was referred by seat ${JSON.stringify(inviterSeat)}, which is not a seat in this world. Give the inviter's seat from 1 to ${Object.keys(state.steps).length}.` };
  if (inviterSeat === seat) return { ok: false, reason: `Seat ${seat} cannot have referred itself. Give the seat of the player who invited it.` };
  const onJoin = referral.onJoin;
  return { ok: true, handler: (context) => onJoin?.(joined(context, { inviterSeat })) };
}

const within = (value: unknown, min: number, max: number): boolean => Number.isSafeInteger(value) && (value as number) >= min && (value as number) <= max;

// The grant crosses from the platform, so it is checked before the world reads it.
function grantRefusal(grant: unknown): string | undefined {
  if (typeof grant !== 'object' || grant === null) return `A referral grant is an object with its id, ordinal and claimedAt; this one gives ${JSON.stringify(grant)}.`;
  const { id, ordinal, claimedAt } = grant as Partial<Record<keyof ReferralGrant, unknown>>;
  if (!(typeof id === 'string' && within(id.length, 1, GRANT_ID_CHARS))) return `A referral grant's id is a string of 1 to ${GRANT_ID_CHARS} characters; this one gives ${JSON.stringify(id)}.`;
  if (!within(ordinal, 1, Number.MAX_SAFE_INTEGER)) return `A referral grant's ordinal counts the inviter's referrals from 1; this one gives ${JSON.stringify(ordinal)}.`;
  if (!within(claimedAt, 0, Number.MAX_SAFE_INTEGER)) return `A referral grant's claim time is a whole number of ms, 0 or more; this one gives ${JSON.stringify(claimedAt)}.`;
  return undefined;
}

export function grantToRun(game: Taking, run: GrantRun): Found {
  const referral = declared(game);
  if (typeof referral === 'string') return { ok: false, reason: referral };
  const refusal = grantRefusal(run.grant);
  if (refusal !== undefined) return { ok: false, reason: refusal };
  const { id, ordinal, claimedAt } = run.grant;
  const grant: ReferralGrant = { id, ordinal, claimedAt };
  return { ok: true, handler: (context) => referral.onGrant(joined(context, { grant })) };
}

export function checkReferral(name: string, moves: object, referral: { readonly founding: string } | undefined): void {
  if (referral === undefined || Object.hasOwn(moves, referral.founding)) return;
  throw new Error(`${name} names ${referral.founding} as its founding move, which is not one of its moves. Name one of: ${Object.keys(moves).join(', ') || 'none'}.`);
}
