import { join, relative, resolve, sep } from 'node:path';
import ts from 'typescript';
import {
  annotationBody,
  EXAMPLE_LINE_RE,
  VISUAL_LINE_RE,
  DERIVE_CHECK_LEDGER_BEGIN,
  DERIVE_CHECK_LEDGER_END,
} from './verify-derive-check.js';
import { DERIVED_LINE_RE } from './derived-line-pattern.js';
import { isSameOrInside } from '../lib/path-inside.js';
import { isFile } from '../lib/read-if-exists.js';
import { fieldWithFenceMarker } from '../lib/fenced-json-ledger.js';
import { escapeRegExp } from '../../utils/regexp.js';

export const WORKED_EXAMPLE_KINDS = Object.freeze(['transition', 'predicate'] as const);

export type WorkedExampleKind = (typeof WORKED_EXAMPLE_KINDS)[number];

function isWorkedExampleKind(value: string): value is WorkedExampleKind {
  return (WORKED_EXAMPLE_KINDS as readonly string[]).includes(value);
}

export interface WorkedExampleSpec {
  readonly id: string;
  readonly slicePath: string;
  readonly lineNumber: number;
  readonly pageCitation: string;
  readonly kind: WorkedExampleKind;
  readonly sourceText: string;
  readonly setup: string;
  readonly action?: string;
  readonly expected: string;
  readonly supportingQuoteLines: readonly string[];
}

// Built only from caller-known inputs, never model text, so identically phrased outputs cannot collapse into one entry.
export function workedExampleId(input: { slicePath: string; lineNumber: number }): string {
  return `${input.slicePath}:${input.lineNumber}`;
}

function sourcePreview(text: string, maxLen = 80): string {
  const trimmed = text.trim();
  return trimmed.length > maxLen ? `${trimmed.slice(0, maxLen)}…` : trimmed;
}

export function createWorkedExampleSpec(input: {
  id: string;
  sliceText: string;
  returned: {
    slicePath: string;
    lineNumber: number;
    pageCitation: string;
    kind: string;
    sourceText: string;
    setup: string;
    action?: string;
    expected: string;
    supportingQuoteLines?: string[];
  };
}): WorkedExampleSpec {
  const { id, sliceText, returned } = input;
  const location = `${returned.slicePath}:${returned.lineNumber}`;

  if (!isWorkedExampleKind(returned.kind)) {
    throw new Error(
      `Invalid kind "${returned.kind}" for the worked example at ${location}.\n` +
        `Expected one of: ${WORKED_EXAMPLE_KINDS.join(', ')}.`,
    );
  }

  const proseFields: [string, string][] = [
    ['pageCitation', returned.pageCitation],
    ['sourceText', returned.sourceText],
    ['setup', returned.setup],
    ['expected', returned.expected],
  ];
  for (const [field, value] of proseFields) {
    if (typeof value !== 'string' || value.trim().length === 0) {
      throw new Error(
        `The worked example at ${location} has an empty "${field}" field.\n` +
          `Every free-prose field must be non-empty — an empty field is not a valid worked example.`,
      );
    }
  }

  const hasAction = typeof returned.action === 'string' && returned.action.trim().length > 0;

  const fenceCheckFields: [string, string][] = [
    ...proseFields,
    ...(hasAction ? ([['action', returned.action as string]] as [string, string][]) : []),
    ...(returned.supportingQuoteLines ?? []).map(
      (line, i): [string, string] => [`supportingQuoteLines[${i}]`, line],
    ),
  ];
  const fenced = fieldWithFenceMarker(fenceCheckFields, [DERIVE_CHECK_LEDGER_BEGIN, DERIVE_CHECK_LEDGER_END]);
  if (fenced) {
    throw new Error(
      `The worked example at ${location}'s "${fenced.field}" contains a ledger fence marker.\n` +
        `Re-dispatch the subagent; a worked-example field may never carry the ledger's own ` +
        `delimiters.`,
    );
  }

  if (!sliceText.includes(returned.sourceText)) {
    throw new Error(
      `The worked example at ${location}'s sourceText is not a verbatim substring of the ` +
        `supplied slice text: "${returned.sourceText}".\n` +
        `sourceText must be copied verbatim from the slice — never paraphrased or reconstructed.`,
    );
  }

  if (returned.kind === 'transition' && !hasAction) {
    throw new Error(
      `The worked example at ${location} has kind "transition" but no "action" field.\n` +
        `A transition example must name the action that moves setup to expected.`,
    );
  }
  if (returned.kind === 'predicate' && hasAction) {
    throw new Error(
      `The worked example at ${location} has kind "predicate" but supplies an "action" field.\n` +
        `A predicate example illustrates a definition, not a state-changing action — remove ` +
        `"action" or change kind to "transition".`,
    );
  }

  const spec: WorkedExampleSpec = {
    id,
    slicePath: returned.slicePath,
    lineNumber: returned.lineNumber,
    pageCitation: returned.pageCitation,
    kind: returned.kind,
    sourceText: returned.sourceText,
    setup: returned.setup,
    ...(hasAction ? { action: returned.action } : {}),
    expected: returned.expected,
    supportingQuoteLines: Object.freeze([...(returned.supportingQuoteLines ?? [])]),
  };
  return Object.freeze(spec);
}

export function collectWorkedExampleSpecs(
  specs: readonly WorkedExampleSpec[],
): Map<string, WorkedExampleSpec> {
  const map = new Map<string, WorkedExampleSpec>();
  for (const spec of specs) {
    const existing = map.get(spec.id);
    if (existing) {
      throw new Error(
        `Two worked examples collided on id "${spec.id}".\n` +
          `Existing: ${sourcePreview(existing.sourceText)}\n` +
          `New:      ${sourcePreview(spec.sourceText)}\n` +
          `Ids are caller-assigned (workedExampleId) and must be unique — collectWorkedExampleSpecs ` +
          `never overwrites a prior entry. If these are genuinely two different examples, assign ` +
          `them distinct ids.`,
      );
    }
    map.set(spec.id, spec);
  }
  return map;
}

