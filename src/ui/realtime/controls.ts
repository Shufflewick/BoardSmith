import { shallowRef, type Ref } from 'vue';
import type { RealtimeView } from '../../realtime/index.js';

/** One control a real-time game's player has, which the Action Panel shows as a press-and-hold button. */
export interface RealtimeControl {
  /** What the game's `input` and board read it as, such as `'up'`. */
  readonly name: string;
  /** The words on its Action Panel button. */
  readonly label: string;
  /** The keys that hold it, as `KeyboardEvent.code` names them (`'ArrowUp'`, `'KeyW'`, `'Space'`). */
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
   * null `control` lets go. Names starting `key:` and `panel:` are the shell's own. Keys, the Action Panel and the
   * board all hold through this one input state.
   */
  hold(holder: string, control: string | null): void;
}

// The one input state keys, panel buttons and touch controls all hold through, so the panel, board and input agree.
export interface RealtimeControls {
  readonly held: Readonly<Ref<readonly string[]>>;
  hold(holder: string, control: string | null): void;
  releaseAll(holder?: string): void;
  keyControl(code: string): string | undefined;
  read(): readonly string[];
}

export function createRealtimeControls(controls: readonly RealtimeControl[]): RealtimeControls {
  const names = new Set<string>();
  const keys = new Map<string, string>();
  for (const { name, keys: codes } of controls) {
    if (names.has(name)) throw new Error(`Two real-time controls are named "${name}". Give each control its own name.`);
    names.add(name);
    for (const code of codes) {
      const other = keys.get(code);
      if (other !== undefined) throw new Error(`The key ${code} holds both "${other}" and "${name}". Give each key to one control.`);
      keys.set(code, name);
    }
  }

  // Each holder's control, oldest press first, since a Map keeps the order its keys were set in.
  const holds = new Map<string, string>();
  let pressed: string[] = [];
  const held = shallowRef<readonly string[]>([]);
  const newestFirst = (list: Iterable<string>) => [...new Set([...list].reverse())];
  const update = () => {
    held.value = newestFirst(holds.values());
  };

  return {
    held,
    hold(holder, control) {
      if (control !== null && !names.has(control)) {
        throw new Error(`There is no real-time control named "${control}". The controls are: ${[...names].join(', ')}.`);
      }
      if ((holds.get(holder) ?? null) === control) return;
      holds.delete(holder);
      if (control !== null) {
        holds.set(holder, control);
        pressed.push(control);
      }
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
      const active = newestFirst([...holds.values(), ...pressed]);
      pressed = [];
      return active;
    },
  };
}
