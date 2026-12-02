import { randomUUID } from 'node:crypto';

import {
  presenceDepartGraceMs,
  WorldRefusal,
  type RoutedEvent,
  type WorldActionOffer,
  type WorldBudgets,
  type WorldOrder,
  type WorldRunnerOptions,
} from '../../world/index.js';
import {
  messageOf,
  ResidentWorld,
  worldSeatPlayer,
  type WorldMigrationOutcome,
} from '../../world/host/index.js';
import { createNodeWorldClock, type WorldHostClock } from './node-world-clock.js';
import { runsAtOnce, type HostWorkGate } from '../../session/host-work-gate.js';
import { heldClock } from './rules-reload-queue.js';
import type { LocalWorldStore, WorldCommitted } from './world-store.js';

export const devWorldPlayer = worldSeatPlayer;

interface LocalWorldHostOptions {
  readonly definition: WorldRunnerOptions['definition'];
  readonly worldName: string;
  readonly seed: string;
  // Passed, never read, so a laptop and the platform cannot silently disagree on ceilings (#165).
  readonly budgets: WorldBudgets;
  readonly store: LocalWorldStore;
  readonly send: (clientId: string, message: unknown) => void;
  // Asked live: a departure reaches the world lock only after earlier work, and a dead page must not be projected meanwhile (#284).
  readonly isOpen: (clientId: string) => boolean;
  readonly clock?: WorldHostClock;
  readonly hostWork?: Pick<HostWorkGate, 'hold'>;
}

export type WorldDevRequest =
  | { type: 'hello' }
  | { type: 'attach'; seat: number }
  | {
      type: 'action';
      requestId: string;
      order: WorldOrder;
      action: string;
      args?: Record<string, unknown>;
    }
  | {
      type: 'pick';
      requestId: string;
      action: string;
      selection: string;
      args?: Record<string, unknown>;
    }
  | {
      type: 'quote';
      requestId: string;
      action: string;
      args?: Record<string, unknown>;
    }
  | { type: 'fire_due' }
  | { type: 'wake' };

type SeatedReply = 'world_response' | 'world_pick_result' | 'world_quote_result';

const NO_VIEW = { view: null, placeholders: [] } as const;

export class LocalWorldHost {
  readonly #store: LocalWorldStore;
  readonly #worldName: string;
  readonly #send: (clientId: string, message: unknown) => void;
  readonly #isOpen: (clientId: string) => boolean;
  readonly #clock: WorldHostClock;
  readonly #hostWork: Pick<HostWorkGate, 'hold'>;
  readonly #world: ResidentWorld;

  readonly #attached = new Map<string, number>();
  readonly #departing = new Map<number, ReturnType<typeof setTimeout>>();
  #closing: Promise<void> | null = null;

