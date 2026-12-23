import { shallowRef, type Ref } from 'vue';
import type { RealtimeView } from '../../realtime/index.js';

/** One control a real-time game's player has, which the Action Panel shows as a press-and-hold button. */
export interface RealtimeControl {
  /** What the game's `input` and board read it as, such as `'up'`. */
  readonly name: string;
  /** The words on its Action Panel button. */
  readonly label: string;
  /** The keys that hold it, as `KeyboardEvent.code` names them (`'ArrowUp'`, `'KeyW'`, `'Space'`); not Ctrl, Alt or Cmd. */
  readonly keys: readonly string[];
}

/** What RealtimeShell gives the game's board component. */
export interface RealtimeBoardProps<State> {
  /** The match to draw. */
  readonly view: RealtimeView<State>;
  /** The controls held now, the most recently pressed first, for any control the board highlights. */
  readonly held: readonly string[];
  /**
   * Hold a control from one of the board's own controls, such as a touch D-pad: `holder` names that control, and a
   * null `control` lets go. A list holds its controls together, such as a D-pad's diagonal `['up', 'right']`. Names
   * starting `key:` and `panel:` are the shell's own. Keys, the Action Panel and the board all hold through this one
   * input state.
   */
  hold(holder: string, control: string | readonly string[] | null): void;
}

// The one input state keys, panel buttons and touch controls all hold through, so the panel, board and input agree.
export interface RealtimeControls {
  readonly held: Readonly<Ref<readonly string[]>>;
  hold(holder: string, control: string | readonly string[] | null): void;
  releaseAll(holder?: string): void;
  keyControl(code: string): string | undefined;
  read(): readonly string[];
}

// A key pressed with Ctrl, Alt or Cmd down is the browser's shortcut, never a control, so one of these could never hold.
const SHORTCUT_MODIFIERS = new Set(['ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight']);

export function createRealtimeControls(controls: readonly RealtimeControl[]): RealtimeControls {
  const names = new Set<string>();
  const keys = new Map<string, string>();
  for (const { name, keys: codes } of controls) {
    if (names.has(name)) throw new Error(`Two real-time controls are named "${name}". Give each control its own name.`);
    names.add(name);
    for (const code of codes) {
      if (SHORTCUT_MODIFIERS.has(code)) {
        throw new Error(`The key ${code} of "${name}" is a Ctrl, Alt or Cmd key, which the page leaves to the browser's shortcuts. Give "${name}" another key.`);
      }
      const other = keys.get(code);
      if (other !== undefined) throw new Error(`The key ${code} holds both "${other}" and "${name}". Give each key to one control.`);
      keys.set(code, name);
    }
  }

  // Each holder's controls, oldest press first, since a Map keeps the order its keys were set in.
  const holds = new Map<string, readonly string[]>();
  let pressed: string[] = [];
  const held = shallowRef<readonly string[]>([]);
  const newestFirst = (list: Iterable<string>) => [...new Set([...list].reverse())];
  const update = () => {
    held.value = newestFirst([...holds.values()].flat());
  };

  const known = (control: string | readonly string[] | null): readonly string[] => {
    const list = control === null ? [] : [control].flat();
    const unknown = list.find((name) => !names.has(name));
    if (unknown !== undefined) {
      throw new Error(`There is no real-time control named "${unknown}". The controls are: ${[...names].join(', ')}.`);
    }
    return list;
  };

  return {
    held,
    hold(holder, control) {
      const now = known(control);
      const before = holds.get(holder) ?? [];
      const kept = before.filter((name) => now.includes(name));
      const added = now.filter((name) => !before.includes(name));
      if (added.length === 0 && kept.length === before.length) return;
      // Only a new press moves the holder to the end of the Map, which is newest.
      if (now.length === 0 || added.length > 0) holds.delete(holder);
      if (now.length > 0) holds.set(holder, [...kept, ...added]);
      pressed.push(...added);
      update();
    },
    releaseAll(holder) {
      if (holder === undefined) {
        holds.clear();
        pressed = [];
      } else holds.delete(holder);
      update();
    },
    keyControl: (code) => keys.get(code),
    read() {
      // Every press since the last read is newer than the holds from before it, which keep their own order.
      const active = newestFirst([...[...holds.values()].flat(), ...pressed]);
      pressed = [];
      return active;
    },
  };
}
