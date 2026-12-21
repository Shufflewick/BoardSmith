import { constants as fsConstants, promises as fs } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { posixRelative } from './posix-path.js';
import { projectGitNames, projectGitOutput } from './git-output.js';
import { DESIGN_DIR, RULEBOOK_DIR } from './project-paths.js';
import { readIfExists } from './read-if-exists.js';

export const PIPELINE_LINK = 'node_modules/.bin/boardsmith-pipeline';

export const PIPELINE_NOT_LINKED =
  'boardsmith is installed but node_modules/.bin has no boardsmith-pipeline command, as in a project installed before BoardSmith had one. ' +
  'Run npm rebuild boardsmith to link it; unlike npm install, it leaves package-lock.json alone.';

// A hook because every prompt-based way to make ingest run the synthesis was skipped; it fixes and stages, never failing a commit.
export const INGEST_PRE_COMMIT_HOOK = `#!/bin/sh
# BoardSmith ingest synthesis — installed by \`boardsmith init\`.
#
# Fills ${DESIGN_DIR}/${RULEBOOK_DIR}/INDEX.md's "## Open Rules Gaps" section from the slice files and
# relabels Derived (p.N): lines that are pure presentation description as Visual (p.N):.
#
# This runs here, rather than as a step in the bs- ingest skill, because thirteen attempts to
# have the ingest session invoke it were all skipped on live runs. A hook is not chosen by the
# model. See src/cli/lib/ingest-hook.ts for the full history.
#
# Safe on every commit: a no-op until rulebook slices exist, idempotent afterwards, and never
# fatal — a project must not become uncommittable because this could not run.

set -u

RULEBOOK="${DESIGN_DIR}/${RULEBOOK_DIR}"

# Nothing to synthesize until transcription has produced slices and the index scaffold exists.
[ -f "$RULEBOOK/INDEX.md" ] || exit 0
if ! ls "$RULEBOOK"/*.md >/dev/null 2>&1; then exit 0
fi
SLICES=$(ls "$RULEBOOK"/*.md 2>/dev/null | grep -v 'INDEX.md$' | grep -v '00-visual-survey.md$' | head -1)
[ -n "$SLICES" ] || exit 0

# The project's own install, run directly: npx would take seconds just to find it missing.
PIPELINE=${PIPELINE_LINK}
if [ ! -x "$PIPELINE" ] && [ -d node_modules/boardsmith ]; then
  echo "boardsmith: ingest synthesis skipped: ${PIPELINE_NOT_LINKED}" >&2
  exit 0
fi
CHANGED=$(mktemp) || exit 0
if [ ! -x "$PIPELINE" ] || ! "$PIPELINE" ingest-gaps --print-changed >"$CHANGED" 2>/dev/null; then
  rm -f "$CHANGED"
  echo "boardsmith: ingest synthesis skipped (could not run 'boardsmith-pipeline ingest-gaps')." >&2
  echo "boardsmith: run it manually before relying on $RULEBOOK/INDEX.md." >&2
  exit 0
fi

# Include the corrections in THIS commit rather than leaving them dirty afterwards. Only the files
# ingest-gaps changed: a slice the designer is still editing must not be swept into the commit.
[ -s "$CHANGED" ] && xargs -0 git add -- <"$CHANGED" >/dev/null 2>&1
rm -f "$CHANGED"

exit 0
`;

export type IngestHook =
  | { state: 'no-git' }
  | { state: 'git-failed'; reason: string }
  | HookAt<'outside' | 'in-project' | 'tracked' | 'missing' | 'current' | 'stale' | 'not-executable' | 'foreign' | 'unreadable'>;

export type IngestHookTrouble =
  | Exclude<IngestHook, { state: 'missing' | 'current' | 'stale' }>
  | HookAt<'unwritable' | 'not-owner'>;

type HookAt<State> = State extends string ? { state: State; path: string; absolute: string } : never;

function gitReason(error: unknown): string {
  const said = (error as { stderr?: string }).stderr || (error instanceof Error ? error.message : String(error));
  return said.replace(/\.$/, '');
}

async function ignored(project: string, path: string): Promise<boolean> {
  try {
    await projectGitOutput(project, ['check-ignore', '--no-index', '-q', '--', path]);
    return true;
  } catch (error) {
    if ((error as { code?: unknown }).code === 1) return false;
    throw error;
  }
}

