import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { name as PACKAGE } from '../../package.json';
import { escapeHtml } from '../cli/lib/project-scaffold.js';
import { REGISTRY } from '../cli/lib/project-paths.js';
import { unignoredFiles } from '../cli/lib/git-output.js';
import { steppedScaffoldFiles } from '../cli/lib/stepped-scaffold.js';
import { loadFilms, PLACE, type Films } from '../../docs/motion/films.js';
import { renderMarkdown, type Rendered } from './markdown.js';

export const SITE = REGISTRY;

const START = `npx --${PACKAGE.split('/')[0]}:registry=${SITE} -p ${PACKAGE} boardsmith init my-game`;

const KINDS = { world: '--world', realtime: '--realtime' };

// Every command the home page says to type.
export const START_COMMANDS: readonly string[] = [START, ...Object.values(KINDS).map((kind) => `${START} ${kind}`)];

export const PAGE_HEADERS: Readonly<Record<string, string>> = {
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Content-Type-Options': 'nosniff',
};

const INDEX = 'README.md';

const address = (doc: string): string => (doc === INDEX ? '/docs/' : `/docs/${doc.slice(0, -'.md'.length)}`);

const plain = (html: string): string => html.replace(/<[^>]+>/g, '');

interface Doc extends Rendered {
  readonly file: string;
  readonly links: readonly string[];
}

function readDoc(root: string, file: string): Doc {
  const links: string[] = [];
  // A film's place stays on its line, so an error still names the right one.
  const source = readFileSync(join(root, 'docs', file), 'utf8').replace(PLACE, '<!-- motion: $1 -->\n');
  const rendered = renderMarkdown(`docs/${file}`, source, (href) => {
    if (/^https:/.test(href)) return href;
    const [path = '', id] = href.split('#');
    const target = path === '' ? file : posix.normalize(posix.join(posix.dirname(file), path));
    links.push(target);
    return address(target) + (id === undefined ? '' : `#${id}`);
  });
  if (rendered.headings[0]?.depth !== 1) throw new Error(`docs/${file} needs a "# Title" as its first heading, which the site uses as its name.`);
  return { ...rendered, file, links };
}

function withFilms(body: string, { figures }: Films): string {
  return body.replace(/<div data-motion="([^"]+)"><\/div>/g, (_, name: string) => {
    const figure = figures.get(name);
    if (figure === undefined) throw new Error(`The motion graphic ${name} has no story. On the line under <!-- motion: ${name} -->, write > **Its title.** Its story, in plain words on one line.`);
    return figure;
  });
}

// Not deferred, because it holds each film's place, and that has to be done before the page is first drawn.
const FILM_HEAD = '<link rel="stylesheet" href="/motion/stage.css">\n<script src="/motion.js"></script>\n';

function page(films: Films, titleHtml: string, descriptionHtml: string, content: string): string {
  const body = withFilms(content, films);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${titleHtml}</title>
<meta name="description" content="${descriptionHtml}">
<link rel="icon" href="/boardsmith.svg" type="image/svg+xml">
<link rel="stylesheet" href="/site.css">
${body === content ? '' : FILM_HEAD}<script src="/site.js" defer></script>
</head>
<body>
<a class="skip" href="#main">Skip to the page</a>
<header class="top">
<a class="mark" href="/"><img src="/boardsmith.svg" alt="" width="36" height="36">BoardSmith</a>
<nav aria-label="Site"><a href="/docs/getting-started">Get started</a> <a href="/docs/">Docs</a></nav>
</header>
${body}
<footer class="bottom">BoardSmith is free to use under the <a href="https://www.mozilla.org/MPL/2.0/">Mozilla Public License 2.0</a>.</footer>
</body>
</html>
`;
}

function menu(docs: readonly Doc[], shown: Doc): string {
  const items = docs.map((doc) => {
    const link = `<a href="${address(doc.file)}"${doc === shown ? ' aria-current="page"' : ''}>${plain(doc.headings[0]!.html)}</a>`;
    const parts = doc === shown ? doc.headings.filter(({ depth }) => depth === 2) : [];
    return `<li>${link}${parts.length === 0 ? '' : `<ul>${parts.map(({ id, html }) => `<li><a href="#${id}">${plain(html)}</a></li>`).join('')}</ul>`}</li>`;
  });
  return `<details class="menu"><summary>All pages</summary><nav aria-label="Docs"><ul>${items.join('')}</ul></nav></details>`;
}

function homePage(root: string, films: Films): string {
  const [rules] = steppedScaffoldFiles('My Game');
  const words: Record<string, string> = { ...KINDS, start: START.split(' ').map((word) => `<span>${escapeHtml(word)}</span>`).join(' '), rules: escapeHtml(rules!.content.trimEnd()) };
  const body = readFileSync(join(root, 'src', 'site', 'home.html'), 'utf8').replace(PLACE, '<div data-motion="$1"></div>').replace(/\{\{(\w+)\}\}/g, (_, name: string) => words[name]!);
  return page(films, 'BoardSmith: write the rules of a board game and play it', 'A TypeScript library for making digital board games. Write the rules and play them in your browser straight away.', body.trimEnd());
}

export async function buildSite(root: string, out: string): Promise<void> {
  const films = loadFilms(root);
  const files = (await unignoredFiles(root)).flatMap((path) => /^docs\/(.+\.md)$/.exec(path)?.[1] ?? []).sort();
  const index = readDoc(root, INDEX);
  // The docs' own index sets the order. A page it leaves out comes after the ones it lists.
  const docs = [...new Set([INDEX, ...index.links, ...files])].map((file) => {
    if (!files.includes(file)) throw new Error(`docs/${INDEX} links to docs/${file}, which is not there. Fix the link.`);
    return file === INDEX ? index : readDoc(root, file);
  });

  rmSync(out, { recursive: true, force: true });
  const write = (file: string, text: string): void => {
    mkdirSync(dirname(join(out, file)), { recursive: true });
    writeFileSync(join(out, file), text);
  };
  write('index.html', homePage(root, films));
  write('404.html', page(films, 'Page not found: BoardSmith', 'There is no page here.', '<main id="main" class="alone"><h1>There is no page here</h1>\n<p>It may have moved. <a href="/docs/">All the docs</a> are on one page.</p></main>'));
  for (const doc of docs) {
    const title = plain(doc.headings[0]!.html);
    write(`${address(doc.file).slice(1).replace(/\/$/, '/index')}.html`, page(films, `${title}: BoardSmith docs`, `BoardSmith docs: ${title}`, `<div class="docs">\n${menu(docs, doc)}\n<main id="main">\n${doc.html}\n</main>\n</div>`));
  }
  write('_headers', `/*\n${Object.entries(PAGE_HEADERS).map(([name, value]) => `  ${name}: ${value}\n`).join('')}`);
  write('motion/stage.css', films.css);
  for (const name of ['stage', ...films.films.map((film) => film.name)]) copyFileSync(join(root, 'docs', 'motion', `${name}.js`), join(out, 'motion', `${name}.js`));
  for (const file of ['site.css', 'site.js', 'motion.js']) copyFileSync(join(root, 'src', 'site', file), join(out, file));
  copyFileSync(join(root, 'docs', 'brand', 'boardsmith.svg'), join(out, 'boardsmith.svg'));
}
