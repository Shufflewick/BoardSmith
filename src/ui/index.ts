/// <reference path="./global.d.ts" />
export { defineUi, type GameUi, type RealtimeUi, type TableUi } from './define-ui.js';
export type { RealtimeBoardProps, RealtimeControl } from './realtime/controls.js';
export { default as PlayerToken } from './components/PlayerToken.vue';

export { definePlayerPreferences } from './player-preferences.js';
export type { PlayerPreferences, PlayerPreferenceDeclaration, PlayerToggleDeclaration, PlayerChoiceDeclaration } from './player-preferences.js';

export { useToast, type Toast as ToastMessage } from './composables/useToast.js';
export { prefersReducedMotion } from './composables/reducedMotion.js';
export { useMenuCommands, type MenuCommand } from './composables/menuCommands.js';
export { useHideChrome } from './composables/hideChrome.js';
export { useHandedness } from './composables/handedness.js';

export { contrastInk, type ContrastInk } from './utils/color-contrast.js';
export { applyTheme, themeCSS, SEAT_PALETTE, BREAKPOINTS } from './theme.js';
