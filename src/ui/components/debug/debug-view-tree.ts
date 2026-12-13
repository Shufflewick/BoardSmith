export interface GroupedElement {
  id: number;
  className: string;
  name?: string;
  notation?: string;
  attributes: Record<string, unknown>;
  fullObject: Record<string, unknown>;
}

export interface DeckCard {
  id: number;
  name?: string;
  notation?: string;
  className: string;
  fullObject: Record<string, unknown>;
}

export interface DeckInfo {
  id: number;
  name: string;
  className: string;
  cards: DeckCard[];
  fullObject: Record<string, unknown>;
}

export interface CardContainerInfo {
  id: number;
  name: string;
  className: string;
  cardCount: number;
}

type Node = Record<string, unknown>;

function asNode(value: unknown): Node | null {
  return value && typeof value === 'object' ? (value as Node) : null;
}

function childrenOf(obj: Node): unknown[] {
  return Array.isArray(obj.children) ? obj.children : [];
}

function isCardLike(child: unknown): boolean {
  const obj = asNode(child);
  return obj !== null && typeof obj.id === 'number';
}

function walk(root: unknown, visit: (obj: Node) => void): void {
  const obj = asNode(root);
  if (!obj) return;
  visit(obj);
  for (const child of childrenOf(obj)) walk(child, visit);
}

export function groupElementsByClass(view: unknown): Record<string, GroupedElement[]> {
  const groups: Record<string, GroupedElement[]> = {};

  walk(view, (obj) => {
    if (typeof obj.id !== 'number') return;
    const className = (obj.className as string) || 'Unknown';
    const { children: _children, ...objectWithoutChildren } = obj;
    (groups[className] ??= []).push({
      id: obj.id,
      className,
      name: obj.name as string | undefined,
      notation: obj.notation as string | undefined,
      attributes: (obj.attributes as Record<string, unknown>) || {},
      fullObject: objectWithoutChildren,
    });
  });

  return groups;
}

/** Every element of the view, in tree order, that the element picked can move into: all but it and what it holds. */
export function moveTargetsFor(view: unknown, elementId: number): Array<{ id: number; label: string }> {
  const targets: Array<{ id: number; label: string }> = [];
  const visit = (node: unknown): void => {
    const obj = asNode(node);
    if (!obj || obj.id === elementId) return;
    if (typeof obj.id === 'number') {
      targets.push({ id: obj.id, label: `${(obj.name ?? obj.notation ?? obj.className) as string} #${obj.id}` });
    }
    for (const child of childrenOf(obj)) visit(child);
  };
  visit(view);
  return targets;
}

export function discoverDecks(view: unknown): DeckInfo[] {
  const decks: DeckInfo[] = [];

  walk(view, (obj) => {
    const isDeck = asNode(obj.attributes)?.$type === 'deck'
      || (typeof obj.className === 'string' && obj.className.toLowerCase().includes('deck'));
    if (!isDeck || typeof obj.id !== 'number') return;

    const cards: DeckCard[] = [];
    for (const child of childrenOf(obj)) {
      const cardObj = asNode(child);
      if (!cardObj || typeof cardObj.id !== 'number') continue;
      const { children: _cardChildren, ...cardWithoutChildren } = cardObj;
      cards.push({
        id: cardObj.id,
        name: cardObj.name as string | undefined,
        notation: cardObj.notation as string | undefined,
        className: (cardObj.className as string) || 'Unknown',
        fullObject: cardWithoutChildren,
      });
    }

    const { children: _children, ...deckWithoutChildren } = obj;
    decks.push({
      id: obj.id,
      name: (obj.name as string) || `Deck #${obj.id}`,
      className: (obj.className as string) || 'Deck',
      cards,
      fullObject: deckWithoutChildren,
    });
  });

  return decks;
}

export function discoverCardContainers(view: unknown): CardContainerInfo[] {
  const containers: CardContainerInfo[] = [];
  const seenIds = new Set<number>();

  walk(view, (obj) => {
    if (typeof obj.id !== 'number' || seenIds.has(obj.id)) return;
    const children = childrenOf(obj);
    if (children.length === 0 || !children.some(isCardLike)) return;

    seenIds.add(obj.id);
    containers.push({
      id: obj.id,
      name: (obj.name as string) || (obj.className as string) || `Container #${obj.id}`,
      className: (obj.className as string) || 'Unknown',
      cardCount: children.filter(isCardLike).length,
    });
  });

  return containers;
}

export function getElementDisplayName(element: Pick<GroupedElement, 'id' | 'name' | 'notation'>): string {
  return element.notation || element.name || `#${element.id}`;
}

export function cardMatchesSearch(card: DeckCard, query: string): boolean {
  if (!query) return false;
  const lowerQuery = query.toLowerCase();
  return !!(
    card.name?.toLowerCase().includes(lowerQuery)
    || card.notation?.toLowerCase().includes(lowerQuery)
    || card.className.toLowerCase().includes(lowerQuery)
    || String(card.id).includes(lowerQuery)
  );
}

export function filterElementGroups(
  groups: Record<string, GroupedElement[]>,
  query: string,
): Record<string, GroupedElement[]> {
  if (!query) return groups;

  const lowerQuery = query.toLowerCase();
  const filtered: Record<string, GroupedElement[]> = {};

  for (const [className, elements] of Object.entries(groups)) {
    const matching = elements.filter(el =>
      className.toLowerCase().includes(lowerQuery)
      || el.name?.toLowerCase().includes(lowerQuery)
      || el.notation?.toLowerCase().includes(lowerQuery)
      || String(el.id).includes(lowerQuery)
    );
    if (matching.length > 0) filtered[className] = matching;
  }

  return filtered;
}

export function filterDecks(decks: DeckInfo[], query: string): DeckInfo[] {
  if (!query) return decks;

  const lowerQuery = query.toLowerCase();
  return decks.filter(deck =>
    deck.name.toLowerCase().includes(lowerQuery)
    || deck.className.toLowerCase().includes(lowerQuery)
    || String(deck.id).includes(lowerQuery)
    || deck.cards.some(card => cardMatchesSearch(card, query))
  );
}

export function decksExpandedBySearch(decks: DeckInfo[], query: string): Set<number> {
  const expanded = new Set<number>();
  if (!query) return expanded;
  for (const deck of decks) {
    if (deck.cards.some(card => cardMatchesSearch(card, query))) expanded.add(deck.id);
  }
  return expanded;
}
