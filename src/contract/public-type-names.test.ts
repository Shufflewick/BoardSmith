import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { fileURLToPath } from 'node:url';
import sessionDoc from '../../docs/api/session.md';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

// Links package.json and every entry point, so `vitest run --changed` runs this file when anything they export changes; nothing loads (#1931).
const LINKED = import.meta.glob([
  '/package.json',
  '/src/engine/index.ts',
  '/src/ui/index.ts',
  '/src/ui/components/auto-ui/index.ts',
  '/src/ui/components/dice/index.ts',
  '/src/ui/debug.ts',
  '/src/session/index.ts',
  '/src/session/view-patch.ts',
  '/src/persistence/index.ts',
  '/src/testing/index.ts',
  '/src/sim/index.ts',
  '/src/testing/browser-smoke.ts',
  '/src/cli/lib/asset-scan.ts',
  '/src/eslint-plugin/index.ts',
  '/src/vite-config/index.d.ts',
  '/src/bot/index.ts',
  '/src/client/index.ts',
  '/src/runtime/index.ts',
  '/src/world/index.ts',
  '/src/realtime/index.ts',
  '/src/next/index.ts',
  '/src/next/testing.ts',
  '/src/next/ui/index.ts',
  '/src/realtime/protocol.ts',
]);

type Collisions = Map<string, Map<string, string[]>>;

function entryModule(program: ts.Program, checker: ts.TypeChecker, entry: string, file: string): ts.Symbol {
  const source = program.getSourceFile(file);
  const moduleSymbol = source && checker.getSymbolAtLocation(source);
  if (!moduleSymbol) throw new Error(`The entry point ${entry} (${file}) is not a module in the program, so its exports cannot be checked.`);
  return moduleSymbol;
}

// The lists below name files with /, as they read on every platform.
function rootRelative(root: string, file: string): string {
  return path.relative(root, file).split(path.sep).join('/');
}

function typeDeclarationId(checker: ts.TypeChecker, exported: ts.Symbol, root: string): string | null {
  const target = exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported;
  const declaration = target.flags & ts.SymbolFlags.Type ? target.declarations?.[0] : undefined;
  return declaration ? `${rootRelative(root, declaration.getSourceFile().fileName)}:${target.name}` : null;
}

function declarationId(checker: ts.TypeChecker, exported: ts.Symbol, root: string): string {
  const symbol = lastReadableAlias(checker, exported);
  const declaration = symbol.declarations?.[0];
  if (!declaration) throw new Error(`The export ${exported.name} has no declaration the compiler can find, so its entry points cannot be checked.`);
  if (ts.isExportSpecifier(declaration)) return unreadableModuleExportId(declaration, root);
  return `${rootRelative(root, declaration.getSourceFile().fileName)}:${symbol.name}`;
}

function unreadableModuleExportId(specifier: ts.ExportSpecifier, root: string): string {
  const from = specifier.parent.parent.moduleSpecifier;
  if (!from || !ts.isStringLiteral(from)) throw new Error(`The export ${specifier.name.text} names no module the compiler can find, so its entry points cannot be checked.`);
  const file = path.resolve(path.dirname(specifier.getSourceFile().fileName), from.text);
  return `${rootRelative(root, file)}:${(specifier.propertyName ?? specifier.name).text}`;
}

function lastReadableAlias(checker: ts.TypeChecker, exported: ts.Symbol): ts.Symbol {
  let symbol = exported;
  while (symbol.flags & ts.SymbolFlags.Alias) {
    const next = checker.getImmediateAliasedSymbol(symbol);
    if (!next?.declarations?.length) return symbol;
    symbol = next;
  }
  return symbol;
}

function surfaceProblems(program: ts.Program, entries: Record<string, string>, root: string): {
  shared: Map<string, string[]>;
  underscored: string[];
} {
  const checker = program.getTypeChecker();
  const byDeclaration = new Map<string, string[]>();
  const underscored: string[] = [];
  for (const [entry, file] of Object.entries(entries)) {
    for (const exported of checker.getExportsOfModule(entryModule(program, checker, entry, file))) {
      if (exported.name.startsWith('_')) underscored.push(`${entry}:${exported.name}`);
      const id = declarationId(checker, exported, root);
      const exporters = byDeclaration.get(id) ?? [];
      if (!exporters.includes(entry)) exporters.push(entry);
      byDeclaration.set(id, exporters);
    }
  }
  return { shared: new Map([...byDeclaration].filter(([, exporters]) => exporters.length > 1)), underscored };
}

