// One parser serves read and write, so an objective one of them can see is always one the other can (#523).
import ts from 'typescript';
import type { ObjectiveWeight } from './types.js';

interface WeightInSource extends ObjectiveWeight {
  start: number;
  end: number;
}

export function readObjectiveWeights(source: string): ObjectiveWeight[] {
  return weightsInSource(source).map(({ id, weight }) => ({ id, weight }));
}

export interface UpdateWeightsOptions {
  evolutionStats?: {
    generations: number;
    population: number;
    initialWinRate: number;
    finalWinRate: number;
  };
}

export function updateBotWeights(
  source: string,
  weights: ObjectiveWeight[],
  options: UpdateWeightsOptions = {},
): string {
  const found = weightsInSource(source);
  const known = new Set(found.map((w) => w.id));
  const missing = weights.filter((w) => !known.has(w.id)).map((w) => `'${w.id}'`);
  if (missing.length > 0) {
    throw new Error(
      `Cannot write the evolved weights back: bot.ts has no objective ${missing.join(', ')}. ` +
        'Was bot.ts edited while the evolution ran?',
    );
  }

  const weightById = new Map(weights.map((w) => [w.id, w.weight]));
  let result = source;
  // From the end, so each replacement leaves the earlier ranges where they were.
  for (const literal of [...found].reverse()) {
    const weight = weightById.get(literal.id);
    if (weight === undefined) continue;
    result = result.slice(0, literal.start) + String(weight) + result.slice(literal.end);
  }

  if (options.evolutionStats) {
    result = withEvolutionMetadata(result, options.evolutionStats);
  }
  return result;
}

function weightsInSource(source: string): WeightInSource[] {
  const file = ts.createSourceFile('bot.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const found: WeightInSource[] = [];

  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAssignment(node) && ts.isObjectLiteralExpression(node.initializer)) {
      const objective = objectiveIn(node, file);
      if (objective) found.push(objective);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);

  const ids = found.map((w) => w.id);
  const repeated = [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))];
  if (repeated.length > 0) {
    throw new Error(
      `bot.ts declares the objective ${repeated.map((id) => `'${id}'`).join(', ')} more than once, so there ` +
        'is no one weight to tune for it. Give each objective its own id.',
    );
  }
  return found;
}

function objectiveIn(property: ts.PropertyAssignment, file: ts.SourceFile): WeightInSource | undefined {
  const members = (property.initializer as ts.ObjectLiteralExpression).properties;
  const named = (name: string) => members.find((m) => m.name !== undefined && propertyName(m.name) === name);
  const weight = named('weight');
  if (!named('checker') || !weight || !ts.isPropertyAssignment(weight)) return undefined;

  const id = propertyName(property.name);
  if (id === undefined) return undefined;

  const value = numberLiteral(weight.initializer);
  if (value === undefined) {
    throw new Error(
      `The weight of objective '${id}' in bot.ts is \`${weight.initializer.getText(file)}\`, not a number. ` +
        'evolve-bot-weights can only tune weights written as numbers, such as `weight: 5`.',
    );
  }
  return { id, weight: value, start: weight.initializer.getStart(file), end: weight.initializer.getEnd() };
}

function propertyName(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) return name.text;
  if (ts.isNoSubstitutionTemplateLiteral(name)) return name.text;
  return undefined;
}

function numberLiteral(expression: ts.Expression): number | undefined {
  if (ts.isNumericLiteral(expression)) return Number(expression.text);
  if (
    ts.isPrefixUnaryExpression(expression) &&
    expression.operator === ts.SyntaxKind.MinusToken &&
    ts.isNumericLiteral(expression.operand)
  ) {
    return -Number(expression.operand.text);
  }
  return undefined;
}

function withEvolutionMetadata(source: string, stats: NonNullable<UpdateWeightsOptions['evolutionStats']>): string {
  const metadataComment = [
    `//`,
    `// Weight Evolution (${new Date().toISOString().split('T')[0]}):`,
    `//   Generations: ${stats.generations}`,
    `//   Population: ${stats.population}`,
    `//   Initial win rate: ${(stats.initialWinRate * 100).toFixed(1)}%`,
    `//   Final win rate: ${(stats.finalWinRate * 100).toFixed(1)}%`,
    `//   Improvement: ${((stats.finalWinRate - stats.initialWinRate) * 100).toFixed(1)}%`,
    `//`,
  ].join('\n');

  const previousBlock = /^\/\/\n\/\/ Weight Evolution \(\d{4}-\d{2}-\d{2}\):\n(?:\/\/ .*\n)*\/\/\n/m;
  if (previousBlock.test(source)) return source.replace(previousBlock, metadataComment + '\n');
  const file = ts.createSourceFile('bot.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const anchor = file.statements.find(ts.isImportDeclaration) ?? file.statements[0];
  const at = anchor ? anchor.getStart(file) : file.end;
  return source.slice(0, at) + metadataComment + '\n' + source.slice(at);
}
