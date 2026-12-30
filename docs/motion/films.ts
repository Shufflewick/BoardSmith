import { readdirSync, readFileSync } from 'node:fs';
import { createContext, runInContext, type Context } from 'node:vm';

interface Film {
  readonly name: string;
  readonly title: string;
  readonly words: string;
}

type Size = readonly [width: number, height: number];

// What a film hands the stage: its size in each shape, and how to draw and tell it.
interface Script {
  readonly sizes: { readonly wide: Size; readonly narrow: Size };
  draw(stage: Record<string, unknown>): void;
}

interface Stage {
  readonly NARROW_BELOW: number;
  readonly MARGIN: number;
  film: (figure: unknown, script: Script) => void;
}

const here = (name: string): URL => new URL(name, import.meta.url);
const read = (name: string): string => readFileSync(here(name), 'utf8');

// A film's title and story stand on the page it belongs to, right under its name, so that whoever reads the page without the film still has them.
export const PLACE = /^<!-- motion: ([a-z-]+) -->\n> \*\*([^\n&<>*]+)\.\*\* ([^\n&<>*`]+)$/gm;

// The pages the site publishes.
function pages(): readonly string[] {
  return ['../../src/site/home.html', ...readdirSync(here('..'), { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.md')).sort().map((file) => `../${file.replaceAll('\\', '/')}`)];
}

function readFilms(): readonly Film[] {
  const films = pages().flatMap((page) => [...read(page).matchAll(PLACE)].map(([, name, title, words]) => ({ name: name!, title: title!, words: words! })));
  const told = new Set(films.map(({ name }) => name));
  for (const file of readdirSync(here('.'))) {
    const name = file.slice(0, -'.js'.length);
    if (file.endsWith('.js') && name !== 'stage' && !told.has(name)) {
      throw new Error(`No page tells the story of docs/motion/${file}. On the page it belongs to, write <!-- motion: ${name} --> and, on the line under it, > **Its title.** Its story, in plain words on one line.`);
    }
  }
  return films;
}

// A film draws with the page's own functions, so here they make nothing, and only what it says is kept.
function nothing() {
  const attributes = new Map<string, unknown>();
  return { style: {}, append() {}, setAttribute: (name: string, value: unknown) => attributes.set(name, value), getAttribute: (name: string) => attributes.get(name) };
}
function openStage(): { stage: Stage; context: Context } {
  const context = createContext({
    document: { createElementNS: nothing, querySelector: nothing },
    matchMedia: () => ({ addEventListener() {} }),
    IntersectionObserver: class {},
  });
  return { stage: runInContext(`${read('stage.js')}\nbsm;`, context, { filename: 'stage.js' }) as Stage, context };
}
function scriptOf({ stage, context }: ReturnType<typeof openStage>, name: string): Script {
  let found: Script | undefined;
  stage.film = (_, script) => (found = script);
  runInContext(read(`${name}.js`), context, { filename: `${name}.js` });
  return found!;
}

function captionsOf({ draw }: Script): readonly string[] {
  const captions: string[] = [];
  draw({ art: nothing(), narrow: false, thing: () => ({}), beat: (_: unknown, words: string) => captions.push(words), reset() {} });
  return captions;
}

const figure = ({ name, title, words }: Film, script: Script): string => `<figure class="bsm" data-film="${name}" aria-labelledby="${name}-title">
<figcaption><span class="bsm-title" id="${name}-title">${title}</span> <span class="bsm-words">${words}</span></figcaption>
<svg class="bsm-art" aria-hidden="true"></svg>
<div class="bsm-foot">
<input class="bsm-scrub" type="range" aria-label="${title} timeline" autocomplete="off">
<div class="bsm-buttons">
<button class="bsm-play" type="button"></button>
<div class="bsm-speeds" role="radiogroup" aria-label="Playback speed">${[0.5, 1, 1.5].map((speed) => `<label><input type="radio" name="${name}-speed" value="${speed}" autocomplete="off"${speed === 1 ? ' checked' : ''}><span>${speed}×</span></label>`).join('')}</div>
</div>
</div>
<ol class="bsm-captions" aria-hidden="true">${captionsOf(script).map((caption) => `<li>${caption}</li>`).join('')}</ol>
</figure>`;

// Every picture's shape, so that a page holds its place before the film has loaded.
function shapes(scripts: ReadonlyMap<string, Script>, { MARGIN, NARROW_BELOW }: Stage): string {
  const rules = (shape: keyof Script['sizes']): string => [...scripts].map(([name, { sizes }]) => `[data-film="${name}"] .bsm-art { aspect-ratio: ${sizes[shape].map((side) => side + MARGIN * 2).join(' / ')}; }`).join('\n');
  return `${rules('wide')}\n@container bsm (width < ${NARROW_BELOW}px) {\n.bsm-art { max-width: 30rem; }\n${rules('narrow')}\n}\n`;
}

export interface Films {
  readonly films: readonly Film[];
  readonly figures: ReadonlyMap<string, string>;
  readonly css: string;
}

export function loadFilms(): Films {
  const films = readFilms();
  const open = openStage();
  const scripts = new Map(films.map(({ name }) => [name, scriptOf(open, name)]));
  return { films, figures: new Map(films.map((film) => [film.name, figure(film, scripts.get(film.name)!)])), css: read('stage.css') + shapes(scripts, open.stage) };
}
