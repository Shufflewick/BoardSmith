import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));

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

function describer(checker: ts.TypeChecker, program: ts.Program): (type: ts.Type) => string {
  // A library class or interface is named rather than expanded, so a TypeScript upgrade cannot move the hash; Record and Readonly still expand.
  const libraryInterface = (type: ts.Type): boolean =>
    (type.symbol?.flags ?? 0) & (ts.SymbolFlags.Class | ts.SymbolFlags.Interface)
      ? (type.symbol.declarations ?? []).some((declaration) => program.isSourceFileDefaultLibrary(declaration.getSourceFile()))
      : false;

  function union(type: ts.UnionType, stack: readonly ts.Type[]): string {
    return [...new Set(type.types.map((member) => describe(member, stack)))].sort().join(' | ');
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
  function leaf(type: ts.Type, stack: readonly ts.Type[]): string | undefined {
    const seen = stack.indexOf(type);
    if (seen !== -1) return `<cycle ${stack.length - seen}>`;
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
    const described = leaf(type, stack);
    if (described !== undefined) return described;
    const inner = [...stack, type];
    const each = (member: ts.Type) => describe(member, inner);
    if (checker.isArrayType(type)) return `Array<${each(checker.getTypeArguments(type as ts.TypeReference)[0]!)}>`;
    if (checker.isTupleType(type)) return tuple(type as ts.TypeReference, each);
    return members(type, each);
  }

  return (type) => describe(type, []);
}

// Each field of the interface called `name` declared in `source`, expanding every type it reaches.
export function describeMembers(source: string, name: 'RealtimeProtocol' | 'PageFormat' | 'RulesWire'): Record<string, string> {
  const { checker, program, type } = protocolType(source, name);
  const describe = describer(checker, program);
  return Object.fromEntries(checker.getPropertiesOfType(type).map((property) => {
    const optional = property.flags & ts.SymbolFlags.Optional ? '?' : '';
    return [property.name, `${optional}${describe(checker.getTypeOfSymbol(property))}`];
  }));
}

// Reads the interface called `name` declared in `source`, expanding every type its fields reach.
export function describeProtocol(source: string, name: 'RealtimeProtocol' | 'PageFormat'): string {
  return Object.entries(describeMembers(source, name))
    .map(([member, described]) => `${member}: ${described}`)
    .sort()
    .join('\n');
}
