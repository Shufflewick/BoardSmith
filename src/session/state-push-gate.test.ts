import { describe, it, expect } from 'vitest';
import { StatePushGate } from './state-push-gate.js';
import { applyViewPatch, stampRev, type ViewPatch } from './view-patch.js';

interface Frame {
  view: { rev?: string; state: { board: string; animationEvents?: Array<{ id: number; type: string }>; lastAnimationEventId?: number; view?: { animationEvents?: Array<{ id: number }> } } };
  serverNow: number;
}

const gate = () => new StatePushGate<string, Frame>({ perPushFields: ['serverNow'] });

function frame(board: string, serverNow: number, events: number[] = []): Frame {
  const animationEvents = events.map((id) => ({ id, type: 'e' }));
  return {
    view: {
      state: {
        board,
        view: events.length > 0 ? { animationEvents } : {},
        ...(events.length > 0 ? { animationEvents, lastAnimationEventId: events.at(-1) } : {}),
      },
    },
    serverNow,
  };
}

describe('StatePushGate', () => {
  it('pushes the first frame a recipient is offered', () => {
    expect(gate().toPush('a', frame('x', 1))).toBeDefined();
  });

  it('holds back a frame identical to the last one pushed, even with a new send time', () => {
    const g = gate();
    g.toPush('a', frame('x', 1));
    expect(g.toPush('a', frame('x', 2))).toBeUndefined();
  });

  it('pushes a frame that differs', () => {
    const g = gate();
    g.toPush('a', frame('x', 1));
    expect(g.toPush('a', frame('y', 2))).toBeDefined();
    expect(g.toPush('a', frame('y', 3))).toBeUndefined();
  });

  it('keeps each recipient apart', () => {
    const g = gate();
    g.toPush('a', frame('x', 1));
    expect(g.toPush('b', frame('x', 1))).toBeDefined();
  });

  it('does not count a drained animation buffer as a change', () => {
    const g = gate();
    g.toPush('a', frame('x', 1, [4, 5]));
    expect(g.toPush('a', frame('x', 2))).toBeUndefined();
    expect(g.toPush('a', frame('x', 3, [4, 5]))).toBeUndefined();
  });

  it('pushes an animation event the recipient has not been sent, even on an unchanged board', () => {
    const g = gate();
    g.toPush('a', frame('x', 1, [4]));
    expect(g.toPush('a', frame('x', 2, [6]))).toBeDefined();
    expect(g.toPush('a', frame('x', 3, [6]))).toBeUndefined();
  });

  it('a frame sent outside the push path (a connect, a reconnect) counts as sent', () => {
    const g = gate();
    g.recordSent('a', frame('x', 1));
    expect(g.toPush('a', frame('x', 2))).toBeUndefined();
  });

  it('a recipient it forgets is pushed in full again, as a new connection must be', () => {
    const g = gate();
    g.toPush('a', frame('x', 1));
    g.forget('a');
    expect(g.toPush('a', frame('x', 2))).toBeDefined();
  });

  it('a frame with no player state is compared whole', () => {
    const g = new StatePushGate<string, { view: undefined; n: number }>();
    g.toPush('a', { view: undefined, n: 1 });
    expect(g.toPush('a', { view: undefined, n: 1 })).toBeUndefined();
    expect(g.toPush('a', { view: undefined, n: 2 })).toBeDefined();
  });
});

describe('StatePushGate pushes what changed', () => {
  const stamped = (board: string, serverNow = 1): Frame => ({ view: stampRev({ state: { board } }), serverNow });

  it('pushes the first frame whole', () => {
    const first = stamped('x');
    expect(gate().toPush('a', first)).toEqual(first);
  });

  it('pushes a patch against the view it last sent, which rebuilds the new view', () => {
    const g = gate();
    const first = stamped('x');
    g.toPush('a', first);
    const next = stamped('y', 2);
    const push = g.toPush('a', next);
    expect(push).toEqual({ serverNow: 2, patch: { base: first.view.rev, ops: expect.any(Array) } });
    expect(applyViewPatch(first.view, (push as { patch: ViewPatch }).patch)).toEqual(next.view);
  });

  it('counts from a frame sent outside the push path', () => {
    const g = gate();
    const first = stamped('x');
    g.recordSent('a', first);
    expect(g.toPush('a', stamped('y'))).toMatchObject({ patch: { base: first.view.rev } });
  });

  it('pushes a view without a rev whole, since a page could not tell what a patch of it was made against', () => {
    const g = gate();
    g.toPush('a', frame('x', 1));
    expect(g.toPush('a', frame('y', 2))).toEqual(frame('y', 2));
  });

  it('a patch applies to the view the gate held back as well as to the one it last sent (#1616 review F2)', () => {
    const g = gate();
    const withEvents = (board: string, events: number[]): Frame => ({ view: stampRev(frame(board, 1, events).view), serverNow: 1 });
    const v1 = withEvents('x', [4]);
    g.toPush('a', v1);
    const v2 = withEvents('x', []);
    expect(g.toPush('a', v2)).toBeUndefined();
    const v3 = withEvents('y', [6]);
    const { patch } = g.toPush('a', v3) as { patch: ViewPatch };
    expect(applyViewPatch(v1.view, patch)).toStrictEqual(v3.view);
    expect(applyViewPatch(v2.view, patch)).toStrictEqual(v3.view);
  });

  it('holds back a stamped view whose content matches a view recorded without a rev, as a restore may hold', () => {
    const g = gate();
    g.recordSent('a', frame('x', 1, [3]));
    expect(g.toPush('a', { view: stampRev(frame('x', 2, [3]).view), serverNow: 2 })).toBeUndefined();
  });

  it('serializes a stamped view once per push: stamping it, never again to compare it', () => {
    let serialized = 0;
    const board = (name: string) => ({ toJSON: () => (serialized++, name) });
    const g = gate();
    const push = (name: string): void => {
      g.toPush('a', { view: stampRev({ state: { board: board(name) } }), serverNow: 1 } as unknown as Frame);
    };
    push('x');
    push('x');
    push('y');
    expect(serialized).toBe(3);
  });
});
