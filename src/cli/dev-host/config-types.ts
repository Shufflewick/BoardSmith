import type { GamePreset } from '../../session/types.js';

export interface DevOptionDef {
  id: string;
  type: string;
  label?: string;
  default?: unknown;
  choices?: Array<{ value: string; label: string }>;
  min?: number;
  max?: number;
  step?: number;
  designerOnly?: true;
  [key: string]: unknown;
}

export interface DevHostConfig {
  displayName: string;
  minPlayers: number;
  maxPlayers: number;
  playerCount: number;
  botSeats: number[];
  botLevel: string;
  gameOptions: DevOptionDef[];
  playerOptions: DevOptionDef[];
  presets: readonly GamePreset[];
  colorPalette: Array<{ value: string; label: string }>;
  gameUrl: string;
  startLobby?: boolean;
  // Sent in the init postMessage so gating applies before the first broadcast; state.teachingDisabled is authoritative after.
  teachingDisabled?: boolean;
  /** Stable per-game id for browser storage (e.g. Turn 1 tip dismissal). */
  gameId?: string;
  /** Optional single-sentence Turn 1 onboarding tip (#2024). */
  firstTurnTip?: string;
}