export const EXAMPLE_EXTRACTION_TOKEN = 'BS-EXAMPLE-EXTRACT-V1';

const QUOTED_PROSE_LINE_RE = /^"/;

const CITATION_HEADER_RE = /^p\.\d+(?:\s*\([^)]*\))?,\s+[^\n]*:$/;

const WORKED_EXAMPLE_CONTENT_HEADER_RE = /^Worked example content \(/i;

const DIAGRAM_DESCRIPTION_HEADER_RE = /^Diagram description \(/i;

// An allow-list, not quoteLinesOnly's deny-list: it keeps Example and Visual lines, which can contradict each other about one example.
function isExtractionLine(line: string): boolean {
  const body = annotationBody(line);
  return (
    QUOTED_PROSE_LINE_RE.test(body) ||
    CITATION_HEADER_RE.test(body) ||
    EXAMPLE_LINE_RE.test(body) ||
    VISUAL_LINE_RE.test(body) ||
    WORKED_EXAMPLE_CONTENT_HEADER_RE.test(body) ||
    DIAGRAM_DESCRIPTION_HEADER_RE.test(body)
  );
}

export interface ExampleExtractionLine {
  lineNumber: number;
  text: string;
}

export interface ExampleExtractionPayload {
  slicePath: string;
  lines: ExampleExtractionLine[];
  payload: string;
}

// Unanchored on purpose: every allow-list test needs another prefix, so only a mid-line Derived reference can slip through.
const DERIVED_REFERENCE_ANYWHERE_RE = new RegExp(
  DERIVED_LINE_RE.source.replace(/^\^/, ''),
  DERIVED_LINE_RE.flags,
);

export function buildExampleExtractionPayload(slice: {
  path: string;
  text: string;
}): ExampleExtractionPayload {
  const rawLines = slice.text.split('\n');
  const retained: ExampleExtractionLine[] = [];
  rawLines.forEach((rawLine, idx) => {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0 || trimmed.startsWith('#')) return;
    if (isExtractionLine(trimmed)) {
      retained.push({ lineNumber: idx + 1, text: trimmed });
    }
  });

  for (const line of retained) {
    if (DERIVED_REFERENCE_ANYWHERE_RE.test(line.text)) {
      throw new Error(
        `buildExampleExtractionPayload assembled a payload for ${slice.path} that includes a ` +
          `Derived (p.N): reference at line ${line.lineNumber}.\n` +
          `A Derived reference is an ingest-time inference, never directly-quoted worked-example ` +
          `content — the payload construction site, not the prompt text, is where this exclusion ` +
          `is upheld. Fix the inclusion rule; never relax this check to let the reference through.`,
      );
    }
  }

  const payload = [
    EXAMPLE_EXTRACTION_TOKEN,
    `Slice: ${slice.path}`,
    '',
    ...retained.map((l) => `${l.lineNumber}: ${l.text}`),
  ].join('\n');

  return { slicePath: slice.path, lines: retained, payload };
}

// Model-supplied lineNumbers are checked against the lines it was shown, so a fabricated one cannot take another example's id (CR-03).
export function assertValidExampleLineNumbers(
  slice: { path: string; text: string },
  rawEntries: readonly { lineNumber: number }[],
  flagLabel: string,
): void {
  const { lines } = buildExampleExtractionPayload(slice);
  const validLineNumbers = new Set(lines.map((l) => l.lineNumber));
  for (const raw of rawEntries) {
    if (!validLineNumbers.has(raw.lineNumber)) {
      const sorted = [...validLineNumbers].sort((a, b) => a - b);
      throw new Error(
        `${flagLabel} entry at ${slice.path}:${raw.lineNumber} names a lineNumber that ` +
          `buildExampleExtractionPayload never retained for this slice.\n` +
          `Valid line numbers for ${slice.path}: ${sorted.join(', ') || '(none)'}.\n` +
          `lineNumber must be caller-verifiable against the slice's own retained extraction ` +
          `lines — never trusted from the model's return unchecked. Re-dispatch the subagent; ` +
          `writing nothing.`,
      );
    }
  }
}

export const EXAMPLE_TRANSLATION_TOKEN = 'BS-EXAMPLE-TRANSLATE-V1';

export type ApiDeclaration = { text: string } | { unavailable: string };

export interface GameApiSymbol {
  name: string;
  kind: 'function' | 'const' | 'class';
  module: string;
  declaration: ApiDeclaration;
}

export interface GameApiType {
  name: string;
  kind: 'class' | 'interface' | 'type' | 'enum';
  module: string;
  exported: boolean;
  declaration: ApiDeclaration;
}

export interface GameApiSurface {
  projectDir: string;
  testDir: string;
  exportedSymbols: GameApiSymbol[];
  referencedTypes: GameApiType[];
}

type ListedName = Omit<GameApiSymbol, 'declaration'> & { declared?: ts.Symbol };

// srcDir is deliberately not a real path: the compiler reports modules under the path given, so a symlinked project would fall outside it.
interface RulesProgram {
  projectDir: string;
  srcDir: string;
  projectRoots: string[];
  options: ts.CompilerOptions;
  program: ts.Program;
  checker: ts.TypeChecker;
  checkedModules: Set<string>;
  declarations: Map<string, ModuleDeclarations>;
}

type SpecifierTarget = { kind: 'rules'; file: ts.SourceFile } | { kind: 'package' };

function toProjectRelativeModule(rules: RulesProgram, fileName: string): string {
  return relative(rules.projectDir, fileName).split(sep).join('/');
}

async function readGameCompilerOptions(projectDir: string): Promise<ts.CompilerOptions> {
  const configPath = join(projectDir, 'tsconfig.json');
  if (!(await isFile(configPath))) {
    throw new Error(
      `No tsconfig.json in ${projectDir}.\n` +
        `collectGameApiSurface resolves the rules' imports exactly as the game's compiler does, ` +
        `so it reads the game's own tsconfig.json. Every generated game has one; pass the ` +
        `generated project's root directory, or restore its tsconfig.json.`,
    );
  }
  const unrecoverable: ts.Diagnostic[] = [];
  const parsed = ts.getParsedCommandLineOfConfigFile(configPath, undefined, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: (diagnostic) => unrecoverable.push(diagnostic),
  });
  const errors = [...unrecoverable, ...(parsed?.errors ?? [])];
  if (!parsed || errors.length > 0) {
    throw new Error(
      `The tsconfig.json in ${projectDir} could not be read: ` +
        `${errors.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ' ')).join('; ')}\n` +
        `Fix it; the game will not compile with it either.`,
    );
  }
  return parsed.options;
}

