import { readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import picomatch from 'picomatch';
import ts from 'typescript';
import { parse as parseSfc } from 'vue/compiler-sfc';

// Links the files this reads, so `vitest run --changed` reruns its users when one changes; nothing loads (#1504).
import.meta.glob(['/src/**/*.{ts,vue}', '/package.json']);

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const VUE_MACROS = new Set(['defineProps', 'defineEmits', 'defineSlots', 'defineModel']);

function packedBy(files) {
  const globs = (entries) => entries.flatMap((entry) => [entry, `${entry}/**`]);
  const included = picomatch(globs(files.filter((entry) => !entry.startsWith('!'))));
  const excluded = picomatch(globs(files.filter((entry) => entry.startsWith('!')).map((entry) => entry.slice(1))));
  return (path) => included(path) && !excluded(path);
}

// Blanking keeps every offset the file's own, so a block found here is found at the same place in the file.
export function vueAsScript(text) {
  const { descriptor } = parseSfc(text);
  const blanked = text.replace(/[^\n]/g, ' ').split('');
  for (const block of [descriptor.script, descriptor.scriptSetup]) {
    if (block) blanked.splice(block.loc.start.offset, block.content.length, ...block.content.split(''));
  }
  return blanked.join('');
}

function createProgram(entrypoints) {
  const { config } = ts.readConfigFile(join(ROOT, 'tsconfig.json'), ts.sys.readFile);
  const { options } = ts.parseJsonConfigFileContent(config, ts.sys, ROOT);
  const host = ts.createCompilerHost(options, true);
  const getSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (fileName, languageVersion, ...rest) =>
    fileName.endsWith('.vue')
      ? ts.createSourceFile(fileName, vueAsScript(readFileSync(fileName, 'utf-8')), languageVersion, true, ts.ScriptKind.TS)
      : getSourceFile(fileName, languageVersion, ...rest);
  host.resolveModuleNameLiterals = (literals, containingFile, redirect, compilerOptions) =>
    literals.map(({ text }) =>
      text.endsWith('.vue') && text.startsWith('.')
        ? { resolvedModule: { resolvedFileName: resolve(dirname(containingFile), text), extension: ts.Extension.Ts } }
        : ts.resolveModuleName(text, containingFile, compilerOptions, host, undefined, redirect),
    );
  return ts.createProgram(entrypoints, options, host);
}

function jsDocHolder(node) {
  return ts.isVariableDeclaration(node) && ts.isVariableStatement(node.parent.parent) ? node.parent.parent : node;
}

function unwrapExpression(node) {
  let expression = node;
  while (expression && (ts.isAsExpression(expression) || ts.isSatisfiesExpression(expression) || ts.isParenthesizedExpression(expression))) {
    expression = expression.expression;
  }
  return expression;
}

// Map<repository path, Array<{ pos, end }>> of the JSDoc a game author sees as hover text, by #1889's definition of public.
export function publicJsDocBlocks() {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf-8'));
  const isPacked = packedBy(pkg.files);
  const entrypoints = Object.values(pkg.exports).flatMap((target) => (typeof target === 'object' && target.types ? [join(ROOT, target.types)] : []));
  const program = createProgram(entrypoints);
  const checker = program.getTypeChecker();

  const publicNodes = new Set();
  const seenTypes = new Set();
  const seenVue = new Set();
  const queue = [];

  const fileOf = (node) => relative(ROOT, node.getSourceFile().fileName).split(sep).join('/');
  const addNode = (node) => {
    if (!node || publicNodes.has(node) || node.getSourceFile().fileName.includes(`${sep}node_modules${sep}`) || !isPacked(fileOf(node))) return;
    publicNodes.add(node);
    queue.push(node);
  };

  const addVueComponent = (path) => {
    if (seenVue.has(path)) return;
    seenVue.add(path);
    const source = program.getSourceFile(path);
    if (!source) throw new Error(`${relative(ROOT, path)} is exported as a component but the TypeScript program did not load it; check the import path.`);
    const module = checker.getSymbolAtLocation(source);
    if (module) checker.getExportsOfModule(module).forEach(addSymbol);
    const visit = (node) => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
        if (VUE_MACROS.has(node.expression.text)) node.typeArguments?.forEach(addTypeNode);
        const exposed = unwrapExpression(node.arguments[0]);
        if (node.expression.text === 'defineExpose' && exposed && ts.isObjectLiteralExpression(exposed)) exposed.properties.forEach(addNode);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  };

  // An alias that imports a Vue file's default export makes that component public.
  const noteVueDefault = (alias) => {
    for (const declaration of alias.declarations ?? []) {
      const clause = ts.isImportClause(declaration) ? declaration : undefined;
      const specifier = ts.isImportSpecifier(declaration) || ts.isExportSpecifier(declaration) ? declaration : undefined;
      const module = clause?.parent.moduleSpecifier ?? (ts.isExportSpecifier(declaration) ? declaration.parent.parent.moduleSpecifier : specifier?.parent.parent.parent.moduleSpecifier);
      const imported = clause ? 'default' : (specifier?.propertyName ?? specifier?.name)?.text;
      if (module && ts.isStringLiteral(module) && module.text.startsWith('.') && module.text.endsWith('.vue') && imported === 'default') {
        addVueComponent(resolve(dirname(declaration.getSourceFile().fileName), module.text));
      }
    }
  };

  function addSymbol(symbol) {
    let target = symbol;
    while (target && target.flags & ts.SymbolFlags.Alias) {
      noteVueDefault(target);
      const next = checker.getImmediateAliasedSymbol(target);
      if (!next || next === target) break;
      target = next;
    }
    if (target && !(target.flags & ts.SymbolFlags.Alias)) target.declarations?.forEach(addNode);
  }

  function addType(type) {
    if (!type || seenTypes.has(type)) return;
    seenTypes.add(type);
    if (type.aliasSymbol) addSymbol(type.aliasSymbol);
    type.aliasTypeArguments?.forEach(addType);
    if (type.isUnionOrIntersection()) type.types.forEach(addType);
    const symbol = type.getSymbol();
    if (symbol && symbol.flags & (ts.SymbolFlags.TypeLiteral | ts.SymbolFlags.ObjectLiteral)) {
      for (const property of checker.getPropertiesOfType(type)) property.declarations?.forEach(addNode);
    } else if (symbol) {
      addSymbol(symbol);
    }
    if (type.flags & ts.TypeFlags.Object && type.objectFlags & ts.ObjectFlags.Reference) checker.getTypeArguments(type).forEach(addType);
  }

  function addTypeNode(node) {
    if (!node) return;
    if (ts.isTypeReferenceNode(node)) addSymbol(checker.getSymbolAtLocation(node.typeName));
    else if (ts.isExpressionWithTypeArguments(node)) addSymbol(checker.getSymbolAtLocation(node.expression));
    else if (ts.isTypeQueryNode(node)) addSymbol(checker.getSymbolAtLocation(node.exprName));
    else if (ts.isImportTypeNode(node)) addType(checker.getTypeFromTypeNode(node));
    else if (ts.isTypeLiteralNode(node) || ts.isFunctionTypeNode(node) || ts.isConstructorTypeNode(node)) {
      addNode(node);
      return;
    }
    ts.forEachChild(node, addTypeNode);
  }

  function addSignature(node) {
    node.typeParameters?.forEach(addTypeNode);
    node.parameters.filter((parameter) => !isPrivate(parameter)).forEach(addNode);
    addTypeNode(node.type);
    if (!node.type && node.body) {
      const signature = checker.getSignatureFromDeclaration(node);
      if (signature) addType(checker.getReturnTypeOfSignature(signature));
    }
  }

  function addValue(initializer) {
    const value = unwrapExpression(initializer);
    if (!value) return;
    if (ts.isObjectLiteralExpression(value)) value.properties.forEach(addNode);
    else if (ts.isFunctionLike(value)) addSignature(value);
  }

  const isPrivate = (member) =>
    (member.name && ts.isPrivateIdentifier(member.name)) || ts.getCombinedModifierFlags(member) & ts.ModifierFlags.Private;

  function expand(node) {
    if (ts.isClassLike(node) || ts.isInterfaceDeclaration(node)) {
      node.typeParameters?.forEach(addTypeNode);
      node.heritageClauses?.forEach((clause) => clause.types.forEach(addTypeNode));
      node.members.filter((member) => !isPrivate(member)).forEach(addNode);
    } else if (ts.isTypeLiteralNode(node)) {
      node.members.forEach(addNode);
    } else if (ts.isTypeAliasDeclaration(node)) {
      node.typeParameters?.forEach(addTypeNode);
      addTypeNode(node.type);
    } else if (ts.isEnumDeclaration(node)) {
      node.members.forEach(addNode);
    } else if (ts.isModuleDeclaration(node)) {
      if (node.body && ts.isModuleBlock(node.body)) {
        for (const statement of node.body.statements) {
          if (ts.isVariableStatement(statement)) statement.declarationList.declarations.forEach(addNode);
          else addNode(statement);
        }
      }
    } else if (ts.isFunctionLike(node)) {
      const name = 'name' in node && node.name ? checker.getSymbolAtLocation(node.name) : undefined;
      name?.declarations?.filter((overload) => overload.kind === node.kind).forEach(addNode);
      addSignature(node);
    } else if (ts.isVariableDeclaration(node) || ts.isPropertyDeclaration(node) || ts.isPropertySignature(node) || ts.isParameter(node) || ts.isPropertyAssignment(node)) {
      addTypeNode(node.type);
      addValue(node.initializer);
    } else if (ts.isIndexSignatureDeclaration(node)) {
      addTypeNode(node.type);
    } else if (ts.isExportAssignment(node)) {
      addValue(node.expression);
      if (ts.isIdentifier(node.expression)) addSymbol(checker.getSymbolAtLocation(node.expression));
    } else if (ts.isTypeParameterDeclaration(node)) {
      addTypeNode(node.constraint);
      addTypeNode(node.default);
    }
  }

  for (const entrypoint of entrypoints) {
    const module = checker.getSymbolAtLocation(program.getSourceFile(entrypoint));
    if (module) checker.getExportsOfModule(module).forEach(addSymbol);
  }
  while (queue.length > 0) expand(queue.pop());

  const blocks = new Map();
  for (const node of publicNodes) {
    const docs = jsDocHolder(node).jsDoc;
    if (!docs?.length) continue;
    const last = docs[docs.length - 1];
    const path = fileOf(node);
    if (!blocks.has(path)) blocks.set(path, []);
    if (!blocks.get(path).some((block) => block.pos === last.pos)) blocks.get(path).push({ pos: last.pos, end: last.end });
  }
  return blocks;
}
