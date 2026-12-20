export function staticName(key: unknown, computed: unknown): string | undefined {
  const node = key as { type?: string; name?: string; value?: unknown } | undefined;
  if (node?.type === 'Identifier' && !computed) return node.name;
  if (node?.type === 'Literal' && typeof node.value === 'string') return node.value;
  return undefined;
}
