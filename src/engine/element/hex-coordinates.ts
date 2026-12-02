export function hexCoordinateNames(grid: { $qCoord?: unknown; $rCoord?: unknown }): [string, string] {
  return [(grid.$qCoord as string | undefined) ?? 'q', (grid.$rCoord as string | undefined) ?? 'r'];
}