async function createRulesProgram(projectDir: string): Promise<RulesProgram> {
  const options: ts.CompilerOptions = {
    ...(await readGameCompilerOptions(projectDir)),
    declaration: true,
    emitDeclarationOnly: true,
    noEmit: false,
    noEmitOnError: false,
    removeComments: true,
    declarationMap: false,
    composite: false,
    incremental: false,
  };
  const compilerProjectDir = resolve(projectDir).split(sep).join('/');
  const srcDir = `${compilerProjectDir}/src/`;
  const projectRoots = [compilerProjectDir, ts.sys.realpath?.(compilerProjectDir) ?? compilerProjectDir];
  const refused = (fileName: string) =>
    projectRoots.some(
      (root) =>
        isSameOrInside(root, fileName) &&
        !isSameOrInside(join(root, 'src'), fileName) &&
        !isSameOrInside(join(root, 'node_modules'), fileName),
    );
  const host = ts.createCompilerHost(options, true);
  const readSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (fileName, ...rest) =>
    refused(fileName) ? undefined : readSourceFile(fileName, ...rest);
  const program = ts.createProgram({
    rootNames: [`${compilerProjectDir}/src/rules/index.ts`],
    options,
    host,
  });
  return {
    projectDir: compilerProjectDir,
    srcDir,
    projectRoots,
    options,
    program,
    checker: program.getTypeChecker(),
    checkedModules: new Set(),
    declarations: new Map(),
  };
}

function resolveSpecifier(
  rules: RulesProgram,
  importer: ts.SourceFile,
  specifier: ts.StringLiteralLike,
): SpecifierTarget {
  const importerModule = toProjectRelativeModule(rules, importer.fileName);
  const tried: string[] = [];
  const { resolvedModule } = ts.resolveModuleName(
    specifier.text,
    importer.fileName,
    rules.options,
    {
      ...ts.sys,
      fileExists: (path) => {
        tried.push(path);
        return ts.sys.fileExists(path);
      },
    },
    undefined,
    undefined,
    rules.program.getModeForUsageLocation(importer, specifier),
  );
  if (!resolvedModule) {
    if (!ts.isExternalModuleNameRelative(specifier.text)) return { kind: 'package' };
    throw new Error(
      `${importerModule} re-exports '${specifier.text}', but no file exists there. Tried: ` +
        `${[...new Set(tried)].map((path) => toProjectRelativeModule(rules, path)).join(', ')}.\n` +
        `Fix the path in ${importerModule}; the game will not compile with it either.`,
    );
  }
  if (resolvedModule.isExternalLibraryImport) return { kind: 'package' };
  const file = rules.program.getSourceFile(resolvedModule.resolvedFileName);
  if (!isSameOrInside(rules.srcDir, resolvedModule.resolvedFileName) || !file) {
    throw new Error(
      `${importerModule} re-exports '${specifier.text}', which is outside src/.\n` +
        `The worked-example API surface lists only the game's own rules under src/. Move that ` +
        `module under src/, or stop re-exporting it from ${importerModule}.`,
    );
  }
  checkReexports(rules, file);
  return { kind: 'rules', file };
}

// Checks every export ... from, because an export * hop is otherwise invisible: the checker folds its names into the re-exporter.
function checkReexports(rules: RulesProgram, module: ts.SourceFile): void {
  if (rules.checkedModules.has(module.fileName)) return;
  rules.checkedModules.add(module.fileName);
  for (const statement of module.statements) {
    if (
      ts.isExportDeclaration(statement) &&
      !statement.isTypeOnly &&
      statement.moduleSpecifier &&
      ts.isStringLiteralLike(statement.moduleSpecifier)
    ) {
      resolveSpecifier(rules, module, statement.moduleSpecifier);
    }
  }
}

function aliasModuleSpecifier(declaration: ts.Declaration): ts.StringLiteralLike | undefined {
  let specifier: ts.Expression | undefined;
  if (ts.isExportSpecifier(declaration)) specifier = declaration.parent.parent.moduleSpecifier;
  else if (ts.isNamespaceExport(declaration)) specifier = declaration.parent.moduleSpecifier;
  else if (ts.isImportSpecifier(declaration)) specifier = declaration.parent.parent.parent.moduleSpecifier;
  else if (ts.isNamespaceImport(declaration)) specifier = declaration.parent.parent.moduleSpecifier;
  else if (ts.isImportClause(declaration)) specifier = declaration.parent.moduleSpecifier;
  return specifier && ts.isStringLiteralLike(specifier) ? specifier : undefined;
}

