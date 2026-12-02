import { promises as fs } from 'node:fs';
import { sha256Hex } from '../lib/hash.js';
import { dirname, join } from 'node:path';
import { DESIGN_DIR, resolveDesignRelative } from '../lib/project-paths.js';
import { renderIndex } from './ingest-archive.js';
import { skillMarkdown } from '../slash-command/skill-markdown.test-helper.js';

interface DesignProjectFixtures {
  makeProject(files: Record<string, string>): Promise<string>;
  writeJson(name: string, value: unknown): Promise<string>;
}

// Read on each call, not captured: a suite assigns its temp tree in a beforeEach that runs after this.
export function designProjectFixtures(tree: () => string): DesignProjectFixtures {
  return {
    async makeProject(files) {
      const project = join(tree(), 'project');
      for (const [relPath, text] of Object.entries(files)) {
        const full = resolveDesignRelative(project, relPath);
        await fs.mkdir(dirname(full), { recursive: true });
        await fs.writeFile(full, text);
      }
      return project;
    },
    async writeJson(name, value) {
      const filePath = join(tree(), name);
      await fs.writeFile(filePath, JSON.stringify(value, null, 2));
      return filePath;
    },
  };
}

interface ArchivedSource {
  bytes: Buffer;
  hash: string;
  archivedPath: string;
}

export async function archiveRulebookSource(project: string): Promise<ArchivedSource> {
  const rulebookDir = join(project, DESIGN_DIR, 'rulebook');
  await fs.mkdir(rulebookDir, { recursive: true });
  const bytes = Buffer.from('%PDF-1.4 fake rulebook bytes\n');
  const hash = sha256Hex(bytes);
  const archivedPath = 'rulebook/source/rules.pdf';
  await fs.writeFile(
    join(rulebookDir, 'INDEX.md'),
    renderIndex({
      gameName: 'game',
      edition: 'First Printing 2020',
      archivedPath,
      sourceHash: hash,
      transcribed: '2026-07-28',
    }),
  );
  await fs.mkdir(dirname(join(project, DESIGN_DIR, archivedPath)), { recursive: true });
  await fs.writeFile(join(project, DESIGN_DIR, archivedPath), bytes);
  return { bytes, hash, archivedPath };
}

const INTERPRETATION_PLACEHOLDER = [
  '1. **<!-- claim text -->**',
  '   > <!-- the exact source text, copied character for character -->',
  '   Source: <!-- <file> §"<heading>", or <file>:<line>-<line> for code -->',
].join('\n');

export async function readChunkTemplate(): Promise<string> {
  return skillMarkdown('bs/templates/CHUNK.template.md');
}

export function withInterpretation(text: string, interpretation: string): string {
  if (!text.includes(INTERPRETATION_PLACEHOLDER)) {
    throw new Error(
      'CHUNK.template.md no longer carries the placeholder claim this fixture replaces. ' +
        'Update INTERPRETATION_PLACEHOLDER in design-project.test-helper.ts to match the template.',
    );
  }
  return text.replace(INTERPRETATION_PLACEHOLDER, () => interpretation);
}

export async function writeChunk(project: string, slug: string, text: string): Promise<string> {
  const chunkDir = join(project, DESIGN_DIR, 'chunks', slug);
  await fs.mkdir(chunkDir, { recursive: true });
  const chunkPath = join(chunkDir, 'CHUNK.md');
  await fs.writeFile(chunkPath, text);
  return chunkPath;
}
