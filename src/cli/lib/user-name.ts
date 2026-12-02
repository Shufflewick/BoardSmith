// A typed identity is refused when it is not a name, never resolved as a path, which would scaffold a package named after a path (#240).

// Tighter than npm: toPascalCase builds class names from it, so a leading digit, space or dot would emit TypeScript that does not parse.
const GAME_NAME = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

const MAX_GAME_NAME_LENGTH = 214;

const PATH_SEPARATOR = /[/\\]/;

function suggestGameName(name: string): string | undefined {
  // No suggestion for a name not starting with a letter: turning 7-wonders into wonders proposes a different game.
  if (!/^[A-Za-z]/.test(name)) return undefined;

  const kebab = name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-+$/, '');
  return GAME_NAME.test(kebab) ? kebab : undefined;
}

export function assertBareName(label: string, value: string, remedy: string): void {
  if (value.trim() === '') {
    throw new Error(`${label} is empty.\n${remedy}`);
  }
  const isPath =
    PATH_SEPARATOR.test(value) ||
    value === '.' ||
    value === '..' ||
    value.startsWith('~');
  if (isPath) {
    throw new Error(`${label} "${value}" is a path, not a name.\n${remedy}`);
  }
}

export function assertGameName(name: string): void {
  if (name.startsWith('@')) {
    const bare = suggestGameName(name.split('/').pop() ?? '');
    throw new Error(
      `"${name}" is not a valid game name: a game name is not npm-scoped.\n` +
        `The name is the game's identifier on the platform and the name of the ` +
        `directory init creates, and neither carries a scope.\n` +
        `Pass the bare name instead, and add a scope to package.json yourself if you ` +
        `ever publish this project to npm.` +
        (bare === undefined ? '' : `\nTry: boardsmith init ${bare}`),
    );
  }

  assertBareName(
    '<name>',
    name,
    'init always creates the project as a new directory in the directory you run it from, ' +
      'and <name> is that directory AND the package name, so it cannot be a path.\n' +
      'Change to the directory the project should live in, then pass a bare name:\n' +
      '  cd <the-parent-directory>\n' +
      '  boardsmith init my-game --without-rulebook',
  );

  if (name.length > MAX_GAME_NAME_LENGTH) {
    throw new Error(
      `That game name is ${name.length} characters long, and a name becomes an npm ` +
        `package name, which may be at most ${MAX_GAME_NAME_LENGTH}.\n` +
        `Pass a shorter name.`,
    );
  }

  if (!GAME_NAME.test(name)) {
    const suggestion = suggestGameName(name);
    throw new Error(
      `"${name}" is not a valid game name.\n` +
        `A game name is kebab-case: lowercase letters, digits and single hyphens, ` +
        `starting with a letter (go-fish, hex, doom-machine).\n` +
        `It becomes the project directory, the package name in package.json, the game's ` +
        `identifier in boardsmith.json and the prefix of the generated TypeScript ` +
        `classes, so every character has to be legal in all four.` +
        (suggestion === undefined ? '' : `\nTry: boardsmith init ${suggestion}`),
    );
  }
}
