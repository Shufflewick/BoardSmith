import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

import type { PersistCommit } from '../persistence/index.js';
import type { TableRequest, TableResult } from '../server/table.js';
import type { WorldActionFact, WorldChildAnswer, WorldChildHost, WorldChildRequest, WorldFingerprint } from '../server/world.js';
import type { parseExecutorOp } from '../session/parse-executor-op.js';
import type { buildExternalReport } from '../session/external-report.js';
import type { ExecutorOp, OpResultFor, StateEnvelope } from '../session/stateless-ops.js';
import type { SeatView } from '../session/utils.js';
import type { ViewPatch } from '../session/view-patch.js';
import type { SoloHostMessage, SoloPageMessage, TableHostMessage, TablePageMessage, TutorialHostMessage, TutorialPageMessage } from '../ui/tableProtocol.js';
import type { WorldHostMessage, WorldUiMessage } from '../ui/world/worldProtocol.js';
import type { WORLD_ENGINE_METHODS, WorldCommand, WorldCommandResult, WorldRefusalCode } from '../world/index.js';

// Every shape that crosses the wire between a game's bundle and the platform. The fingerprint is this interface, expanded.
interface PlatformProtocol {
  executorOp: ExecutorOp;
  parseExecutorOp: typeof parseExecutorOp;
  buildExternalReport: typeof buildExternalReport;
  opResult: OpResultFor<ExecutorOp['type']>;
  stateEnvelope: StateEnvelope;
  seatView: SeatView;
  viewPatch: ViewPatch;
  persistCommit: PersistCommit;
  worldEngineMethods: typeof WORLD_ENGINE_METHODS;
  worldCommand: WorldCommand;
  worldCommandResult: WorldCommandResult;
  worldRefusalCode: WorldRefusalCode;
  worldHostMessage: WorldHostMessage;
  worldUiMessage: WorldUiMessage;
  tableHostMessage: TableHostMessage;
  tablePageMessage: TablePageMessage;
  tutorialHostMessage: TutorialHostMessage;
  tutorialPageMessage: TutorialPageMessage;
  soloHostMessage: SoloHostMessage;
  soloPageMessage: SoloPageMessage;
  tableRequest: TableRequest;
  tableResult: TableResult;
  worldChildHost: WorldChildHost;
  worldChildRequest: WorldChildRequest;
  worldChildAnswer: WorldChildAnswer;
  worldActionFact: WorldActionFact;
  worldFingerprint: WorldFingerprint;
}

// Engine internals the platform carries without reading: a snapshot it stores and hands back (#1947), a bot's position it passes to a search run on the same bundle, and the bundle's own external work.
const OPAQUE: ReadonlySet<string> = new Set(['GameStateSnapshot', 'SearchPosition', 'ExternalWork']);

// A view's top level is what the platform reads; what the game puts below it is the game's own business.
const TOP_LEVEL_ONLY: ReadonlySet<string> = new Set(['PlayerGameState', 'PublicFlowState']);

const SOURCE = fileURLToPath(import.meta.url);
const ROOT = dirname(dirname(dirname(SOURCE)));

function protocolType(source: string, name: string): { checker: ts.TypeChecker; program: ts.Program; type: ts.Type } {
  const config = ts.readConfigFile(join(ROOT, 'tsconfig.json'), ts.sys.readFile);
  const { options } = ts.parseJsonConfigFileContent(config.config, ts.sys, ROOT);
  const program = ts.createProgram([source], { ...options, noEmit: true });
  const checker = program.getTypeChecker();
  const file = program.getSourceFile(source);
  // A type that stops resolving reads as any, which would fingerprint as a shape nobody wrote.
  const errors = file === undefined ? [] : program.getSemanticDiagnostics(file);
  if (errors.length > 0) {
    const messages = errors.map((error) => ts.flattenDiagnosticMessageText(error.messageText, '\n'));
    throw new Error(`The ${name} fingerprint cannot read ${source}: ${messages.join('; ')}`);
  }
  const declaration = file
    ?.statements.find((statement): statement is ts.InterfaceDeclaration =>
      ts.isInterfaceDeclaration(statement) && statement.name.text === name);
  if (declaration === undefined) {
    throw new Error(`The ${name} fingerprint cannot find the ${name} interface in ${source}.`);
  }
  return { checker, program, type: checker.getTypeAtLocation(declaration.name) };
}

function nameOf(type: ts.Type): string | undefined {
  return type.aliasSymbol?.name ?? (type.symbol?.name.startsWith('__') ? undefined : type.symbol?.name);
}