function bindsModuleOrDefault(declaration: ts.Declaration): boolean {
  if (ts.isImportClause(declaration) || ts.isNamespaceImport(declaration) || ts.isNamespaceExport(declaration)) {
    return true;
  }
  if (ts.isImportSpecifier(declaration) || (ts.isExportSpecifier(declaration) && declaration.parent.parent.moduleSpecifier)) {
    return (declaration.propertyName ?? declaration.name).text === 'default';
  }
  return false;
}

function declaredSymbol(rules: RulesProgram, symbol: ts.Symbol): ListedName | undefined {
  if (!(symbol.flags & ts.SymbolFlags.Value)) return undefined;
  const declaration = symbol.valueDeclaration ?? symbol.declarations![0];
  if (!declaration.getSourceFile().fileName.startsWith(rules.srcDir)) return undefined;
  const kind: GameApiSymbol['kind'] =
    symbol.flags & ts.SymbolFlags.Class ? 'class' : symbol.flags & ts.SymbolFlags.Function ? 'function' : 'const';
  return {
    name: symbol.name,
    kind,
    module: toProjectRelativeModule(rules, declaration.getSourceFile().fileName),
    declared: symbol,
  };
}

function surfaceEntry(rules: RulesProgram, exported: ts.Symbol): ListedName | undefined {
  let current = exported;
  let exportedAs = exported;
  while (current.flags & ts.SymbolFlags.Alias) {
    const declaration = current.declarations![0];
    if (ts.isTypeOnlyImportOrExportDeclaration(declaration)) return undefined;
    const specifier = aliasModuleSpecifier(declaration);
    const importer = declaration.getSourceFile();
    const target = specifier ? resolveSpecifier(rules, importer, specifier) : undefined;
    if (target?.kind === 'package') return undefined;
    if (ts.isExportSpecifier(declaration) || ts.isNamespaceExport(declaration)) exportedAs = current;
    if (bindsModuleOrDefault(declaration)) {
      return {
        name: exportedAs.name,
        kind: 'const',
        module: toProjectRelativeModule(rules, exportedAs.declarations![0].getSourceFile().fileName),
      };
    }
    const next = rules.checker.getImmediateAliasedSymbol(current);
    if (!next?.declarations?.length) {
      const importerModule = toProjectRelativeModule(rules, importer.fileName);
      const importedName =
        ts.isImportSpecifier(declaration) || ts.isExportSpecifier(declaration)
          ? (declaration.propertyName ?? declaration.name).text
          : current.name;
      throw new Error(
        target
          ? `${importerModule} exports '${exportedAs.name}' from '${specifier?.text}', ` +
              `but ${toProjectRelativeModule(rules, target.file.fileName)} exports no '${importedName}'.\n` +
              `Fix the name in ${importerModule}; the game will not compile with it either.`
          : `${importerModule} exports '${exportedAs.name}', but declares no '${importedName}'.\n` +
              `Fix the export list in ${importerModule}; the game will not compile with it either.`,
      );
    }
    current = next;
  }
  return declaredSymbol(rules, current);
}

interface PrintedDeclaration {
  text: string;
  references: ts.Symbol[];
}

type ModuleDeclarations = { byName: Map<string, PrintedDeclaration[]> } | { unavailable: string };

const DECLARATION_PRINTER = ts.createPrinter({ removeComments: true });

function declaredNames(statement: ts.Statement): string[] {
  if (ts.isVariableStatement(statement)) {
    return statement.declarationList.declarations.flatMap((d) => (ts.isIdentifier(d.name) ? [d.name.text] : []));
  }
  const name = (statement as ts.DeclarationStatement).name;
  return name && ts.isIdentifier(name) ? [name.text] : [];
}

function isPrivateOrProtected(declaration: ts.Declaration): boolean {
  const name = (declaration as ts.NamedDeclaration).name;
  return (
    (name !== undefined && ts.isPrivateIdentifier(name)) ||
    (ts.getCombinedModifierFlags(declaration) & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)) !== 0
  );
}

function forTranslator(statement: ts.Statement): ts.Statement {
  if (!ts.isClassDeclaration(statement)) return statement;
  return ts.factory.updateClassDeclaration(
    statement,
    statement.modifiers,
    statement.name,
    statement.typeParameters,
    statement.heritageClauses,
    statement.members.filter((m) => ts.isConstructorDeclaration(m) || !isPrivateOrProtected(m)),
  );
}

function nameParts(node: ts.Node): string[] | undefined {
  if (ts.isIdentifier(node)) return [node.text];
  const [left, right] = ts.isQualifiedName(node)
    ? [node.left, node.right]
    : ts.isPropertyAccessExpression(node)
      ? [node.expression, node.name]
      : [];
  const leftParts = left && nameParts(left);
  return leftParts && right && ts.isIdentifier(right) ? [...leftParts, right.text] : undefined;
}

interface NameReference {
  parts: string[];
  from?: string;
}

function referenceTarget(node: ts.Node): ts.Node | undefined {
  if (ts.isTypeReferenceNode(node)) return node.typeName;
  if (ts.isExpressionWithTypeArguments(node)) return node.expression;
  if (ts.isTypeQueryNode(node)) return node.exprName;
  if (ts.isImportTypeNode(node)) return node.qualifier;
  return undefined;
}

function importTypeModule(node: ts.Node): string | undefined {
  return ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)
    ? node.argument.literal.text
    : undefined;
}

function collectNameReferences(node: ts.Node, references: NameReference[], typeParameters: Set<string>): void {
  if (ts.isTypeParameterDeclaration(node)) typeParameters.add(node.name.text);
  const target = referenceTarget(node);
  const parts = target && nameParts(target);
  if (parts) references.push({ parts, from: importTypeModule(node) });
  ts.forEachChild(node, (child) => collectNameReferences(child, references, typeParameters));
}

function aliasTarget(rules: RulesProgram, symbol: ts.Symbol): ts.Symbol {
  return symbol.flags & ts.SymbolFlags.Alias ? rules.checker.getAliasedSymbol(symbol) : symbol;
}