function typeNameCollisions(program: ts.Program, entries: Record<string, string>, root: string): Collisions {
  const checker = program.getTypeChecker();
  const byName: Collisions = new Map();
  for (const [entry, file] of Object.entries(entries)) {
    for (const exported of checker.getExportsOfModule(entryModule(program, checker, entry, file))) {
      const id = typeDeclarationId(checker, exported, root);
      if (!id) continue;
      const declarations = byName.get(exported.name) ?? new Map<string, string[]>();
      declarations.set(id, [...(declarations.get(id) ?? []), entry]);
      byName.set(exported.name, declarations);
    }
  }
  return new Map([...byName].filter(([, declarations]) => declarations.size > 1));
}

function publicEntryPoints(): Record<string, string> {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf-8')) as {
    exports: Record<string, string | { types?: string }>;
  };
  const entries: Record<string, string> = {};
  for (const [subpath, target] of Object.entries(pkg.exports)) {
    const types = typeof target === 'string' ? target : target.types;
    if (!types || !types.endsWith('.ts')) continue;
    entries[path.posix.join('boardsmith', subpath)] = path.join(ROOT, types);
  }
  return entries;
}

// Built once, here, because compiling every entry point is slow one-time setup.
const ENTRIES = publicEntryPoints();
const parsed = ts.getParsedCommandLineOfConfigFile(path.join(ROOT, 'tsconfig.json'), {}, {
  ...ts.sys,
  onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
    throw new Error(`tsconfig.json could not be read: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')}`);
  },
});
if (!parsed) throw new Error('tsconfig.json could not be parsed, so the public exports cannot be compiled.');
const PROGRAM = ts.createProgram(Object.values(ENTRIES), parsed.options);
const COLLISIONS = typeNameCollisions(PROGRAM, ENTRIES, ROOT);
const SURFACE = surfaceProblems(PROGRAM, ENTRIES, ROOT);

const SHARED_ACCEPTED: readonly string[] = [
  'src/engine/element/game.ts:GameClass',
  'src/engine/action/types.ts:PickTrace',
  'src/engine/utils/snapshot.ts:CheckpointPolicy',
  'src/engine/utils/snapshot.ts:UndoPolicy',
  'src/types/protocol.ts:PickFilter',
  'src/engine/element/hex-grid.ts:HexOrientation',
  'src/engine/element/game.ts:AnimationEvent',
  'src/types/protocol.ts:ElementRef',
  'src/world/contract.ts:WorldActionOffer',
  'src/engine/flow/public-flow-state.ts:PublicFlowState',
  'src/session/colors.ts:ColorChoice',
  'src/ui/components/auto-ui/ActionPanel.vue:default',
  'src/ui/types.ts:GameViewElement',
  'src/ui/types.ts:BoardPlayer',
  'src/ui/components/auto-ui/renderer-registry.ts:registerRenderer',
  'src/ui/composables/useActionControllerTypes.ts:EnrichedPickMetadata',
  'src/ui/composables/useActionControllerTypes.ts:EnrichedActionMetadata',
];

function describeCollision(name: string, declarations: Map<string, string[]>): string {
  const lines = [...declarations].map(([id, entries]) => `    ${id}  (exported by ${entries.join(', ')})`);
  return `  ${name}\n${lines.join('\n')}`;
}

describe('the entry points this file checks', () => {
  it('are each linked above, so a change to one runs this file (#1931)', () => {
    expect(
      Object.values(ENTRIES).map((file) => `/${path.relative(ROOT, file).split(path.sep).join('/')}`).filter((file) => !(file in LINKED)),
      'package.json exports these entry points, but the import.meta.glob at the top of this file does not list them, so `vitest run --changed` would not run this file when one changes. Add them to it.',
    ).toEqual([]);
  });
});

describe('every public type name has one declaration (#367, #369, #374, #375, #376)', () => {
  it('no two entry points export one type name from different declarations', () => {
    expect(
      [...COLLISIONS.keys()],
      'These type names reach more than one declaration across the public entry points, so an importer ' +
        'gets a different type depending on which entry it imports from. Give each shape its own name, or ' +
        'import the one declaration everywhere:\n' +
        [...COLLISIONS].map(([name, declarations]) => describeCollision(name, declarations)).join('\n'),
    ).toEqual([]);
  });
});