function describer(checker: ts.TypeChecker, program: ts.Program): (type: ts.Type) => string {
  // A library class or interface is named rather than expanded, so a TypeScript upgrade cannot move the hash; Record and Readonly still expand.
  const libraryInterface = (type: ts.Type): boolean =>
    (type.symbol?.flags ?? 0) & (ts.SymbolFlags.Class | ts.SymbolFlags.Interface)
      ? (type.symbol.declarations ?? []).some((declaration) => program.isSourceFileDefaultLibrary(declaration.getSourceFile()))
      : false;

  // A union alias loses its name inside a wider union (`snapshot?: GameStateSnapshot`), so its members are matched instead.
  const opaqueUnions = program.getSourceFiles()
    .filter((file) => !program.isSourceFileDefaultLibrary(file) && !file.fileName.includes('/node_modules/'))
    .flatMap((file) => file.statements.filter(ts.isTypeAliasDeclaration).filter((alias) => OPAQUE.has(alias.name.text)))
    .map((alias) => ({ name: alias.name.text, type: checker.getTypeAtLocation(alias.name) }))
    .filter((alias): alias is { name: string; type: ts.UnionType } => alias.type.isUnion());

  function union(type: ts.UnionType, stack: readonly ts.Type[]): string {
    let rest = type.types;
    const named: string[] = [];
    for (const opaque of opaqueUnions) {
      if (!opaque.type.types.every((member) => rest.includes(member))) continue;
      rest = rest.filter((member) => !opaque.type.types.includes(member));
      named.push(`opaque ${opaque.name}`);
    }
    return [...new Set([...named, ...rest.map((member) => describe(member, stack))])].sort().join(' | ');
  }

  function shallow(type: ts.Type): string {
    if (type.isUnion()) return [...new Set(type.types.map(shallow))].sort().join(' | ');
    if (type.flags & ts.TypeFlags.Object) return checker.isArrayType(type) || checker.isTupleType(type) ? 'array' : 'object';
    return describe(type, []);
  }

  function members(type: ts.Type, each: (property: ts.Type) => string): string {
    const properties = checker
      .getPropertiesOfType(type)
      .map((property) => {
        const optional = property.flags & ts.SymbolFlags.Optional ? '?' : '';
        return `${property.name}${optional}: ${each(checker.getTypeOfSymbol(property))}`;
      })
      .sort();
    const indexes = checker
      .getIndexInfosOfType(type)
      .map((info) => `[${checker.typeToString(info.keyType)}]: ${each(info.type)}`)
      .sort();
    const signature = (prefix: string) => (described: ts.Signature) => {
      const parameters = described.parameters.map((parameter) => {
        const declaration = parameter.valueDeclaration;
        const rest = declaration !== undefined && ts.isParameter(declaration) && declaration.dotDotDotToken ? '...' : '';
        const optional = declaration !== undefined && ts.isParameter(declaration) && checker.isOptionalParameter(declaration) ? '?' : '';
        return `${rest}${each(checker.getTypeOfSymbol(parameter))}${optional}`;
      });
      return `${prefix}(${parameters.join(', ')}) => ${each(described.getReturnType())}`;
    };
    const calls = [
      ...type.getCallSignatures().map(signature('')),
      ...type.getConstructSignatures().map(signature('new ')),
    ];
    return `{${[...calls, ...indexes, ...properties].join('; ')}}`;
  }

  function tuple(type: ts.TypeReference, each: (member: ts.Type) => string): string {
    const flags = (type.target as ts.TupleType).elementFlags;
    const elements = checker.getTypeArguments(type).map((element, index) =>
      `${flags[index]! & ts.ElementFlags.Rest ? '...' : ''}${each(element)}${flags[index]! & ts.ElementFlags.Optional ? '?' : ''}`);
    return `[${elements.join(', ')}]`;
  }

  // What a type reads as without expanding its members, or undefined when it has members to expand.
  function leaf(type: ts.Type, stack: readonly ts.Type[], name: string | undefined): string | undefined {
    const seen = stack.indexOf(type);
    if (seen !== -1) return `<cycle ${stack.length - seen}>`;
    if (name !== undefined && OPAQUE.has(name)) return `opaque ${name}`;
    return valueLeaf(type, stack);
  }

  function valueLeaf(type: ts.Type, stack: readonly ts.Type[]): string | undefined {
    if (type.isStringLiteral() || type.isNumberLiteral()) return JSON.stringify(type.value);
    if (type.isUnion()) return union(type, stack);
    if (!(type.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection))) return checker.typeToString(type);
    if (libraryInterface(type) && !checker.isArrayType(type)) return checker.typeToString(type);
    return undefined;
  }

  function describe(type: ts.Type, stack: readonly ts.Type[]): string {
    const name = nameOf(type);
    const described = leaf(type, stack, name);
    if (described !== undefined) return described;
    const inner = [...stack, type];
    const each = (member: ts.Type) => describe(member, inner);
    if (checker.isArrayType(type)) return `Array<${each(checker.getTypeArguments(type as ts.TypeReference)[0]!)}>`;
    if (checker.isTupleType(type)) return tuple(type as ts.TypeReference, each);
    return members(type, name !== undefined && TOP_LEVEL_ONLY.has(name) ? shallow : each);
  }

  return (type) => describe(type, []);
}

// Each field of the interface called `name` declared in `source`, expanding every type it reaches.
export function describeMembers(source: string, name: 'PlatformProtocol' | 'RealtimeProtocol' | 'RulesWire'): Record<string, string> {
  const { checker, program, type } = protocolType(source, name);
  const describe = describer(checker, program);
  return Object.fromEntries(checker.getPropertiesOfType(type).map((property) => {
    const optional = property.flags & ts.SymbolFlags.Optional ? '?' : '';
    return [property.name, `${optional}${describe(checker.getTypeOfSymbol(property))}`];
  }));
}

// Reads the interface called `name` declared in `source`, expanding every type its fields reach.
export function describeProtocol(source: string, name: 'PlatformProtocol' | 'RealtimeProtocol'): string {
  return Object.entries(describeMembers(source, name))
    .map(([member, described]) => `${member}: ${described}`)
    .sort()
    .join('\n');
}

export function computeProtocolHash(): string {
  return createHash('sha256').update(describeProtocol(SOURCE, 'PlatformProtocol')).digest('hex');
}
