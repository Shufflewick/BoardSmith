// Only this module may reference ./Die3D.vue; importing the SFC elsewhere puts three.js back in the eager graph.

import { defineAsyncComponent } from 'vue';
import { setDiePreviewComponent } from './die-preview-registry.js';

export const Die3D = defineAsyncComponent(() => import('./Die3D.vue'));

// Registering the async wrapper, not the SFC, keeps the three.js chunk split intact.
setDiePreviewComponent(Die3D);

export { getDiePreviewComponent } from './die-preview-registry.js';

export { dieAriaLabel } from './die-label.js';
