// Writes a self-contained page for each film, and two with all of them: review.html, and thread.html for showing inside another page. Run: node docs/motion/pages.mjs <folder>
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadFilms } from './films.ts';

const [folder] = process.argv.slice(2);
if (folder === undefined) {
  console.error('Say which folder to write the pages to: node docs/motion/pages.mjs <folder>');
  process.exit(1);
}
const read = (name) => readFileSync(new URL(name, import.meta.url), 'utf8').trimEnd();

const { films, figures, css } = loadFilms(fileURLToPath(new URL('../..', import.meta.url)));

const page = (title, shown, { heading = '', frame }) => `<!doctype html>
<html lang="en" class="motion">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${title}</title>
<style>
${css}
${frame}
</style>
</head>
<body>
<main>
${heading}${shown.map(({ name }) => figures.get(name)).join('\n')}
</main>
${['stage', ...shown.map(({ name }) => name)].map((name) => `<script>\n${read(`${name}.js`)}\n</script>`).join('\n')}
</body>
</html>
`;

const standing = `body { margin: 0; padding: 2rem 1rem; background: #FFFFFF; color: #181818; }
@media (prefers-color-scheme: dark) { body { background: #181818; color: #FFFFFF; } }
main { display: grid; grid-template-columns: minmax(0, 1fr); gap: 6rem; }
.page-title { max-width: 65rem; width: 100%; margin: 0 auto -3rem; font: bold 2rem/1.15 Georgia, serif; letter-spacing: -0.035em; }`;
// Shown inside another page, which brings its own background, width and padding.
const embedded = `body { margin: 0; }
/* The ends of a timeline's grip hang over its sides, which would otherwise let a phone scroll sideways. */
main { display: grid; grid-template-columns: minmax(0, 1fr); gap: 3.5rem; overflow-x: clip; }
.bsm { max-width: none; background: none; }`;

const name = 'BoardSmith motion graphics';
mkdirSync(folder, { recursive: true });
const write = (file, html) => writeFileSync(join(folder, `${file}.html`), html);
for (const film of films) write(film.name, page(film.title, [film], { frame: standing }));
write('review', page(name, films, { frame: standing, heading: `<h1 class="page-title">${name}</h1>\n` }));
write('thread', page(name, films, { frame: embedded }));
