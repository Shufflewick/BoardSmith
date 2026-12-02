// Imports nothing so the lint rule can read it; 'fixed' is also checked at construction, 'engine-set' only by lint.
export const ENGINE_OWNED_GAME_FIELDS = {
  game: 'fixed',
  _ctx: 'fixed',
  _t: 'fixed',
  _visibility: 'engine-set',
  _redactedAttributes: 'engine-set',
  _viewChildCount: 'engine-set',
  _zoneVisibility: 'engine-set',

  pile: 'fixed',
  phase: 'engine-set',
  random: 'fixed',
  messages: 'engine-set',
  settings: 'fixed',
  tutorialProgress: 'fixed',
  tutorialDefinition: 'engine-set',
  _actions: 'fixed',
  _actionExecutor: 'fixed',
  _flowDefinition: 'engine-set',
  _flowEngine: 'engine-set',
  _hostNow: 'engine-set',
  _reofferAt: 'engine-set',
  _debugRegistry: 'fixed',
  _persistentMaps: 'fixed',
  _animationEvents: 'engine-set',
  _animationEventSeq: 'engine-set',
  _animationSeqBySeat: 'engine-set',
  _messagesEvicted: 'engine-set',
  _messagesEvictedPublic: 'engine-set',
  _messagesEvictedTo: 'engine-set',
  _messagesShownFrom: 'engine-set',
  _constructorOptions: 'fixed',
  _initError: 'engine-set',
} as const satisfies Record<string, 'fixed' | 'engine-set'>;

export function isEngineOwnedGameField(name: string): boolean {
  return Object.hasOwn(ENGINE_OWNED_GAME_FIELDS, name);
}

export function describeEngineFieldShadow(owner: string, field: string): string {
  const bare = field.replace(/^_+/, '');
  const suggestion = `my${bare.charAt(0).toUpperCase()}${bare.slice(1)}`;
  return (
    `${owner} uses the name "${field}", which the BoardSmith engine already uses for its own ` +
    `field on every Game. The engine sets that field and rebuilds it on every save, restore, ` +
    `undo and bot search, so your game's "${field}" would be silently replaced by the engine's. ` +
    `Rename yours to something that says what it holds (for example "${suggestion}") and update ` +
    `every use of it.`
  );
}
