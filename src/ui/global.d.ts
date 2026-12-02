declare const __BOARDSMITH_DEV__: boolean | undefined;
declare const __API_URL__: string | undefined;

interface BoardsmithDevtools {
  getState(seat?: number): unknown | null;
  getAvailableActions(seat?: number): string[];
  getActionMetadata(seat?: number): Record<string, unknown> | undefined;
  getBoardInteractionState(): { activeAction: string | null; currentSelectionStep: number; validElements: number[] } | null;
  getFlowDebugInfo(seat?: number): unknown | null;
  getPendingAction(seat?: number): unknown | null;
}

interface Window {
  __BOARDSMITH_DEVTOOLS?: BoardsmithDevtools;
}

interface BoardsmithActionResolvedDetail {
  action: string;
  success: boolean;
  seat: number;
  error?: string;
}

// No declare module '*.vue' here: this ambient file leaks into every game, erasing prop checks and pinning games to our vue.

declare module '*.mp3' {
  const src: string;
  export default src;
}

declare module '*.wav' {
  const src: string;
  export default src;
}

declare module '*.ogg' {
  const src: string;
  export default src;
}