async function tracked(project: string, path: string): Promise<boolean> {
  return (await projectGitNames(project, ['--literal-pathspecs', 'ls-files', '--', path])).length > 0;
}

// A hook outside project and git folder may be a machine-wide hooksPath, and one in the project git does not ignore would be committed (#1301).
export async function ingestHookState(projectPath: string): Promise<IngestHook> {
  const place = await hookPlace(projectPath);
  if (place.state !== 'found') return place;
  const { path, absolute } = place;
  let existing: string | undefined;
  let executable: boolean;
  try {
    existing = await readIfExists(absolute, (p) => fs.readFile(p, 'utf-8'));
    if (existing === undefined) return { state: 'missing', path, absolute };
    executable = await isExecutable(absolute);
  } catch {
    return { state: 'unreadable', path, absolute };
  }
  if (!existing.includes('BoardSmith ingest synthesis')) return { state: 'foreign', path, absolute };
  if (!executable) return { state: 'not-executable', path, absolute };
  return { state: existing === INGEST_PRE_COMMIT_HOOK ? 'current' : 'stale', path, absolute };
}

async function hookPlace(
  projectPath: string,
): Promise<
  { state: 'found'; path: string; absolute: string } | Extract<IngestHook, { state: 'no-git' | 'git-failed' | 'outside' | 'in-project' | 'tracked' | 'unreadable' }>
> {
  try {
    await fs.access(join(projectPath, '.git'));
  } catch {
    return { state: 'no-git' };
  }
  // Git names real paths, so the project's must be real too, or every relative path runs through `..` (#1301).
  const project = await fs.realpath(projectPath);
  let commonDir: string;
  let hookPath: string;
  try {
    [commonDir, hookPath] = (await projectGitOutput(project, ['rev-parse', '--git-common-dir', '--git-path', 'hooks/pre-commit'])).trim().split('\n');
  } catch (error) {
    return { state: 'git-failed', reason: gitReason(error) };
  }
  let absolute: string;
  let gitFolder: string;
  try {
    absolute = await landing(resolve(project, hookPath));
    gitFolder = await landing(resolve(project, commonDir));
  } catch {
    absolute = resolve(project, hookPath);
    return { state: 'unreadable', path: shown(project, absolute), absolute };
  }
  const path = shown(project, absolute);
  if (contains(gitFolder, absolute)) return { state: 'found', path, absolute };
  if (!contains(project, absolute)) return { state: 'outside', path: absolute, absolute };
  try {
    if (await tracked(project, path)) return { state: 'tracked', path, absolute };
    return { state: (await ignored(project, path)) ? 'found' : 'in-project', path, absolute };
  } catch (error) {
    return { state: 'git-failed', reason: gitReason(error) };
  }
}

function shown(project: string, absolute: string): string {
  const rel = posixRelative(project, absolute);
  return isAbsolute(rel) ? absolute : rel;
}