describe('every public declaration has one entry point (#526)', () => {
  it('no declaration is exported from two entry points unless SHARED_ACCEPTED lists it', () => {
    const unaccepted = [...SURFACE.shared].filter(([id]) => !SHARED_ACCEPTED.includes(id));
    expect(
      unaccepted.map(([id]) => id),
      'These declarations are exported from more than one entry point, so an author cannot tell which ' +
        'one to import from. Export each from the one entry point it belongs to:\n' +
        unaccepted.map(([id, exporters]) => `  ${id}  (exported by ${exporters.join(', ')})`).join('\n'),
    ).toEqual([]);
  });

  it('every SHARED_ACCEPTED entry is still shared, so the list only shrinks', () => {
    expect(
      SHARED_ACCEPTED.filter((id) => !SURFACE.shared.has(id)),
      'These SHARED_ACCEPTED entries are no longer exported from two entry points. Delete them from the list.',
    ).toEqual([]);
  });

  it('no entry point exports a name starting with _', () => {
    expect(
      SURFACE.underscored,
      'These exports start with _, which marks a test hook. Import it by relative path in the tests and ' +
        'drop it from the public entry point:\n' + SURFACE.underscored.map((name) => `  ${name}`).join('\n'),
    ).toEqual([]);
  });
});

describe('the session API reference names only what boardsmith/session exports (#1713)', () => {
  it('every name a list item of docs/api/session.md opens with is exported', () => {
    const checker = PROGRAM.getTypeChecker();
    const exported = new Set(checker.getExportsOfModule(entryModule(PROGRAM, checker, 'boardsmith/session', ENTRIES['boardsmith/session'])).map((symbol) => symbol.name));
    const documented = [...sessionDoc.matchAll(/^- `([A-Za-z]\w*)/gm)].map(([, name]) => name);
    expect(
      documented.filter((name) => !exported.has(name)),
      'docs/api/session.md lists these names, but boardsmith/session does not export them. Drop them, or point to the entry point that exports them.',
    ).toEqual([]);
  });
});

describe('the checks themselves', () => {
  function virtualProgram(files: Record<string, string>): ts.Program {
    const host = ts.createCompilerHost({});
    const readFile = host.readFile.bind(host);
    host.fileExists = (file) => file in files || ts.sys.fileExists(file);
    host.directoryExists = (dir) => Object.keys(files).some((file) => file.startsWith(`${dir}/`)) || ts.sys.directoryExists(dir);
    host.readFile = (file) => files[file] ?? readFile(file);
    host.getSourceFile = (file, languageVersion) => {
      const text = files[file] ?? ts.sys.readFile(file);
      return text === undefined ? undefined : ts.createSourceFile(file, text, languageVersion, true);
    };
    const options: ts.CompilerOptions = { module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, noLib: true };
    return ts.createProgram(Object.keys(files), options, host);
  }

  function collisionsIn(files: Record<string, string>, entries: Record<string, string>): Collisions {
    return typeNameCollisions(virtualProgram(files), entries, '/virtual');
  }

  it('reports one declaration exported from two entry points, and an export starting with _', () => {
    const found = surfaceProblems(
      virtualProgram({
        '/virtual/a.ts': 'export function shared() {}\nexport function _resetForTests() {}',
        '/virtual/b.ts': "export { shared as alsoShared } from './a';",
      }),
      { 'pkg/a': '/virtual/a.ts', 'pkg/b': '/virtual/b.ts' },
      '/virtual',
    );
    expect([...found.shared]).toEqual([['a.ts:shared', ['pkg/a', 'pkg/b']]]);
    expect(found.underscored).toEqual(['pkg/a:_resetForTests']);
  });

  it('reports one name declared twice with different shapes', () => {
    const found = collisionsIn(
      {
        '/virtual/a.ts': 'export interface Result { ok: boolean }',
        '/virtual/b.ts': 'export interface Result { ok: boolean; state: string }',
      },
      { 'pkg/a': '/virtual/a.ts', 'pkg/b': '/virtual/b.ts' },
    );
    expect([...found.keys()]).toEqual(['Result']);
  });

  it('accepts one declaration re-exported, and renamed, through several entry points', () => {
    const found = collisionsIn(
      {
        '/virtual/a.ts': 'export interface Result { ok: boolean }',
        '/virtual/b.ts': "export type { Result } from './a';",
        '/virtual/c.ts': "import type { Result } from './a';\nexport type { Result as Outcome };",
      },
      { 'pkg/a': '/virtual/a.ts', 'pkg/b': '/virtual/b.ts', 'pkg/c': '/virtual/c.ts' },
    );
    expect([...found.keys()]).toEqual([]);
  });
});
