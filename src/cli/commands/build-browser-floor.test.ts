import { readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build as viteBuild } from 'vite';
import { describe, expect, it, vi } from 'vitest';
import { buildProject } from './build.js';
import { BROWSER_FLOOR_NAMES, browserFloorCheck, floorBuildOptions } from '../lib/browser-floor.js';
import { realtimeProject } from './realtime-project.test-helper.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import guide from '../../../docs/ui.md?raw';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../../..');
// These builds read the shipped UI and the folders it imports by path; this links them, loading nothing (#1415).
import.meta.glob(['/src/{ui,stepped,realtime,client,types,utils}/**/*.{ts,vue}', '!/src/**/*.test.ts', '!/src/**/*.test-helper.ts']);

// A page of one script, whose own vite config a case may bring to see its files as written.
function project(main: string, files: Record<string, string> = {}): string {
  const dir = tempTree('bs-browser-floor-');
  const page = '<!doctype html><html><body><script type="module" src="/src/main.ts"></script></body></html>\n';
  for (const [path, text] of Object.entries({ 'index.html': page, 'src/main.ts': main, ...files })) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

// A real-time game whose src/ui/index.ts is `ui`.
function game(ui: string): string {
  const dir = realtimeProject();
  writeFileSync(join(dir, 'src', 'ui', 'index.ts'), ui);
  return dir;
}

const held = (dir: string) => viteBuild({ root: dir, build: { ...floorBuildOptions, outDir: 'dist' }, plugins: [browserFloorCheck()], logLevel: 'silent' });

async function build(dir: string, run: (dir: string) => Promise<unknown> = held): Promise<unknown> {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  try {
    await run(dir);
    return undefined;
  } catch (thrown) {
    return thrown;
  } finally {
    log.mockRestore();
  }
}

const built = (dir: string, extension: string) => {
  const assets = join(dir, 'dist', 'assets');
  return readdirSync(assets).filter((file) => file.endsWith(extension)).map((file) => readFileSync(join(assets, file), 'utf-8')).join('\n');
};

const shipped = game(
  ['ui/index', 'stepped/ui/index', 'realtime/index']
    .map((path, i) => `import * as ui${i} from ${JSON.stringify(join(repo, 'src', `${path}.ts`))};`)
    .join('\n') + '\nexport default [ui0, ui1, ui2];\n',
);
const shippedError = await build(shipped, (dir) => buildProject(dir, {}));

// The long string puts the regex past the start of the minified line, where the error must still quote it.
const regexSets = game(`console.log('${'a'.repeat(300)}', /[\\p{L}--[a-z]]/v.test('é'));\nexport default {};\n`);
const regexSetsError = await build(regexSets, (dir) => buildProject(dir, {}));

const propertyEscape = project("console.log(/\\p{L}/u.test('é'));\n");
const propertyEscapeError = await build(propertyEscape);

const newerScript = project("console.log(/\\p{Script=Garay}/u.test('é'));\n");
const newerScriptError = await build(newerScript);

const startingStyle = project("import './style.css';\n", { 'src/style.css': '.panel { opacity: 1; }\n@starting-style { .panel { opacity: 0; } }\n' });
const startingStyleError = await build(startingStyle);

// One stylesheet for the whole bundle, which Vite emits after the per-chunk ones (#1633).
const oneStylesheet = project("import './style.css';\n", {
  'src/style.css': '@starting-style { .panel { opacity: 0; } }\n',
  'vite.config.mjs': 'export default { build: { cssCodeSplit: false } };\n',
});
const oneStylesheetError = await build(oneStylesheet);

const floorCss = project("import './style.css';\n", {
  'src/style.css': '.\\@container { container-type: inline-size; }\n@container (min-width: 28rem) { .\\@md\\:flex { display: flex; } }\n@font-feature-values Fancy { @styleset { nice: 12; } @swash { flowing: 1; } }\n',
});
const floorCssError = await build(floorCss);

const escapedQuote = project("import './style.css';\n", {
  'src/style.css': String.raw`.before\:content-\[\\\"\\\"\]:before{--tw-content:\"\";content:var(--tw-content)}
.panel{opacity:1}
@starting-style{.panel{opacity:0}}
.c{content:"a"}
`,
});
const escapedQuoteError = await build(escapedQuote);

// Unminified, so the check sees each rule as written.
const hidingCss: Record<string, string> = {
  'a quoted url() holding a parenthesis': `.a{background:url("data:image/svg+xml,%3csvg fill='rgb(0,0,0)'%3e")}\n@starting-style{.p{opacity:0}}\n.c{content:'x'}\n`,
  'a string with a line continuation': `.a{content:"ab\\\ncd"}\n@starting-style{.p{opacity:0}}\n.c{content:"x"}\n`,
  'an unquoted url() with an escaped parenthesis': `.a{background:url(a\\)b'c.png)}\n@starting-style{.p{opacity:0}}\n.c{content:'x'}\n`,
  'an upper-case function name': `.a{color:LIGHT-DARK(red,blue)}\n`,
};
const hidingCssErrors = Object.fromEntries(
  await Promise.all(Object.entries(hidingCss).map(async ([name, css]) => [name, await build(project("import './style.css';\n", { 'src/style.css': css, 'vite.config.mjs': 'export default { build: { cssMinify: false } };\n' }))])),
);

const staticBlock = project("class Ready { static { console.log('ready'); } }\nconsole.log(Ready);\n");
const staticBlockError = await build(staticBlock);

const nested = project("import './style.css';\n", { 'src/style.css': '.panel { color: red; & .title { color: blue; } }\n' });
const nestedError = await build(nested);

describe('boardsmith build holds the bundle to the browser floor (#1633)', () => {
  it('builds every file @boardsmith/engine/ui, @boardsmith/engine/stepped/ui and @boardsmith/engine/realtime ship', () => {
    expect(shippedError).toBeUndefined();
  });

  it('fails on JavaScript syntax newer than the floor, naming the file and the code', () => {
    expect(String(regexSetsError)).toMatch(/assets\/index-[\w-]+\.js[\s\S]*Safari 16\.4/);
    expect(String(regexSetsError)).toContain('/[\\p{L}--[a-z]]/v');
  });

  it('fails on CSS newer than the floor, naming the file and the rule', () => {
    expect(String(startingStyleError)).toMatch(/assets\/index-[\w-]+\.css[\s\S]*Safari 16\.4[\s\S]*@starting-style/);
  });

  it('checks a stylesheet Vite emits for the whole bundle', () => {
    expect(String(oneStylesheetError)).toMatch(/assets\/[\w-]+\.css[\s\S]*Safari 16\.4[\s\S]*@starting-style/);
  });

  it('fails on CSS newer than the floor after an escaped quote in a class name', () => {
    expect(String(escapedQuoteError)).toMatch(/assets\/index-[\w-]+\.css[\s\S]*Safari 16\.4[\s\S]*@starting-style/);
  });

  it.each(Object.keys(hidingCss))('fails on CSS newer than the floor after %s', (name) => {
    expect(String(hidingCssErrors[name])).toMatch(/assets\/index-[\w-]+\.css[\s\S]*Safari 16\.4[\s\S]*(@starting-style|LIGHT-DARK\()/i);
  });

  it('passes CSS the floor parses: escaped @ in a class name, and @font-feature-values blocks', () => {
    expect(floorCssError).toBeUndefined();
    expect(built(floorCss, '.css')).toContain('@styleset');
  });

  it('leaves syntax the floor has as written, such as a class static block', () => {
    expect(staticBlockError).toBeUndefined();
    expect(built(staticBlock, '.js')).toMatch(/static\{/);
  });

  it('leaves a Unicode property escape, which every floor browser parses, as written (#1994)', () => {
    expect(propertyEscapeError).toBeUndefined();
    expect(built(propertyEscape, '.js')).toContain('/\\p{L}/u');
  });

  it('fails on a property escape naming a script newer than the floor (#1994)', () => {
    expect(String(newerScriptError)).toMatch(/assets\/index-[\w-]+\.js[\s\S]*Safari 16\.4[\s\S]*\\p\{Script=Garay\}/);
  });

  it('rewrites CSS the floor lacks but can be lowered to, such as nesting', () => {
    expect(nestedError).toBeUndefined();
    expect(built(nested, '.css')).toContain('.panel .title{color:#00f}');
  });

  it('is the floor ui.md states', () => {
    expect(guide).toContain(`The oldest browsers a game supports are ${BROWSER_FLOOR_NAMES}.`);
  });
});
