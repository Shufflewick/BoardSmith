// A game compiles boardsmith/testing without Node types, so package.json imports serve this declaration in place of the .node.ts source (#411).

export function importProjectTestUtils(): Promise<typeof import('@vue/test-utils')>;
