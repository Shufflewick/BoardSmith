// sidewaysScrolls runs in the page, so it must be self-contained: no imports, nothing from outside its body.

export interface PhoneViewport {
  readonly width: number;
  readonly height: number;
  readonly held: 'portrait' | 'landscape';
}

export const PHONE_VIEWPORTS: readonly PhoneViewport[] = [
  { width: 390, height: 844, held: 'portrait' },
  { width: 844, height: 390, held: 'landscape' },
];

export interface SidewaysScroll {
  readonly what: string;
  readonly where: string;
  readonly content: number;
  readonly box: number;
}

export function sidewaysScrolls(): SidewaysScroll[] {
  const scrolls = (overflow: string) => overflow === 'auto' || overflow === 'scroll';
  const name = (element: Element): string => {
    const id = element.getAttribute('data-testid');
    if (id !== null) return `[data-testid="${id}"]`;
    const own = element.tagName.toLowerCase() + (element.id === '' ? '' : `#${element.id}`) + [...element.classList].map((c) => `.${c}`).join('');
    const around = element.parentElement?.closest('[data-testid]');
    return around ? `${name(around)} ${own}` : own;
  };
  const place = (element: Element): string => {
    const id = element.getAttribute('data-testid');
    const parent = element.parentElement;
    if (id !== null) return `[data-testid="${id}"]`;
    if (parent === null) return element.tagName.toLowerCase();
    return `${place(parent)}>${[...parent.children].indexOf(element)}`;
  };
  const panned = [...document.querySelectorAll('[data-bs-scrolls="x"]')];
  const meantToPan = (box: Element) =>
    box.getAttribute('data-bs-scrolls') === 'x' || panned.some((wide) => wide !== box && box.contains(wide) && wide.getBoundingClientRect().width > box.clientWidth);
  // Widths round to whole pixels, so content a fraction of a pixel inside its box can read 1px over.
  const scrollsSideways = (box: Element, overflow: string) => scrolls(overflow) && box.scrollWidth > box.clientWidth + 1 && !meantToPan(box);
  const root = document.documentElement;
  const rootOverflow = getComputedStyle(root).overflowX;
  const pageOverflow = rootOverflow === 'visible' ? getComputedStyle(document.body).overflowX : rootOverflow;
  const page = scrollsSideways(root, pageOverflow === 'visible' ? 'auto' : pageOverflow) ? [{ what: "the game's page", where: 'page', content: root.scrollWidth, box: root.clientWidth }] : [];
  const boxes = rootOverflow === 'visible' ? [...document.body.querySelectorAll('*')] : [document.body, ...document.body.querySelectorAll('*')];
  return [
    ...page,
    ...boxes
      .filter((box) => scrollsSideways(box, getComputedStyle(box).overflowX))
      .map((box) => ({ what: name(box), where: place(box), content: box.scrollWidth, box: box.clientWidth })),
  ];
}

export function sidewaysKey(phone: PhoneViewport, scroll: SidewaysScroll): string {
  return `${phone.width}x${phone.height} ${scroll.where}`;
}

export function sidewaysProblem(phone: PhoneViewport, scroll: SidewaysScroll, where: string): string {
  return (
    `On a phone at ${phone.width}x${phone.height} (${phone.held}, touch), ${scroll.what} scrolls sideways: its content is ` +
    `${scroll.content}px wide in a box ${scroll.box}px wide, first seen ${where}. Make it fit that width (a fixed \`width\` or ` +
    '`min-width` inside it is the usual cause), or, for content meant to pan sideways such as a large map, mark it `data-bs-scrolls="x"`.'
  );
}
