import { createApp, h } from 'vue';
import type { RealtimeGame } from '../../realtime/index.js';
import type { InputValue } from '../../realtime/protocol.js';
import { definedUi, type RealtimeUi, type UiModule } from '../define-ui.js';
import RealtimeShell from './RealtimeShell.vue';

/** Mount a real-time game's page: what its src/ui/index.ts defines, in BoardSmith's shell. */
export function mountRealtime<State, Input extends InputValue>(
  target: string | Element,
  { game, displayName, ui }: { readonly game: RealtimeGame<State, Input>; readonly displayName: string; readonly ui: UiModule },
): void {
  const defined = definedUi(ui) as RealtimeUi<State, Input>;
  createApp(() => h(RealtimeShell<State, Input>, { game, displayName, ui: defined })).mount(target);
}
