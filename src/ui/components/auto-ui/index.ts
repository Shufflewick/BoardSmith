// Default export so a registry loader can take this module; without it the loader gets a namespace with no default.
export { default } from './AutoUI.vue';
export { default as AutoUI } from './AutoUI.vue';
export { default as AutoRenderer } from './AutoRenderer.vue';
export { default as ActionPanel } from './ActionPanel.vue';
export { registerRenderer, resolveRenderer } from './renderer-registry.js';

export type { GameViewElement, BoardPlayer } from '../../types.js';
export type { EnrichedPickMetadata, EnrichedActionMetadata } from '../../composables/useActionControllerTypes.js';