function exportNamed(rules: RulesProgram, module: ts.Symbol | undefined, name: string): ts.Symbol | undefined {
  return module && rules.checker.getExportsOfModule(module).find((s) => s.name === name);
}

function moduleSymbolOf(rules: RulesProgram, importer: ts.SourceFile, specifier: string): ts.Symbol | undefined {
  const resolved = ts.resolveModuleName(specifier, importer.fileName, rules.options, ts.sys).resolvedModule;
  const target = resolved && rules.program.getSourceFile(resolved.resolvedFileName);
  return target && rules.checker.getSymbolAtLocation(target);
}

function resolveNameReference(rules: RulesProgram, file: ts.SourceFile, reference: NameReference): ts.Symbol | undefined {
  const [first, ...rest] = reference.parts;
  let symbol =
    reference.from === undefined
      ? rules.checker.resolveName(first, file, ts.SymbolFlags.Type | ts.SymbolFlags.Value | ts.SymbolFlags.Namespace, true)
      : exportNamed(rules, moduleSymbolOf(rules, file, reference.from), first);
  for (const part of rest) {
    symbol = symbol && aliasTarget(rules, symbol);
    if (!symbol || !(symbol.flags & ts.SymbolFlags.Module)) break;
    symbol = exportNamed(rules, symbol, part);
  }
  return symbol && aliasTarget(rules, symbol);
}

