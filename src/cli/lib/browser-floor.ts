import { transform } from 'esbuild';
import type { Plugin } from 'vite';

// Safari and iOS 16.4 is the human's choice and Tailwind v4's floor; build-browser-floor.test.ts holds the docs to it (#1633).
const BROWSER_FLOOR = ['safari16.4', 'ios16.4', 'chrome111', 'edge111', 'firefox128'];

const BROWSER_NAMES: Record<string, string> = { safari: 'Safari', ios: 'iOS', chrome: 'Chrome', edge: 'Edge', firefox: 'Firefox' };
const named = BROWSER_FLOOR.map((target) => target.replace(/^(\D+)(.*)$/, (_, name: string, version: string) => `${BROWSER_NAMES[name]} ${version}`));

export const BROWSER_FLOOR_NAMES = `${named.slice(0, -1).join(', ')} and ${named.at(-1)}`;

export const floorBuildOptions = { target: BROWSER_FLOOR, cssTarget: BROWSER_FLOOR };

const REGEXP_FEATURES = ['dot-all-flag', 'lookbehind-assertions', 'match-indices', 'named-capture-groups', 'set-notation', 'sticky-and-unicode-flags', 'unicode-property-escapes'];

// Regexes stay as written so browserFloorCheck sees them; esbuild would rewrite one into a new RegExp that throws on the old browser.
export const floorEsbuildOptions = { supported: Object.fromEntries(REGEXP_FEATURES.map((feature) => [`regexp-${feature}`, true])) };

// Safari 16.4 has no @counter-style.
const FLOOR_AT_RULES = new Set([
  'charset', 'import', 'namespace', 'media', 'supports', 'font-face', 'keyframes', '-webkit-keyframes', 'page', 'layer', 'container', 'property', 'font-palette-values',
  'font-feature-values', 'stylistic', 'historical-forms', 'styleset', 'character-variant', 'swash', 'ornaments', 'annotation',
]);

// A hand list of the likeliest newer CSS; check MDN's compat data instead when the floor moves or one slips past.
const ABOVE_FLOOR_CSS = /light-dark\(|:user-(?:valid|invalid)\b|:popover-open\b|:state\(|::details-content\b/i;

// The scripts Unicode added after 14.0 (PropertyValueAliases.txt); the floor's regex engines may not know them (#1994).
const ABOVE_FLOOR_SCRIPT =
  /\\[pP]\{(?:Script|sc|Script_Extensions|scx)=(?:Kawi|Nag_Mundari|Nagm|Garay|Gara|Gurung_Khema|Gukh|Kirat_Rai|Krai|Ol_Onal|Onao|Sunuwar|Sunu|Todhri|Todr|Tulu_Tigalari|Tutg|Beria_Erfe|Berf|Chisoi|Chis|Sidetic|Sidt|Tai_Yo|Tayo|Tolong_Siki|Tols)\}/;

const fix = 'Rewrite it with what those browsers have; docs/custom-ui-guide.md, "Check it on a real phone", states the floor.';

async function jsProblem(file: string, code: string): Promise<string | undefined> {
  // esbuild lowers only what its target lacks, so output that changes under the floor used something newer.
  // esbuild's table counts newer property names against all property escapes, so the floor keeps them and ABOVE_FLOOR_SCRIPT checks the names (#1994).
  const [floor, latest] = (
    await Promise.all([transform(code, { target: BROWSER_FLOOR, supported: { 'regexp-unicode-property-escapes': true } }), transform(code, { target: 'esnext' })])
  ).map((result) => result.code);
  let at = latest.search(ABOVE_FLOOR_SCRIPT);
  if (at === -1 && latest !== floor) {
    at = 0;
    while (latest[at] === floor[at]) at++;
  }
  if (at === -1) return undefined;
  return `${file} holds JavaScript that ${BROWSER_FLOOR_NAMES} cannot parse: ${latest.slice(Math.max(0, at - 40), at + 160).replace(/\s+/g, ' ').trim()}\n${fix}`;
}

function cssProblem(file: string, css: string): string | undefined {
  const code = css.replace(/\\[\s\S]|"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*'|\/\*[\s\S]*?\*\/|url\((?!\s*["'])(?:\\[\s\S]|[^)\\])*\)/g, (token) => (token[0] === '\\' ? '_' : '""'));
  const found = [...code.matchAll(/@([\w-]+)/g)].find(([, name]) => !FLOOR_AT_RULES.has(name.toLowerCase()))?.[0] ?? code.match(ABOVE_FLOOR_CSS)?.[0];
  return found && `${file} holds CSS that ${BROWSER_FLOOR_NAMES} cannot parse: ${found}\n${fix}`;
}

export function browserFloorCheck(): Plugin {
  return {
    name: 'boardsmith:browser-floor',
    enforce: 'post',
    async generateBundle(_options, bundle) {
      const problems = await Promise.all(Object.values(bundle).map((file) => {
        if (file.type === 'chunk') return jsProblem(file.fileName, file.code);
        return file.fileName.endsWith('.css') ? cssProblem(file.fileName, String(file.source)) : undefined;
      }));
      const found = problems.filter((problem) => problem !== undefined);
      if (found.length > 0) this.error(found.join('\n\n'));
    },
  };
}