  constructor(options: LocalWorldHostOptions) {
    this.#store = options.store;
    this.#worldName = options.worldName;
    this.#send = options.send;
    this.#isOpen = options.isOpen;
    this.#hostWork = options.hostWork ?? runsAtOnce;
    this.#clock = heldClock(options.clock ?? createNodeWorldClock(), this.#hostWork);
    this.#world = new ResidentWorld({
      definition: options.definition,
      seed: options.seed,
      budgets: options.budgets,
      store: options.store,
      clock: this.#clock,
      presence: () => this.#presence(),
      mintId: () => randomUUID(),
      onEvents: (events) => this.#narrate(events),
      onNotice: (message) => this.#broadcastNotice(message),
      onChanged: () => this.#pushViews(),
      onVacated: (vacancy) => this.#released(vacancy),
    });
  }

  get seatCount(): number {
    return this.#world.seatCount;
  }

  // Called by world-rules-worker.ts through a getter fallow does not follow.
  // fallow-ignore-next-line unused-class-member
  attachments(): ReadonlyMap<string, number> {
    return new Map(this.#attached);
  }

  settled(): Promise<void> {
    return this.#world.settled();
  }

  async start(): Promise<WorldMigrationOutcome | undefined> {
    if (this.#world.presenceHooks !== undefined) this.#departGraceMs();
    const outcome = await this.#world.start();
    await this.#world.run(async () => {
      this.#reconcilePresence();
    });
    return outcome;
  }

  async handleMessage(clientId: string, message: WorldDevRequest): Promise<void> {
    await this.#world.run(async () => {
      // A gone page is asked nothing on its behalf, but a received command still runs, so it never depends on how fast a socket died (#284).
      if (!this.#isOpen(clientId) && !changesTheWorld(message)) return;
      await this.#route(clientId, message);
    });
  }

  async #route(clientId: string, message: WorldDevRequest): Promise<void> {
    switch (message.type) {
      case 'hello':
        await this.#hello(clientId);
        return;
      case 'attach':
        await this.#attach(clientId, message.seat);
        return;
      case 'action':
        await this.#command(clientId, message);
        return;
      case 'pick':
        await this.#resolvePick(clientId, message);
        return;
      case 'quote':
        await this.#resolveQuote(clientId, message);
        return;
      case 'fire_due':
        await this.#fireDueNow(clientId);
        return;
      case 'wake':
        await this.#wake(clientId);
        return;
    }
  }

  async disconnect(clientId: string): Promise<void> {
    await this.#world.run(async () => {
      const seat = this.#attached.get(clientId);
      this.#attached.delete(clientId);
      if (seat !== undefined && !this.#seatIsOpen(seat)) this.#seatBecameAbsent(seat);
      await this.#pushViews();
    });
  }

  // One shared promise: a package script delivers Ctrl-C twice, and a second close hit a database the first had closed (#197).
  close(): Promise<void> {
    this.#closing ??= this.#close();
    return this.#closing;
  }

  async #close(): Promise<void> {
    await this.#world.settled();
    for (const timer of this.#departing.values()) clearTimeout(timer);
    this.#departing.clear();
    await this.#world.close();
  }

  async #hello(clientId: string): Promise<void> {
    if (!this.#attached.has(clientId)) {
      await this.#attach(clientId, this.#firstFreeSeat());
      return;
    }
    await this.#pushViews();
  }

  #firstFreeSeat(): number {
    for (let seat = 1; seat <= this.#world.seatCount; seat++) {
      if (!this.#seatIsOpen(seat)) return seat;
    }
    return 1;
  }

  async #attach(clientId: string, seat: number): Promise<void> {
    const player = devWorldPlayer(seat);
    let assigned: boolean;
    try {
      // seat refuses past maxPlayers before writing anything, since seats are never reused and a refusal must burn nothing.
      assigned = this.#world.seat(player, seat);
    } catch (error) {
      this.#notice(clientId, error);
      return;
    }
    const previous = this.#attached.get(clientId);
    const arriving = !this.#seatIsOpen(seat);
    this.#attached.set(clientId, seat);
    if (previous !== undefined && previous !== seat && !this.#seatIsOpen(previous)) {
      this.#seatBecameAbsent(previous);
    }
    const joinHook = this.#world.joinHook;
    if (assigned && joinHook !== undefined) {
      await this.#clockCommand(joinHook, { seat, inviterSeat: null });
    }
    if (arriving) await this.#seatBecamePresent(seat);
    await this.#pushViews();
  }

  #watching(): Array<[clientId: string, seat: number]> {
    return [...this.#attached].filter(([clientId]) => this.#isOpen(clientId));
  }

  #presence(): readonly number[] {
    return [...new Set(this.#watching().map(([, seat]) => seat))].sort((a, b) => a - b);
  }

  #seatIsOpen(seat: number): boolean {
    return this.#watching().some(([, watched]) => watched === seat);
  }

  async #seatBecamePresent(seat: number): Promise<void> {
    const hooks = this.#world.presenceHooks;
    if (hooks === undefined) return;
    const departing = this.#departing.get(seat);
    if (departing !== undefined) {
      clearTimeout(departing);
      this.#departing.delete(seat);
      return;
    }
    const told = this.#store.presenceOf(seat);
    if (told !== undefined) {
      if (told.closedAt === null) return;
      this.#store.tellPresent(seat);
      if (this.#clock.now() - told.closedAt < this.#departGraceMs()) return;
    } else {
      this.#store.tellPresent(seat);
    }
    if (hooks.onArrive !== undefined) {
      await this.#clockCommand(hooks.onArrive, { seat, present: true });
    }
  }

  #seatBecameAbsent(seat: number): void {
    const hooks = this.#world.presenceHooks;
    if (hooks === undefined || this.#store.presenceOf(seat) === undefined) return;
    if (hooks.onDepart === undefined) {
      this.#store.stampPresenceClosedAt(seat, this.#clock.now());
      return;
    }
    this.#armDeparture(seat, hooks.onDepart);
  }

  #reconcilePresence(): void {
    const hooks = this.#world.presenceHooks;
    if (hooks === undefined) return;
    for (const { seat, closedAt } of this.#store.presenceTold()) {
      if (this.#seatIsOpen(seat) || this.#departing.has(seat)) continue;
      if (hooks.onDepart !== undefined) {
        this.#armDeparture(seat, hooks.onDepart);
      } else if (closedAt === null) {
        this.#store.stampPresenceClosedAt(seat, this.#clock.now());
      }
    }
  }

  #departGraceMs(): number {
    return presenceDepartGraceMs(this.#world.presenceHooks?.departGraceMs);
  }

  // It does not re-seat the page: attaching seats the player, which would undo the release.
  #released(vacancy: { readonly seat: number; readonly player: string }): void {
    const departing = this.#departing.get(vacancy.seat);
    if (departing !== undefined) {
      clearTimeout(departing);
      this.#departing.delete(vacancy.seat);
    }
    for (const [clientId, seat] of [...this.#attached]) {
      if (seat !== vacancy.seat) continue;
      this.#attached.delete(clientId);
      this.#send(clientId, {
        type: 'world_notice',
        message:
          `The world freed seat ${vacancy.seat}, so this page no longer holds it. The world's own ` +
          'rules gave the estate behind it back first, and the seat starts fresh for whoever ' +
          'takes it next. Pick a seat again to join as a newcomer.',
      });
    }
  }

  // Rechecked inside the world lock: a page may have taken the seat back after the timer fired.
  #armDeparture(seat: number, command: string): void {
    this.#departing.set(
      seat,
      setTimeout(
        () =>
          this.#hostWork.hold(() => {
            this.#departing.delete(seat);
            if (this.#world.closed) return;
            void this.#world.run(async () => {
              if (this.#seatIsOpen(seat)) return;
              this.#store.untellPresent(seat);
              await this.#clockCommand(command, { seat, present: false });
              await this.#pushViews();
            });
          }),
        this.#departGraceMs(),
      ),
    );
  }

  async #clockCommand(name: string, args: Record<string, unknown>): Promise<void> {
    try {
      await this.#world.clockCommand(name, args);
    } catch (error) {
      this.#broadcastNotice(messageOf(error));
    }
  }

  async #resolvePick(
    clientId: string,
    message: Extract<WorldDevRequest, { type: 'pick' }>,
  ): Promise<void> {
    const { requestId, action, selection } = message;
    const seat = this.#seatOf(clientId, 'world_pick_result', requestId, 'has no offer to walk');
    if (seat === undefined) return;
    try {
      this.#send(clientId, {
        type: 'world_pick_result',
        requestId,
        ok: true,
        selection: await this.#world.resolvePick(devWorldPlayer(seat), action, selection, message.args ?? {}),
      });
    } catch (error) {
      this.#refused(clientId, 'world_pick_result', requestId, error);
    }
  }

  async #resolveQuote(
    clientId: string,
    message: Extract<WorldDevRequest, { type: 'quote' }>,
  ): Promise<void> {
    const { requestId, action } = message;
    const seat = this.#seatOf(clientId, 'world_quote_result', requestId, 'has no draft to price');
    if (seat === undefined) return;
    try {
      this.#send(clientId, {
        type: 'world_quote_result',
        requestId,
        ok: true,
        quote: await this.#world.quote(devWorldPlayer(seat), action, message.args ?? {}),
      });
    } catch (error) {
      this.#refused(clientId, 'world_quote_result', requestId, error);
    }
  }

  async #command(
    clientId: string,
    message: Extract<WorldDevRequest, { type: 'action' }>,
  ): Promise<void> {
    const { requestId, action, order } = message;
    const seat = this.#seatOf(clientId, 'world_response', requestId, 'cannot act in it');
    if (seat === undefined) return;
    try {
      const outcome = await this.#world.command({
        player: devWorldPlayer(seat),
        order,
        action,
        ...(message.args === undefined ? {} : { args: message.args }),
      });
      if (outcome.kind === 'replayed') {
        this.#send(clientId, {
          type: 'world_response',
          requestId,
          ok: true,
          replayed: true,
          ...(outcome.message === undefined ? {} : { message: outcome.message }),
        });
        await this.#pushViews();
        return;
      }
      this.#send(clientId, { type: 'world_response', requestId, ok: true });
      this.#narrate(outcome.events);
    } catch (error) {
      this.#refused(clientId, 'world_response', requestId, error);
    }
    await this.#pushViews();
  }

  #seatOf(clientId: string, type: SeatedReply, requestId: string, cannot: string): number | undefined {
    const seat = this.#attached.get(clientId);
    if (seat === undefined) {
      this.#send(clientId, {
        type,
        requestId,
        ok: false,
        message: `This page holds no seat in this world yet, so it ${cannot}.`,
      });
    }
    return seat;
  }

  #refused(clientId: string, type: SeatedReply, requestId: string, error: unknown): void {
    this.#send(clientId, {
      type,
      requestId,
      ok: false,
      message: messageOf(error),
      ...(error instanceof WorldRefusal ? { code: error.code } : {}),
    });
  }

  async #fireDueNow(clientId: string): Promise<void> {
    const fired = await this.#world.fireDue();
    if (fired === null) {
      this.#send(clientId, {
        type: 'world_notice',
        message:
          'Nothing is scheduled, so there is nothing to fire. A world schedules an event when a ' +
          'command calls `ctx.schedule()`.',
      });
      return;
    }
    await this.#pushViews();
    this.#broadcastNotice(
      fired.jumpMs === 0
        ? `Fired what was already due. This world's clock is ${fired.skewMs}ms ahead of yours.`
        : `Moved this world's clock forward ${fired.jumpMs}ms to the moment the next event was ` +
            `due, and fired it. Total skew: ${fired.skewMs}ms. Each handler still ran at its own ` +
            `due time, so this is the state waiting would have produced.`,
    );
  }

  async #wake(clientId: string): Promise<void> {
    const dropped = await this.#world.wake();
    await this.#pushViews();
    this.#send(clientId, {
      type: 'world_notice',
      message:
        `Parked and woken: ${dropped} resident partition(s) dropped, and everything on ` +
        'screen was rebuilt from the store. This is the path a hibernated world takes.',
    });
  }

  async #pushViews(): Promise<void> {
    const watching = this.#watching();
    if (watching.length === 0) {
      this.#broadcastStatus();
      return;
    }
    const players = [...new Set(watching.map(([, seat]) => seat))].map(devWorldPlayer);
    let projections;
    try {
      projections = await this.#world.viewsFor(players);
    } catch (error) {
      for (const [clientId] of watching) {
        this.#send(
          clientId,
          this.#stateFrame(clientId, NO_VIEW, messageOf(error), 'refused', this.#world.revision),
        );
      }
      this.#broadcastStatus();
      return;
    }
    const { seatFor, failed, revision } = projections;
    // Views go out before offers: offer walks are unbounded and sequential, and the view does not depend on them (#244).
    const offering: Array<{ clientId: string; seat: number }> = [];
    for (const [clientId, seat] of watching) {
      const player = devWorldPlayer(seat);
      const refusal = failed[player];
      if (refusal !== undefined) {
        this.#send(clientId, this.#stateFrame(clientId, NO_VIEW, refusal.message, 'refused', revision));
        continue;
      }
      this.#send(
        clientId,
        this.#stateFrame(clientId, seatFor(player), this.#notices(), 'watching', revision),
      );
      offering.push({ clientId, seat });
    }
    this.#broadcastStatus();

    // Sequential, since a walk changes what is resident in the one engine; a turn before each lets closes be noticed (#284).
    for (const { clientId, seat } of offering) {
      await this.#clock.yieldTurn();
      if (this.#isOpen(clientId)) await this.#offer(clientId, seat, revision);
    }
  }

  async #offer(clientId: string, seat: number, revision: number): Promise<void> {
    // A failing offer is a bundle mistake for that seat alone; raising it would refuse the whole audience.
    let actions: readonly WorldActionOffer[] = [];
    let offerRefusal: string | null = null;
    try {
      actions = await this.#world.offersFor(devWorldPlayer(seat));
    } catch (error) {
      offerRefusal = messageOf(error);
    }
    this.#send(clientId, { type: 'world_offers', revision, actions });
    if (offerRefusal !== null) {
      this.#send(clientId, { type: 'world_notice', message: offerRefusal });
    }
  }

  #stateFrame(
    clientId: string,
    held: { readonly view: unknown; readonly placeholders: readonly number[] },
    notice: string | null,
    phase: 'watching' | 'refused',
    revision: number,
  ): Record<string, unknown> {
    return {
      type: 'world_state',
      phase,
      view: held.view,
      placeholders: held.placeholders,
      seat: this.#attached.get(clientId) ?? null,
      revision,
      notice,
      worldName: this.#worldName,
      presence: this.#presence(),
    };
  }

  #notices(): string | null {
    return this.#world.completed
      ? 'This world has reported that it is complete. On the hosting platform this is what settles the season.'
      : null;
  }

  // Narration rides its own frame: state is re-pushed on every change, so a line on it would be re-delivered.
  #narrate(events: readonly RoutedEvent[]): void {
    if (events.length === 0) return;
    for (const [clientId, seat] of this.#watching()) {
      const mine = events.filter((event) => event.seats.includes(seat));
      if (mine.length === 0) continue;
      this.#send(clientId, {
        type: 'world_events',
        // The audience is dropped from the wire: a UI receiving it would learn who else is in the room.
        events: mine.map(({ seats: _audience, ...narration }) => narration),
      });
    }
  }

  committed(): WorldCommitted {
    return this.#store.committed();
  }

  #notice(clientId: string, error: unknown): void {
    this.#send(clientId, { type: 'world_notice', message: messageOf(error) });
  }

  #broadcastNotice(message: string): void {
    for (const [clientId] of this.#watching()) {
      this.#send(clientId, { type: 'world_notice', message });
    }
  }

  #broadcastStatus(): void {
    const pending = this.#store.pendingEvents();
    const status = {
      type: 'world_status',
      seatCount: this.#world.seatCount,
      seats: this.#store.seats(),
      presence: this.#presence(),
      resident: this.#world.residency().map((entry) => entry.name),
      dirty: this.#store.dirtyPartitions(),
      pending: pending.map((event) => ({
        id: event.id,
        due: event.due,
        command: event.action,
        owner: event.owner,
        ...(event.everyMs === undefined ? {} : { everyMs: event.everyMs }),
      })),
      nextDue: this.#world.nextWakeAt(),
      worldNow: this.#world.now(),
      clockSkewMs: this.#world.skewMs,
      storePath: this.#store.path,
      completed: this.#world.completed,
    };
    for (const [clientId] of this.#watching()) this.#send(clientId, status);
  }
}

function changesTheWorld(message: WorldDevRequest): boolean {
  switch (message.type) {
    case 'action':
    case 'fire_due':
    case 'wake':
      return true;
    case 'hello':
    case 'attach':
    case 'pick':
    case 'quote':
      return false;
  }
}