async function landing(path: string): Promise<string> {
  try {
    return await fs.realpath(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const target = await fs.readlink(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT' || error.code === 'EINVAL') return undefined;
    throw error;
  });
  if (target !== undefined) return landing(resolve(await landing(dirname(path)), target));
  return join(await landing(dirname(path)), basename(path));
}

function contains(folder: string, file: string): boolean {
  const rel = relative(folder, file);
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

// On Windows X_OK only checks the file exists, so a hook there is never wrongly not executable.
async function isExecutable(file: string): Promise<boolean> {
  try {
    await fs.access(file, fsConstants.X_OK);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EACCES') return false;
    throw error;
  }
}

export type IngestHookInstall = { result: 'installed'; path: string } | { result: 'skipped'; hook: IngestHookTrouble };

export async function installIngestHook(projectPath: string): Promise<IngestHookInstall> {
  const hook = await ingestHookState(projectPath);
  if (hook.state !== 'missing' && hook.state !== 'stale' && hook.state !== 'current' && hook.state !== 'not-executable') {
    return { result: 'skipped', hook };
  }
  return writeHook(hook.path, hook.absolute);
}

async function writeHook(path: string, absolute: string): Promise<IngestHookInstall> {
  const skipped = (state: 'unwritable' | 'not-owner' | 'not-executable'): IngestHookInstall => ({ result: 'skipped', hook: { state, path, absolute } });
  try {
    await fs.mkdir(dirname(absolute), { recursive: true });
    await fs.writeFile(absolute, INGEST_PRE_COMMIT_HOOK, { mode: 0o755 });
  } catch {
    return skipped('unwritable');
  }
  try {
    // writeFile's mode is ignored when the file already exists, and only its owner may change it.
    if (!(await isExecutable(absolute))) await fs.chmod(absolute, 0o755);
    // A filesystem that keeps no mode bits takes the chmod and changes nothing (#1301).
    return (await isExecutable(absolute)) ? { result: 'installed', path } : skipped('not-executable');
  } catch (error) {
    return skipped((error as NodeJS.ErrnoException).code === 'EPERM' ? 'not-owner' : 'unwritable');
  }
}

const BY_HAND = 'or run npx --no-install boardsmith-pipeline ingest-gaps yourself after transcription.';

const ADVICE: { [S in IngestHookTrouble['state']]: (hook: Extract<IngestHookTrouble, { state: S }>) => string } = {
  'no-git': () =>
    `This folder has no git repository, so the ingest pre-commit hook is not installed. Run git init, then npx --no-install boardsmith-pipeline doctor --fix, ${BY_HAND}`,
  'git-failed': (hook) =>
    `Could not check the ingest pre-commit hook: ${hook.reason}. Fix what git reports, then run npx --no-install boardsmith-pipeline doctor --fix, ${BY_HAND}`,
  'in-project': (hook) =>
    `Left ${hook.path} alone: git runs hooks from a folder inside this project that git does not ignore (core.hooksPath), ` +
    `so a hook written there would be committed and shared with everyone, and the ingest hook is not installed. ` +
    `If that folder is meant to stay out of git, add it to .gitignore and run npx --no-install boardsmith-pipeline doctor --fix, ${BY_HAND}`,
  tracked: (hook) =>
    `Left ${hook.path} alone: git runs it as the pre-commit hook and it is committed to this project, ` +
    `so a change to it would be shared with everyone, and the ingest hook is not installed. ` +
    `If its folder is meant to stay out of git, add it to .gitignore, run git rm --cached ${hook.path}, then npx --no-install boardsmith-pipeline doctor --fix, ${BY_HAND}`,
  outside: (hook) =>
    `Left ${hook.path} alone: git runs hooks from a folder outside this project, which other repositories may share, ` +
    `so the ingest hook is not installed. Run npx --no-install boardsmith-pipeline ingest-gaps yourself after transcription.`,
  foreign: (hook) =>
    `Left ${hook.path} alone: BoardSmith did not write it, so the ingest hook is not installed. To use BoardSmith's, ` +
    `move your commands elsewhere, delete ${hook.path} and run npx --no-install boardsmith-pipeline doctor --fix, ${BY_HAND}`,
  unreadable: (hook) =>
    `Left ${hook.path} alone: could not read it, so BoardSmith cannot tell whether it wrote it, and the ingest hook is not installed. ` +
    `Check that you can read it, then run npx --no-install boardsmith-pipeline doctor --fix, ${BY_HAND}`,
  unwritable: (hook) =>
    `Could not write ${hook.path}, so the ingest hook is not installed. Check that you can write to its folder, then run npx --no-install boardsmith-pipeline doctor --fix, ${BY_HAND}`,
  'not-owner': (hook) =>
    `Could not make ${hook.path} executable: it belongs to another user, so git skips it. ` +
    `Ask them to make it executable or delete it, then run npx --no-install boardsmith-pipeline doctor --fix, ${BY_HAND}`,
  'not-executable': (hook) =>
    `Wrote ${hook.path}, but git skips it: its execute bit did not take, as on a filesystem that keeps no permissions or is mounted noexec. ` +
    `Move the project to a filesystem that lets files run, ${BY_HAND}`,
};

export function ingestHookAdvice(hook: IngestHookTrouble): string {
  // TypeScript cannot pair a union member with its own entry, so the lookup is widened.
  return (ADVICE[hook.state] as (hook: IngestHookTrouble) => string)(hook);
}
