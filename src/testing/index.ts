export {
  TestGame,
  createTestGame,
  ActionExecutionError,
  type TestGameOptions,
} from './test-game.js';

export { presetStartOptions } from '#testing/project-game-options';

// Lives here, not in boardsmith/session, because it reads the project's boardsmith.json (#701).
export { createHeadlessSession, type HeadlessSession, type HeadlessGameOptions } from './headless-session.js';

export {
  simulateRandomGames,
  replayRandomGame,
  type SimulateRandomGamesOptions,
  type ReplayRandomGameOptions,
  type SimulationResults,
} from './random-simulation.js';
export type { SingleGameResult, IsResting } from '../sim/play-game.js';
export type { SelectionChoicesObservation } from '../sim/policies.js';

export {
  assertActionAvailable,
  assertActionFails,
  assertActionNotAvailable,
  assertHidden,
  assertVisible,
} from './assertions.js';

export { isElementVisible } from './visibility.js';

export {
  diffPlayerViews,
  type DiffableView,
  type ViewDiffResult,
} from './view-diff.js';

export {
  TestWorld,
  createTestWorld,
  TEST_WORLD_EPOCH,
  type TestWorldOptions,
  type WorldSeatView,
} from './test-world.js';

export {
  renderAsSeat,
  tableShellContext,
  worldShellContext,
  assertNoHiddenInfoLeak,
  preloadSeatRenderer,
  type HiddenInfoSubject,
  type SeatProjection,
  type HiddenInfoGameView,
  type HiddenInfoLeakAllowPredicate,
  type AssertNoHiddenInfoLeakOptions,
  type RenderAsSeatOptions,
  type ShellContext,
  type ShellContextOptions,
} from './dom-leak.js';

export { watchLiveRegion } from './live-region.js';

export {
  toDebugString,
  traceAction,
  logAvailableActions,
  diffSnapshots,
  type DebugStringOptions,
  type ActionTraceResult,
  type ActionTraceDetail,
} from './debug.js';

export {
  simulateTutorial,
  type TutorialScenarioMove,
  type SimulateTutorialOptions,
  type SimulateTutorialResult,
} from './simulate-tutorial.js';

export { assertTutorialCompletes } from './tutorial-assertions.js';

export { ActionBuilder } from './action-builder.js';

// The asset-reachability gate is not re-exported: it drags node:fs types into every game's tests; it lives at boardsmith/asset-scan.

export {
  enableAnimationTestMode,
  disableAnimationTestMode,
  getAnimationTrace,
  clearAnimationTrace,
  type AnimationTrace,
} from '../ui/composables/useAnimationTestMode.js';

export { assertStateBudget, projectSnapshotSize } from './state-size.js';
export { measureSnapshotSize, type SnapshotSizeMeasurement } from '../engine/utils/snapshot-size.js';
