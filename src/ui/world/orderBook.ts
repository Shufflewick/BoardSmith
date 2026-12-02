/** One order this page has sent and not yet heard an authoritative answer to. */
export interface PendingOrder {
  readonly id: string;
  /** The seat that sent it. The host keeps receipts per player, so only this
   *  seat may ask about it again (#889). */
  readonly seat: number;
  /** When this page minted it. The host reads it to tell an order that never
   *  committed from one whose receipt has been swept. */
  readonly at: number;
  readonly action: string;
  readonly args: Readonly<Record<string, unknown>>;
}

export interface OrderStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

interface OrderBookOptions {
  key?: string;
  storage?: OrderStorage | null;
  now?: () => number;
  mintId?: () => string;
}

export interface OrderBook {
  /** Whether this book survives a reload. False when the browser refused
   *  storage, and the shell says so rather than promising recovery it cannot
   *  do. */
  readonly durable: boolean;
  /** Mint and write down an order for a seat, before its command is sent. */
  open(seat: number, action: string, args: Record<string, unknown>): PendingOrder;
  /** Strike one out: its fate is known. */
  settle(id: string): void;
  /** Every order of this seat's whose fate is still unknown, oldest first. */
  pending(seat: number): readonly PendingOrder[];
}

// Scoped by path: one origin serves many worlds, and a shared key would re-send an order into a world with no receipt for it.
const ORDER_BOOK_KEY = 'boardsmith.world.orders';

export function orderBookKey(path: string): string {
  return `${ORDER_BOOK_KEY}:${path}`;
}

export const ORDERS_KEPT = 32;

export function createOrderBook(options: OrderBookOptions = {}): OrderBook {
  const key = options.key ?? orderBookKey(currentPath());
  const now = options.now ?? (() => Date.now());
  const mintId = options.mintId ?? defaultMintId;
  const storage = usable(options.storage === undefined ? browserStorage() : options.storage, key);

  // With storage, every call re-reads it, because another tab on this world writes the same key (#889).
  let unstored: PendingOrder[] = [];

  function read(): PendingOrder[] {
    if (storage === null) return unstored;
    try {
      const raw = storage.getItem(key);
      if (raw === null) return [];
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(isPendingOrder);
    } catch {
      return [];
    }
  }

  function write(orders: PendingOrder[]): void {
    if (storage === null) {
      unstored = orders;
      return;
    }
    try {
      storage.setItem(key, JSON.stringify(orders));
    } catch {
      // Same reasoning as `read`, and `durable` already says this may happen.
    }
  }

  return {
    durable: storage !== null,

    open(seat, action, args) {
      const order: PendingOrder = {
        id: mintId(),
        seat,
        at: now(),
        action,
        args: JSON.parse(JSON.stringify(args ?? {})) as Record<string, unknown>,
      };
      write([...read(), order].slice(-ORDERS_KEPT));
      return order;
    },

    settle(id) {
      const orders = read();
      const kept = orders.filter((order) => order.id !== id);
      if (kept.length !== orders.length) write(kept);
    },

    pending(seat) {
      return read().filter((order) => order.seat === seat);
    },
  };
}

function isPendingOrder(value: unknown): value is PendingOrder {
  if (typeof value !== 'object' || value === null) return false;
  const order = value as Partial<PendingOrder>;
  return (
    typeof order.id === 'string' &&
    order.id.length > 0 &&
    Number.isInteger(order.seat) &&
    Number.isFinite(order.at) &&
    typeof order.action === 'string' &&
    typeof order.args === 'object' &&
    order.args !== null
  );
}

// Probed by using it: a browser with site data blocked hands out a localStorage that throws on every call.
function usable(storage: OrderStorage | null, key: string): OrderStorage | null {
  if (storage === null) return null;
  try {
    const probe = `${key}:probe`;
    storage.setItem(probe, '1');
    storage.removeItem(probe);
    storage.getItem(key);
    return storage;
  } catch {
    return null;
  }
}

function browserStorage(): OrderStorage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

function currentPath(): string {
  try {
    return typeof location === 'undefined' ? '' : location.pathname;
  } catch {
    return '';
  }
}

function defaultMintId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `order-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
