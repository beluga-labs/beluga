import type { Loaded } from '../ports/load-log.js';
import { capabilityOf, isToolUse } from './capability.js';

/**
 * What Claude Code writes in a conversation about what it gave the model: the names of the tools
 * it left for later (`deferred_tools_delta`), each server's instructions (`mcp_instructions_delta`)
 * and the skills with their descriptions (`skill_listing`). Names and lengths are taken, no text. Pure.
 */
type Json = { readonly [key: string]: unknown };
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

export function loadedOf(attachment: Json, at: number, servers: readonly string[]): Loaded | undefined {
  switch (attachment.type) {
    case 'deferred_tools_delta': {
      const tools = new Map<string, string[]>();
      for (const name of strings(attachment.addedNames)) {
        const c = capabilityOf(name, undefined, servers);
        if (c?.server && isToolUse(c.id)) tools.set(c.server, [...(tools.get(c.server) ?? []), c.name]);
      }
      return tools.size ? { at, servers: [...tools].map(([name, t]) => ({ name, tools: t })), skills: [] } : undefined;
    }
    case 'mcp_instructions_delta': {
      const blocks = strings(attachment.addedBlocks);
      const said = strings(attachment.addedNames).flatMap((name, i) => (blocks[i] !== undefined ? [{ name, instructions: blocks[i].length }] : []));
      return said.length ? { at, servers: said, skills: [] } : undefined;
    }
    case 'skill_listing': {
      const skills = listed(typeof attachment.content === 'string' ? attachment.content : '', strings(attachment.names));
      return skills.length ? { at, servers: [], skills } : undefined;
    }
    default:
      return undefined;
  }
}

/** Each skill's part of the list: from its `- name` to the next one's (a description can have lines of its own). */
function listed(content: string, names: readonly string[]): Loaded['skills'] {
  const starts = names
    .flatMap((name) => {
      const i = content.startsWith(`- ${name}`) ? 0 : content.indexOf(`\n- ${name}`) + 1;
      return i > 0 || content.startsWith(`- ${name}`) ? [{ name, i }] : [];
    })
    .sort((a, b) => a.i - b.i);
  return starts.map(({ name, i }, n) => ({ name, chars: (starts[n + 1]?.i ?? content.length) - i }));
}
