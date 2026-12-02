// Built-ins hold priorities 1 to 10; a game's own renderer registers at 100 or more to win.

import { registerRenderer } from './renderer-registry.js';
import { SPACE_TYPES } from '../../../engine/element/engine-attributes.js';
import CardRenderer from './renderers/CardRenderer.vue';
import HandRenderer from './renderers/HandRenderer.vue';
import DeckRenderer from './renderers/DeckRenderer.vue';
import DieRenderer from './renderers/DieRenderer.vue';
import GridBoardRenderer from './renderers/GridBoardRenderer.vue';
import HexBoardRenderer from './renderers/HexBoardRenderer.vue';
import PieceRenderer from './renderers/PieceRenderer.vue';
import SpaceRenderer from './renderers/SpaceRenderer.vue';

registerRenderer({
  test: (element) => (element.attributes?.$type === 'card' ? 10 : -1),
  component: CardRenderer,
});

registerRenderer({
  test: (element) => (element.attributes?.$type === 'hand' ? 9 : -1),
  component: HandRenderer,
});

registerRenderer({
  test: (element) => (element.attributes?.$type === 'deck' ? 8 : -1),
  component: DeckRenderer,
});

registerRenderer({
  test: (element) => (element.attributes?.$type === 'die' ? 7 : -1),
  component: DieRenderer,
});

registerRenderer({
  test: (element) => (element.attributes?.$layout === 'grid' ? 6 : -1),
  component: GridBoardRenderer,
});

registerRenderer({
  test: (element) => (element.attributes?.$layout === 'hex-grid' ? 5 : -1),
  component: HexBoardRenderer,
});

registerRenderer({
  test: (element) => {
    // Skip a card, a die or any Space: an empty Space is still a space (#1667).
    const t = element.attributes?.$type as string;
    if (t === 'card' || t === 'die' || SPACE_TYPES.has(t)) return -1;
    const l = element.attributes?.$layout as string | undefined;
    if (l === 'grid' || l === 'hex-grid') return -1;
    if (!element.children?.length) return 2;
    return -1;
  },
  component: PieceRenderer,
});

registerRenderer({
  test: () => 1,
  component: SpaceRenderer,
});