export function portableMessage(projectRoots: readonly string[], message: string): string {
  return message.replace(/(["'])((?:[A-Za-z]:)?\/[^"']*)\1/g, (_quoted, quote: string, path: string) => {
    const root = projectRoots.find((r) => path.startsWith(`${r}/`));
    const inPackages = path.lastIndexOf('/node_modules/');
    const portable = root
      ? path.slice(root.length + 1)
      : inPackages >= 0
        ? path.slice(inPackages + 1)
        : 'a module outside the project';
    return `${quote}${portable}${quote}`;
  });
}

function moduleDeclarations(rules: RulesProgram, file: ts.SourceFile): ModuleDeclarations {
  const cached = rules.declarations.get(file.fileName);
  if (cached) return cached;
  const module = toProjectRelativeModule(rules, file.fileName);
  let text: string | undefined = file.isDeclarationFile ? file.text : undefined;
  const { diagnostics } = file.isDeclarationFile
    ? { diagnostics: [] }
    : rules.program.emit(file, (_name, written) => (text = written), undefined, true);
  let result: ModuleDeclarations;
  if (diagnostics.length > 0) {
    const reasons = diagnostics.map((d) => diagnosticReason(rules, file, d));
    result = {
      unavailable:
        `the TypeScript compiler cannot write declarations for ${module} (${reasons.join('; ')}). ` +
        `Give what it names a type ${module} can name, and every declaration there is printed.`,
    };
  } else if (text === undefined) {
    result = { unavailable: `the TypeScript compiler wrote no declarations for ${module}.` };
  } else {
    result = { byName: printedByName(rules, file, text) };
  }
  rules.declarations.set(file.fileName, result);
  return result;
}

function diagnosticReason(rules: RulesProgram, file: ts.SourceFile, diagnostic: ts.Diagnostic): string {
  const start = diagnostic.start;
  const statement = start === undefined ? undefined : file.statements.find((s) => s.pos <= start && start < s.end);
  const names = statement ? declaredNames(statement).join(', ') : '';
  return `${names ? `${names}: ` : ''}${portableMessage(rules.projectRoots, ts.flattenDiagnosticMessageText(diagnostic.messageText, ' '))}`;
}

function printedByName(rules: RulesProgram, file: ts.SourceFile, text: string): Map<string, PrintedDeclaration[]> {
  const dts = ts.createSourceFile('declarations.d.ts', text, ts.ScriptTarget.Latest, true);
  const byName = new Map<string, PrintedDeclaration[]>();
  for (const statement of dts.statements) {
    const names = declaredNames(statement);
    if (names.length === 0) continue;
    const node = forTranslator(statement);
    const found: NameReference[] = [];
    const typeParameters = new Set<string>();
    collectNameReferences(node, found, typeParameters);
    const printed: PrintedDeclaration = {
      text: DECLARATION_PRINTER.printNode(ts.EmitHint.Unspecified, node, dts),
      references: found
        .filter((r) => r.from !== undefined || !typeParameters.has(r.parts[0]))
        .flatMap((r) => resolveNameReference(rules, file, r) ?? []),
    };
    for (const name of names) byName.set(name, [...(byName.get(name) ?? []), printed]);
  }
  return byName;
}

function declarationOf(rules: RulesProgram, symbol: ts.Symbol): { declaration: ApiDeclaration; references: ts.Symbol[] } {
  const file = (symbol.valueDeclaration ?? symbol.declarations![0]).getSourceFile();
  const module = moduleDeclarations(rules, file);
  if ('unavailable' in module) return { declaration: module, references: [] };
  const statements = module.byName.get(symbol.name);
  if (!statements) {
    const unavailable = `the TypeScript compiler's declarations for ${toProjectRelativeModule(rules, file.fileName)} declare no ${symbol.name}.`;
    return { declaration: { unavailable }, references: [] };
  }
  return {
    declaration: { text: statements.map((s) => s.text).join('\n') },
    references: statements.flatMap((s) => s.references),
  };
}

function typeEntry(rules: RulesProgram, symbol: ts.Symbol): Omit<GameApiType, 'declaration'> | undefined {
  const declaration = symbol.declarations?.[0];
  if (!declaration?.getSourceFile().fileName.startsWith(rules.srcDir)) return undefined;
  const { flags } = symbol;
  const kind: GameApiType['kind'] | undefined =
    flags & ts.SymbolFlags.Class
      ? 'class'
      : flags & ts.SymbolFlags.Enum
        ? 'enum'
        : flags & ts.SymbolFlags.Interface
          ? 'interface'
          : flags & ts.SymbolFlags.TypeAlias
            ? 'type'
            : undefined;
  if (!kind) return undefined;
  const module = rules.checker.getSymbolAtLocation(declaration.getSourceFile());
  const exported =
    module !== undefined &&
    rules.checker.getExportsOfModule(module).some((s) => s.name === symbol.name && aliasTarget(rules, s) === symbol);
  return { name: symbol.name, kind, module: toProjectRelativeModule(rules, declaration.getSourceFile().fileName), exported };
}

// Code-unit order, not localeCompare: the same tree must give the same payload on every machine.
const byCodeUnits = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const byModuleThenName = (a: { module: string; name: string }, b: { module: string; name: string }): number =>
  byCodeUnits(a.module, b.module) || byCodeUnits(a.name, b.name);

function collectReferencedTypes(rules: RulesProgram, listedReferences: ts.Symbol[], listed: ListedName[]): GameApiType[] {
  const printed = new Set(listed.map((s) => `${s.module}\0${s.name}`));
  const referenced: GameApiType[] = [];
  let references = listedReferences;
  while (references.length > 0) {
    const level = new Map<string, { entry: Omit<GameApiType, 'declaration'>; symbol: ts.Symbol }>();
    for (const symbol of references) {
      const entry = typeEntry(rules, symbol);
      const key = entry && `${entry.module}\0${entry.name}`;
      if (!entry || !key || printed.has(key)) continue;
      printed.add(key);
      level.set(key, { entry, symbol });
    }
    const sorted = [...level.values()].sort((a, b) => byModuleThenName(a.entry, b.entry));
    references = [];
    for (const { entry, symbol } of sorted) {
      const { declaration, references: next } = declarationOf(rules, symbol);
      referenced.push({ ...entry, declaration });
      references.push(...next);
    }
  }
  return referenced;
}

export async function collectGameApiSurface(projectDir: string): Promise<GameApiSurface> {
  const testDir = join(projectDir, 'tests');
  const indexPath = join(projectDir, 'src', 'rules', 'index.ts');
  if (!(await isFile(indexPath))) {
    throw new Error(
      `No src/rules/index.ts in ${projectDir}.\n` +
        `collectGameApiSurface reads the generated game's rules re-export chain; pass the ` +
        `generated project's root directory.`,
    );
  }

  const rules = await createRulesProgram(projectDir);
  const index = rules.program.getRootFileNames()[0];
  const indexFile = rules.program.getSourceFile(index)!;
  checkReexports(rules, indexFile);
  const indexModule = rules.checker.getSymbolAtLocation(indexFile);

  const symbols = new Map<string, ListedName>();
  for (const exported of indexModule ? rules.checker.getExportsOfModule(indexModule) : []) {
    if (exported.name === 'default') continue;
    const symbol = surfaceEntry(rules, exported);
    if (symbol) symbols.set(`${symbol.module}\0${symbol.name}`, symbol);
  }

  const listed = [...symbols.values()].sort(byModuleThenName);
  const listedReferences: ts.Symbol[] = [];
  const exportedSymbols = listed.map(({ declared, ...entry }): GameApiSymbol => {
    if (!declared) {
      const unavailable =
        `${entry.name} binds a whole module or a default export, which has no declaration of its ` +
        `own. Export the names it binds by name from src/rules/index.ts to list their declarations.`;
      return { ...entry, declaration: { unavailable } };
    }
    const { declaration, references } = declarationOf(rules, declared);
    listedReferences.push(...references);
    return { ...entry, declaration };
  });
  const referencedTypes = collectReferencedTypes(rules, listedReferences, listed);
  return { projectDir, testDir, exportedSymbols, referencedTypes };
}

export const TRANSLATION_DECLARATION_BUDGET = 60_000;

export interface CitedLineRange {
  startLine: number;
  endLine: number;
  section?: string;
}

export interface CitedSliceScope {
  wholeSlice: boolean;
  citations: string[];
  lineRanges: CitedLineRange[];
  allCitationsResolved: boolean;
}

export interface DeferredChunkSummary {
  slug: string;
  status: string;
  whatItBuilds: string;
}

export interface ExampleTranslationChunkScope {
  chunkSlug: string;
  whatItBuilds?: string;
  citedScope: CitedSliceScope;
  deferredChunks: DeferredChunkSummary[];
  deferredVariants: string[];
}

function normalizeHeadingTitle(text: string): string {
  return text
    .replace(/`/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function resolveSectionLineRanges(sliceText: string, sectionTitle: string): CitedLineRange[] {
  const rawLines = sliceText.split('\n');
  const headings: { lineNumber: number; level: number; title: string }[] = [];
  for (let i = 0; i < rawLines.length; i++) {
    const match = /^(#{1,6})\s+(.+?)\s*#*$/.exec(rawLines[i].trim());
    if (match) {
      headings.push({ lineNumber: i + 1, level: match[1].length, title: match[2].trim() });
    }
  }
  const exact = headings.filter((h) => h.title === sectionTitle);
  const matches =
    exact.length > 0
      ? exact
      : headings.filter((h) => normalizeHeadingTitle(h.title) === normalizeHeadingTitle(sectionTitle));
  return matches.map((h) => {
    const idx = headings.indexOf(h);
    const next = headings.slice(idx + 1).find((later) => later.level <= h.level);
    const endLine = next ? next.lineNumber - 1 : rawLines.length;
    return { section: sectionTitle, startLine: h.lineNumber, endLine };
  });
}

function citationTail(text: string, afterStart: number): string {
  const lineEndIdx = text.indexOf('\n', afterStart);
  const tail = lineEndIdx === -1 ? text.slice(afterStart) : text.slice(afterStart, lineEndIdx);
  return tail.startsWith('`') ? tail.slice(1) : tail;
}

function lineCitation(tail: string): { raw: string; range: CitedLineRange } | null {
  const lineMatch = /^:(\d+)(?:[-–](\d+))?/.exec(tail);
  if (!lineMatch) return null;
  const startLine = Number(lineMatch[1]);
  const endLine = lineMatch[2] !== undefined ? Number(lineMatch[2]) : startLine;
  const raw = lineMatch[2] !== undefined ? `:${startLine}-${endLine}` : `:${startLine}`;
  return { raw, range: { startLine: Math.min(startLine, endLine), endLine: Math.max(startLine, endLine) } };
}

function sectionCitations(tail: string): string[] {
  const sectionTokenRe = /^\s*(?:,\s*)?§\s*["“']([^"”'\n]+)["”']/;
  const titles: string[] = [];
  let remaining = tail;
  for (let secMatch = sectionTokenRe.exec(remaining); secMatch; secMatch = sectionTokenRe.exec(remaining)) {
    titles.push(secMatch[1].trim());
    remaining = remaining.slice(secMatch[0].length);
  }
  return titles;
}

function parseSliceCitationsFromText(
  text: string,
  slicePath: string,
): { found: boolean; hasBareCitation: boolean; sections: string[]; explicitRanges: CitedLineRange[]; citations: string[] } {
  const escaped = escapeRegExp(slicePath);
  const pathRe = new RegExp(`${escaped}(?![A-Za-z0-9._-])`, 'g');
  const sections: string[] = [];
  const explicitRanges: CitedLineRange[] = [];
  const citations: string[] = [];
  let found = false;
  let hasBareCitation = false;
  const cite = (raw: string, onNew: () => void) => {
    if (citations.includes(raw)) return;
    citations.push(raw);
    onNew();
  };

  for (const match of text.matchAll(pathRe)) {
    found = true;
    const tail = citationTail(text, (match.index ?? 0) + match[0].length);
    const line = lineCitation(tail);
    if (line) {
      cite(line.raw, () => explicitRanges.push(line.range));
      continue;
    }
    const titles = sectionCitations(tail);
    if (titles.length === 0) hasBareCitation = true;
    for (const title of titles) cite(`§"${title}"`, () => sections.push(title));
  }

  return { found, hasBareCitation, sections, explicitRanges, citations };
}

export function resolveCitedSliceScope(
  citationSources: readonly string[],
  slicePath: string,
  sliceText: string,
): CitedSliceScope {
  for (const source of citationSources) {
    if (!source) continue;
    const parsed = parseSliceCitationsFromText(source, slicePath);
    if (!parsed.found) continue;
    if (parsed.hasBareCitation || parsed.citations.length === 0) {
      return { wholeSlice: true, citations: [], lineRanges: [], allCitationsResolved: false };
    }
    const lineRanges: CitedLineRange[] = [...parsed.explicitRanges];
    let allResolved = true;
    for (const section of parsed.sections) {
      const resolved = resolveSectionLineRanges(sliceText, section);
      if (resolved.length === 0) {
        allResolved = false;
      } else {
        lineRanges.push(...resolved);
      }
    }
    lineRanges.sort((a, b) => a.startLine - b.startLine || a.endLine - b.endLine);
    return {
      wholeSlice: false,
      citations: parsed.citations,
      lineRanges,
      allCitationsResolved: allResolved,
    };
  }
  return { wholeSlice: true, citations: [], lineRanges: [], allCitationsResolved: false };
}

function citedScopeLines(spec: WorkedExampleSpec, chunkScope: ExampleTranslationChunkScope): string[] {
  const { citedScope } = chunkScope;
  if (citedScope.wholeSlice) return [`Cited scope in ${spec.slicePath}: whole slice.`];
  const formattedRanges = citedScope.lineRanges.map((r) =>
    r.section ? `§"${r.section}" (lines ${r.startLine}-${r.endLine})` : `lines ${r.startLine}-${r.endLine}`,
  );
  const lines = [
    `Cited sections of ${spec.slicePath} for ${chunkScope.chunkSlug}: ` +
      `${formattedRanges.length > 0 ? formattedRanges.join(', ') : citedScope.citations.join(', ')}`,
  ];
  if (citedScope.allCitationsResolved && citedScope.lineRanges.length > 0) {
    const inside = citedScope.lineRanges.some((r) => spec.lineNumber >= r.startLine && spec.lineNumber <= r.endLine);
    lines.push(
      `Example location: line ${spec.lineNumber} is ${inside ? 'INSIDE' : 'OUTSIDE'} ${chunkScope.chunkSlug}'s cited section(s) of ${spec.slicePath}.`,
    );
  }
  return lines;
}

function deferredScopeLines(chunkScope: ExampleTranslationChunkScope): string[] {
  const lines: string[] = [];
  if (chunkScope.deferredChunks.length > 0) {
    lines.push(`Later unbuilt chunks (mechanics deferred out of ${chunkScope.chunkSlug}):`);
    for (const deferred of chunkScope.deferredChunks) {
      lines.push(deferred.whatItBuilds ? `- ${deferred.slug} (${deferred.status}): ${deferred.whatItBuilds}` : `- ${deferred.slug} (${deferred.status})`);
    }
  }
  if (chunkScope.deferredVariants.length > 0) {
    lines.push('Deferred variants (out of scope):', ...chunkScope.deferredVariants.map((variant) => `- ${variant}`));
  }
  return lines;
}

function formatChunkScopeLines(spec: WorkedExampleSpec, chunkScope: ExampleTranslationChunkScope): string[] {
  return [
    `Chunk scope (--chunk ${chunkScope.chunkSlug}):`,
    `Current chunk: ${chunkScope.chunkSlug}`,
    ...(chunkScope.whatItBuilds ? [`What this chunk builds: ${chunkScope.whatItBuilds}`] : []),
    ...citedScopeLines(spec, chunkScope),
    ...deferredScopeLines(chunkScope),
    `Deferred-chunk rule: if this worked example tests a rule or mechanic explicitly deferred to a ` +
      `later unbuilt chunk above (or lies outside ${chunkScope.chunkSlug}'s cited sections and exercises ` +
      `unbuilt later-chunk behavior — even when underlying decks, discards, or stat trackers already ` +
      `exist in the exported API surface), return verdictHint "unexecutable" with unexecutableReason ` +
      `"deferred-to-later-chunk" and testCode "". Do NOT write a test asserting unbuilt later-chunk behavior.`,
  ];
}

// Never carries test text: a translator that sees an existing test writes agreement with it, not a test of the example.
export function buildExampleTranslationPayload(
  spec: WorkedExampleSpec,
  api: GameApiSurface,
  chunkScope?: ExampleTranslationChunkScope,
): string {
  let budget = TRANSLATION_DECLARATION_BUDGET;
  const reasonsPrinted = new Map<string, string>();
  const entryLines = (entry: GameApiSymbol | GameApiType): string[] => {
    const header = `- ${entry.name} (${entry.kind}, ${entry.module}${'exported' in entry && !entry.exported ? ', not exported' : ''})`;
    const { declaration } = entry;
    const firstWithReason = 'unavailable' in declaration ? reasonsPrinted.get(declaration.unavailable) : undefined;
    if (firstWithReason) return [header, `    declaration unavailable: the same reason as ${firstWithReason} above.`];
    const body = 'text' in declaration ? declaration.text : `declaration unavailable: ${declaration.unavailable}`;
    if (body.length > budget) {
      budget = 0;
      return [header, `    declaration omitted: the ${TRANSLATION_DECLARATION_BUDGET}-character declaration budget is spent.`];
    }
    budget -= body.length;
    if ('unavailable' in declaration) reasonsPrinted.set(declaration.unavailable, entry.name);
    return [header, ...body.split('\n').map((line) => `    ${line}`)];
  };
  const symbolLines = api.exportedSymbols.flatMap(entryLines);
  const typeLines = api.referencedTypes.flatMap(entryLines);

  const targetGuidance =
    spec.kind === 'predicate'
      ? 'This is a PREDICATE example. Translate it as a direct call on an exported function below ' +
        'that decides it, with plain argument values of its declared types built from Setup, or, ' +
        'when no function decides it, through a table: start table(game, { seats, data }) from ' +
        "'@boardsmith/engine/stepped/testing' at a position where a move is accepted (played.play) or refused " +
        '(played.refusal) only as the definition holds, and assert against Expected.'
      : 'This is a TRANSITION example. Translate it as a table test: start ' +
        "table(game, { seats, data }) from '@boardsmith/engine/stepped/testing' with data a literal holding the " +
        "position Setup describes (every field of the game's state), play the move this example " +
        "names with played.play(seat, '<move>', { <picks> }) using the move and pick names in game's " +
        'declaration, and assert Expected on played.data or played.view(seat).data.';

  const lines = [
    EXAMPLE_TRANSLATION_TOKEN,
    `Slice: ${spec.slicePath}:${spec.lineNumber} (${spec.pageCitation})`,
    `Kind: ${spec.kind}`,
    '',
    'Worked example (verbatim source text):',
    spec.sourceText,
    '',
    `Setup: ${spec.setup}`,
    ...(spec.kind === 'transition' ? [`Action: ${spec.action}`] : []),
    `Expected: ${spec.expected}`,
    '',
    targetGuidance,
    '',
    `Project exported API surface (src/ only, ${api.exportedSymbols.length} symbol(s); this listing is ` +
      `mechanical, not curated for this example — not every symbol below is relevant). Under each ` +
      `symbol is its declaration as the TypeScript compiler writes it in a .d.ts file: signatures ` +
      `and types, never implementations:`,
    ...symbolLines,
    '',
    `Types those declarations reference, declared under src/ (${api.referencedTypes.length} type(s), ` +
      `nearest first). A type from a package or the standard library is named above but not ` +
      `declared here. A type marked "not exported" cannot be imported: build a value of its shape:`,
    ...typeLines,
    '',
    `Declarations are printed in the order above until ${TRANSLATION_DECLARATION_BUDGET} characters ` +
      `of them have been printed; every later one says "declaration omitted". "declaration ` +
      `unavailable" gives the reason the compiler could not write one. When the example needs a ` +
      `symbol, or a type, whose declaration is omitted or unavailable, return verdictHint ` +
      `"unexecutable" with unexecutableReason "missing-api-declaration" — never guess a signature.`,
    '',
    'Import paths: every module above is given relative to the project root (e.g. ' +
      '"src/rules/index.ts"). Your `imports` will be hoisted into a generated file that always ' +
      'lives two nested directories below the project root — under the project\'s own test ' +
      'directory, inside its "examples" subdirectory — one level deeper than a hand-written ' +
      'single-directory test file. Write each import relative to THAT depth: a module at ' +
      '"src/rules/index.ts" imports as "../../src/rules/index.js" from the generated file, never ' +
      '"../src/rules/index.js" (the shallower depth a sibling hand-written test would use). ' +
      'Getting this prefix wrong is the single most common way an otherwise-correct translation ' +
      'fails to even load.',
    '',
    ...(chunkScope ? [...formatChunkScopeLines(spec, chunkScope), ''] : []),
    'If no viable target exists in the exported surface above for this example, return ' +
      'verdictHint "unexecutable" with a named unexecutableReason — never force a mismatched ' +
      'target and never silently drop the example.',
  ];

  return lines.join('\n');
}
