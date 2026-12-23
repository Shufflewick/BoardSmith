import { describe, expect, it } from 'vitest';
import { createRealtimeControls } from './controls.js';

const controls = () => createRealtimeControls([
  { name: 'up', label: 'Up', keys: ['ArrowUp'] },
  { name: 'paint', label: 'Paint', keys: ['Space'] },
]);

describe('the resolved input state of a real-time page (#1928)', () => {
  it('holds a control while any holder holds it, the newest press first', () => {
    const state = controls();
    state.hold('key:ArrowUp', 'up');
    state.hold('panel', 'paint');
    state.hold('dpad', 'up');
    expect(state.held.value).toEqual(['up', 'paint']);
    state.hold('key:ArrowUp', null);
    expect(state.held.value).toEqual(['up', 'paint']);
    state.hold('dpad', null);
    expect(state.held.value).toEqual(['paint']);
  });

  it('reads a control tapped and let go between two reads once, then not again', () => {
    const state = controls();
    state.hold('panel', 'paint');
    state.hold('panel', null);
    expect(state.held.value).toEqual([]);
    expect(state.read()).toEqual(['paint']);
    expect(state.read()).toEqual([]);
  });

  it('reads a tap made while another control is held ahead of it, since it was pressed later', () => {
    const state = controls();
    state.hold('key:ArrowUp', 'up');
    state.hold('panel', 'paint');
    state.hold('panel', null);
    expect(state.read()).toEqual(['paint', 'up']);
  });

  it('forgets taps not yet read when it lets go of everything', () => {
    const state = controls();
    state.hold('panel', 'paint');
    state.hold('panel', null);
    state.releaseAll();
    expect(state.read()).toEqual([]);
  });

  it('reads what is held on every read', () => {
    const state = controls();
    state.hold('panel', 'up');
    expect(state.read()).toEqual(['up']);
    expect(state.read()).toEqual(['up']);
  });

  it('lets go of what one holder holds, or of everything', () => {
    const state = controls();
    state.hold('key:Space', 'paint');
    state.hold('panel', 'up');
    state.releaseAll('panel');
    expect(state.held.value).toEqual(['paint']);
    state.releaseAll();
    expect(state.held.value).toEqual([]);
  });

  it('holds several controls for one holder together, such as a diagonal on a D-pad (#1944)', () => {
    const state = controls();
    state.hold('dpad', ['up', 'paint']);
    expect(state.held.value).toEqual(['paint', 'up']);
    state.hold('dpad', ['up']);
    expect(state.held.value).toEqual(['up']);
    state.hold('dpad', null);
    expect(state.read()).toEqual(['paint', 'up']);
    expect(() => state.hold('dpad', ['up', 'jump'])).toThrow('There is no real-time control named "jump".');
  });

  it('ranks a control a holder adds as its newest, and keeps a holder\'s place when it only lets go of some (#1944)', () => {
    const state = createRealtimeControls(['up', 'down', 'right'].map((name) => ({ name, label: name, keys: [] })));
    state.hold('dpad', ['right']);
    state.hold('dpad', ['up', 'right']);
    expect(state.held.value).toEqual(['up', 'right']);
    expect(state.read()).toEqual(['up', 'right']);
    state.hold('key:ArrowDown', 'down');
    state.hold('dpad', ['up']);
    expect(state.held.value).toEqual(['down', 'up']);
  });

  it('takes a list a holder changes and holds again (#1944)', () => {
    const state = controls();
    const list = ['up'];
    state.hold('board', list);
    list.push('paint');
    expect(state.held.value).toEqual(['up']);
    state.hold('board', list);
    expect(state.held.value).toEqual(['paint', 'up']);
  });

  it('refuses a control it was not given, naming the ones it has', () => {
    expect(() => controls().hold('panel', 'jump')).toThrow('There is no real-time control named "jump". The controls are: up, paint.');
  });

  it('refuses two controls with one name', () => {
    expect(() => createRealtimeControls([{ name: 'up', label: 'Up', keys: [] }, { name: 'up', label: 'North', keys: [] }]))
      .toThrow('Two real-time controls are named "up". Give each control its own name.');
  });

  it('refuses a Ctrl, Alt or Cmd key, which the browser keeps for its shortcuts (#2182)', () => {
    expect(() => createRealtimeControls([{ name: 'fire', label: 'Fire', keys: ['ControlLeft'] }]))
      .toThrow('The key ControlLeft of "fire" is a Ctrl, Alt or Cmd key, which the page leaves to the browser\'s shortcuts. Give "fire" another key.');
  });

  it('names the control a key holds, and refuses a key given to two controls', () => {
    expect(controls().keyControl('Space')).toBe('paint');
    expect(controls().keyControl('KeyQ')).toBeUndefined();
    expect(() => createRealtimeControls([{ name: 'up', label: 'Up', keys: ['KeyW'] }, { name: 'paint', label: 'Paint', keys: ['KeyW'] }]))
      .toThrow('The key KeyW holds both "up" and "paint". Give each key to one control.');
  });
});
