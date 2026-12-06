/// <reference path="./global.d.ts" />

export { default as GameShell } from './components/GameShell.vue';
export { default as GameHistory } from './components/GameHistory.vue';
export { default as PlayersPanel } from './components/PlayersPanel.vue';
export { default as PlayerToken } from './components/PlayerToken.vue';
export { default as Toast } from './components/Toast.vue';

export { default as AssetImage } from './components/AssetImage.vue';

export {
  BoardMessage,
  FlyingCardsOverlay,
  GameOverlay,
  ZoomPreviewOverlay,
  Button,
  type ButtonVariant,
  type ButtonSize,
  DisabledReasonTooltip,
} from './components/helpers/index.js';

export { vDisabledReason, isDisabled } from './directives/vDisabledReason.js';
export type { DisabledReason } from './directives/vDisabledReason.js';

// 3D dice stay off this barrel: importing them ships three.js (~500 kB), so it must be an explicit boardsmith/ui/dice import.
export {
  DIE_ANIMATION_CONTEXT_KEY,
  createDieAnimationContext,
  type DieAnimationContext,
} from './components/dice/die3d-state.js';

// Direct module path on purpose: the auto-ui barrel pulls in AutoUI's side-effectful CSS import, which survives tree-shaking.
export { default as ActionPanel } from './components/auto-ui/ActionPanel.vue';

export { defineGameUIs, defaultUI, devUI, phoneUI } from './game-uis.js';
export type { GameUIEntry, DefaultGameUIEntry, PhoneGameUIEntry, GameUIRegistry } from './game-uis.js';
export { definePlayerPreferences } from './player-preferences.js';
export type { PlayerPreferences, PlayerPreferenceDeclaration, PlayerToggleDeclaration, PlayerChoiceDeclaration } from './player-preferences.js';
export type { GameViewElement, GameRootView, BoardPlayer } from './types.js';
export { isHiddenPlaceholder } from '../engine/element/hidden-placeholder.js';

export { registerRenderer } from './components/auto-ui/renderer-registry.js';

export {
  resolvePresentation,
  type PresentationEntry,
  type PresentationOverlay,
} from './components/auto-ui/presentation.js';

export {
  useToast,
  type Toast as ToastMessage,
} from './composables/useToast.js';

export {
  useBoardInteraction,
  tryUseBoardInteraction,
  createBoardInteraction,
  provideBoardInteraction,
  BOARD_INTERACTION_KEY,
  anchorAttrs,
  candidateAttrs,
  pickSurfaceAttrs,
  type BoardInteraction,
  type BoardInteractionState,
  type BoardInteractionActions,
  type ElementRef,
  type HighlightableChoice,
  type BoardTarget,
} from './composables/useBoardInteraction.js';
export { selectedAttrs } from './composables/sharedSelection.js';

export {
  useSelectable,
  useSelectableGrid,
} from './composables/useSelectable.js';

export {
  useBoardFocusHandoff,
  focusFirstBoardTarget,
} from './composables/useBoardFocusHandoff.js';

export {
  useTableActionWiring,
  provideTableActionWiring,
  type TableActionWiring,
  type TableActionWiringOptions,
  type TableSeatState,
} from './composables/useTableActionWiring.js';

export {
  useGameContext,
  tryUseGameContext,
  usePlayContext,
  GAME_CONTEXT_KEYS,
  injectPlayerSeat,
  type GameContext,
  type PlayContext,
  type GameContextPlayer,
  type TimeTravelDiff,
} from './composables/useGameContext.js';
export type { BoardBaseProps, TableBoardProps, WorldBoardProps, DisplayedGameState } from './board-props.js';
export type { FormFactor, Orientation } from './composables/useLayoutSize.js';
export type { TurnDeadline } from './composables/useTurnDeadline.js';

export { default as PlayShell, type PlayConnection } from './components/PlayShell.vue';

export {
  useDragDrop,
  type DragProps,
  type DropProps,
  type UseDragDropReturn,
  type DragOptions,
  type DragClasses,
  type DropClasses,
  type DragResult,
  type DropResult,
} from './composables/useDragDrop.js';

export { prefersReducedMotion } from './composables/reducedMotion.js';

export {
  useFocusTrap,
  type FocusTrapOptions,
} from './composables/useFocusTrap.js';

export {
  useFLIP,
  createFLIPSnapshot,
  type FLIPContainer,
  type UseFLIPOptions,
  type UseFLIPReturn,
} from './composables/useFLIP.js';

export {
  useFlyingElements,
  type FlyConfig,
  type FlyOnAppearOptions,
  type FlyingCard,
  type FlyingCardData,
  type UseFlyingElementsOptions,
  type UseFlyingElementsReturn,
  type AutoWatchOptions,
  type AutoWatchContainer,
  type AutoWatchGameElement,
  type CountBasedRoute,
} from './composables/useFlyingElements.js';

