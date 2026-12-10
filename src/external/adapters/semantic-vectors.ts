import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { SearchableTool } from '../domain/tool-search.js';
import { BGE_SMALL, inTurn, type RatelModules, SEMANTIC_VERSION, semanticDir } from './semantic-fetch.js';

/**
 * The embeddings kept on disk: one .rat1 file for every tool and skill that was ever ranked by meaning, each under the
 * hash of its text. So a start with the same tools makes no embedding call, a changed tool is embedded alone, and the
 * same tool in two lists is embedded once. The file's name is the hash of the SDK, the model, its revision and the
 * query prefix: another Beluga with another one starts a new file.
 */

/** What Ratel embeds, named by its own content. */
export interface EmbeddedText {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly inputSchema: unknown;
  readonly outputSchema: object;
}

/** Saved after each part, so turning Beluga off doesn't lose a long first time. */
const PART = 100;
/** With this many more than asked for, the file starts again with only what is asked for: old texts are never asked for again. */
const KEPT_MAX = 10_000;

export function embeddedText(tool: SearchableTool): EmbeddedText {
  const text = { name: tool.name, description: tool.description, inputSchema: tool.inputSchema ?? {}, outputSchema: {} };
  return { id: `t${createHash('sha256').update(JSON.stringify(text)).digest('hex').slice(0, 32)}`, ...text };
}

export class VectorFile {
  private readonly dir: string;
  private readonly name: string;

  constructor(
    private readonly ratel: RatelModules,
    private readonly embedding: object,
    private readonly home: string | undefined,
  ) {
    this.dir = semanticDir(home);
    this.name = `tools-${createHash('sha256').update(JSON.stringify([SEMANTIC_VERSION, BGE_SMALL.id, BGE_SMALL.revision, BGE_SMALL.queryPrefix])).digest('hex').slice(0, 16)}`;
  }

  /** The file with at least these in it; undefined when there are none. */
  async with(texts: readonly EmbeddedText[]): Promise<string | undefined> {
    if (!texts.length) return undefined;
    // One part at a time, so the other feature's work gets its turn.
    while (await inTurn(this.home, () => this.addPart(texts)));
    return this.file;
  }

  private get file(): string {
    return path.join(this.dir, `${this.name}.rat1`);
  }

  /** Embeds the next ones that are missing. False: none are. */
  private async addPart(texts: readonly EmbeddedText[]): Promise<boolean> {
    this.ratel.removed?.throwIfAborted();
    const kept = await this.kept();
    const missing = texts.filter((t) => !kept.has(t.id));
    if (!missing.length) return false;
    mkdirSync(this.dir, { recursive: true });
    const next = `${this.file}.part`;
    const fresh = kept.size > KEPT_MAX + texts.length;
    const part = fresh ? texts.slice(0, PART) : missing.slice(0, PART);
    await this.ratel.experimentalBuildEmbeddingArtifact({ output: next, embedding: this.embedding, tools: part });
    this.ratel.removed?.throwIfAborted();
    const ids = part.map((t) => t.id);
    if (kept.size && !fresh) {
      await writeFile(next, this.ratel.mergeEmbeddingArtifacts([await readFile(this.file), await readFile(next)]));
      ids.unshift(...kept);
    }
    const list: KeptList = { sha256: hashOf(await readFile(next)), ids };
    await rename(next, this.file);
    await writeFile(this.list, JSON.stringify(list));
    for (const old of readdirSync(this.dir)) if (/^tools-.*\.(rat1|json)$/.test(old) && !old.startsWith(this.name)) await rm(path.join(this.dir, old), { force: true });
    return true;
  }

  private get list(): string {
    return path.join(this.dir, `${this.name}.json`);
  }

  /** The texts in the file, by their ids. None when the file isn't the one its list was written for (a stop in between, a change on disk): it's made again. */
  private async kept(): Promise<ReadonlySet<string>> {
    if (!existsSync(this.file)) return new Set();
    const list = await readFile(this.list, 'utf8').then((text) => JSON.parse(text) as Partial<KeptList>).catch(() => undefined);
    return new Set(Array.isArray(list?.ids) && list.sha256 === hashOf(await readFile(this.file)) ? list.ids : []);
  }
}

interface KeptList {
  readonly sha256: string;
  readonly ids: readonly string[];
}

const hashOf = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');
