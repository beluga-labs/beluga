import type { SearchableTool } from '../../external/domain/tool-search.js';
import type { CatalogEntry } from '../catalog.js';

/**
 * The text a capability is ranked by. Names, descriptions and schemas are written by the people behind
 * each server: they are only words to rank here, cut to a length, so none of them can fill the memory
 * or win by being long. Pure.
 */

const NAME_MAX = 200;
const DESCRIPTION_MAX = 2_000;
/** Characters of a schema's names and words, and how deep they're looked for. */
const SCHEMA_MAX = 4_000;
const SCHEMA_DEPTH = 8;

export function rankedText(entry: CatalogEntry): SearchableTool & { readonly id: string } {
  return {
    id: entry.id,
    // The server's name says what the tool is about: `create_issue` of Linear.
    name: (entry.server ? `${entry.server} ${entry.name}` : entry.name).slice(0, NAME_MAX),
    description: entry.description.slice(0, DESCRIPTION_MAX),
    inputSchema: cut(entry.inputSchema ?? {}, { left: SCHEMA_MAX }, SCHEMA_DEPTH) ?? {},
  };
}

/** The same value with no more text in it than is left, and nothing below the depth. */
function cut(value: unknown, room: { left: number }, depth: number): unknown {
  if (typeof value === 'string') {
    const kept = value.slice(0, Math.max(0, room.left));
    room.left -= value.length;
    return kept;
  }
  if (!value || typeof value !== 'object') return value;
  if (depth === 0 || room.left <= 0) return undefined;
  if (Array.isArray(value)) return value.flatMap((v) => (room.left > 0 ? [cut(v, room, depth - 1)] : [])).filter((v) => v !== undefined);
  const out: Array<[string, unknown]> = [];
  for (const [key, v] of Object.entries(value)) {
    room.left -= key.length;
    if (room.left <= 0) break;
    const kept = cut(v, room, depth - 1);
    if (kept !== undefined) out.push([key, kept]);
  }
  return Object.fromEntries(out);
}