export {
  createAnimationEvents,
  useAnimationEvents,
  ANIMATION_EVENTS_KEY,
  type AnimationHandler,
  type AnimationHandlerContext,
  type AnimationHandlerOptions,
  type UseAnimationEventsOptions,
  type AnimationFrame,
  type UseAnimationEventsReturn,
} from './composables/useAnimationEvents.js';

export { useBoardSize } from './composables/useBoardSize.js';

export {
  useAnnouncer,
  createAnnouncer,
  ANNOUNCER_KEY,
  type UseAnnouncerReturn,
} from './composables/useAnnouncer.js';

export { holdGameOverUntil } from './composables/useGameOverReveal.js';
export { useMenuCommands, type MenuCommand } from './composables/menuCommands.js';
export { useHideChrome } from './composables/hideChrome.js';
export { useHandedness } from './composables/handedness.js';
export { useActionHolds } from './composables/actionHolds.js';

export {
  useZoomPreview,
  type CardPreviewData,
  type DiePreviewData,
  type PreviewState,
  type ZoomPreviewReturn,
} from './composables/useZoomPreview.js';

export {
  getPlayerStatElement,
  flyToPlayerStat,
  type CardForAnimation,
  type FlyToStatOptions,
} from './composables/usePlayerStatAnimation.js';

export {
  findElement,
  findElements,
  getElementId,
  findPlayerHand,
  findPlayerElement,
  getPlayerAttribute,
  findAllHands,
  getElementCount,
  isSizeHidden,
  directChildren,
  getCards,
  getFirstCard,
  getElementOwner,
  isMyElement,
  isOpponentElement,
  type FindElementOptions,
} from './composables/useGameViewHelpers.js';

export {
  useGameGrid,
  toAlgebraicNotation,
  fromAlgebraicNotation,
  type GameGridOptions,
  type GameGridReturn,
} from './composables/useGameGrid.js';

export type { HexOrientation } from '../engine/element/hex-grid.js';
export {
  useHexGrid,
  hexToPixel,
  getHexPolygonPoints,
  calculateHexDistance,
  type HexGridOptions,
  type HexPosition,
  type HexBounds,
  type HexGridReturn,
} from './composables/useHexGrid.js';

export {
  getSuitSymbol,
  getSuitColor,
  getRankName,
  getSuitName,
  getCardName,
  getCardPointValue,
  isRedSuit,
  type SuitAbbreviation,
  type RankAbbreviation,
} from './composables/useCardDisplay.js';

export {
  useActionController,
  type EnrichedPickMetadata,
  type EnrichedActionMetadata,
  type PickStepResponse,
  type PickChoicesResult,
  type PickSnapshot,
  type CollectedPick,
  type ControllerActionResult,
  type PickValidationResult,
  type ActionStateSnapshot,
  type UseActionControllerOptions,
  type UseActionControllerReturn,
  type BoardActionController,
  type StartOptions,
  type SubjectChoice,
  type SubjectSelectionBinding,
  type ChoiceWithRefs,
  type EnrichedValidElement,
} from './composables/useActionController.js';

export {
  actionNeedsWizardMode,
  type WizardModeCheck,
} from './composables/actionControllerHelpers.js';

export {
  parseImageInfo,
  isUrlImage,
  isSpriteImage,
  getImageSrc,
  getSpriteStyle,
  type ImageInfo,
  type SpriteData,
} from './utils/image.js';

export {
  lightenColor,
  darkenColor,
  isLightColor,
} from './utils/color.js';

export {
  contrastInk,
  type ContrastInk,
} from './utils/color-contrast.js';

export {
  applyTheme,
  themeCSS,
  SEAT_PALETTE,
  BREAKPOINTS,
} from './theme.js';

export type {
  BaseElementAttributes,
  ElementMatchOptions,
  PlayerRef,
} from './types.js';

export type { ColorChoice } from '../session/index.js';

export type { AnimationEvent } from '../engine/index.js';

export { default as WorldShell } from './world/WorldShell.vue';
export { default as RealtimeShell } from './realtime/RealtimeShell.vue';
export type { RealtimeBoardProps, RealtimeControl } from './realtime/controls.js';
export { useWorld, WORLD_CONTEXT_KEY, type WorldContext } from './world/useWorld.js';
export { useWorldHost, type WorldHost, type WorldHostOptions } from './world/useWorldHost.js';
export { useWorldPlay, type WorldPlay } from './world/useWorldPlay.js';
export {
  WORLD_HOST_SOURCE,
  WORLD_NARRATION_KEPT,
  WORLD_UI_SOURCE,
  type WorldActionOutcome,
  type WorldActionOffer,
  type WorldNarration,
  type WorldPlayer,
  type WorldPhase,
  type WorldHostMessage,
} from './world/worldProtocol.js';
