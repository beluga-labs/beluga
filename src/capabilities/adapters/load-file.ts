import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { fold, serverKey } from '../domain/capability.js';
import type { LoadLog, Loaded, LoadedServer, LoadedSkill } from '../ports/load-log.js';

/** ~/.beluga/capability-loads.json: names, sizes and dates, readable only by you. */

const MAX_PER_AGENT = 2_000;
const MAX_TOOLS = 1_000;

const Server = z.object({ name: z.string(), first: z.number(), last: z.number(), tools: z.array(z.string()), instructions: z.number().optional() });
const Skill = z.object({ name: z.string(), first: z.number(), last: z.number(), chars: z.number() });
const Agent = z.object({ servers: z.record(z.string(), Server), skills: z.record(z.string(), Skill) });
const Schema = z.object({ v: z.literal(1), agents: z.record(z.string(), Agent) });

interface Kept {
  readonly servers: Map<string, LoadedServer>;
  readonly skills: Map<string, LoadedSkill>;
}

export class LoadFile implements LoadLog {
  private readonly agents = new Map<string, Kept>();
  private changed = false;

  /** null: only in memory (the demo, tests). */
  constructor(private readonly file: string | null) {
    if (file === null) return;
    try {
      const { agents } = Schema.parse(JSON.parse(readFileSync(file, 'utf8')));
      for (const [runtime, a] of Object.entries(agents)) this.agents.set(runtime, { servers: new Map(Object.entries(a.servers)), skills: new Map(Object.entries(a.skills)) });
    } catch {
      // None yet, or cut off: it fills again from the next conversations.
    }
  }

  add(runtime: string, loaded: Loaded): void {
    const { at } = loaded;
    const kept = this.of(runtime);
    for (const s of loaded.servers) {
      const key = serverKey(s.name);
      const had = kept.servers.get(key);
      if (!had && kept.servers.size >= MAX_PER_AGENT) continue;
      const newest = !had || at >= had.last;
      const tools = s.tools?.length ? [...new Set([...(had?.tools ?? []), ...s.tools])].slice(0, MAX_TOOLS) : (had?.tools ?? []);
      const instructions = s.instructions !== undefined && (newest || had.instructions === undefined) ? s.instructions : had?.instructions;
      kept.servers.set(key, { name: newest ? s.name : had.name, first: Math.min(at, had?.first ?? at), last: Math.max(at, had?.last ?? at), tools, ...(instructions !== undefined ? { instructions } : {}) });
      this.changed = true;
    }
    for (const s of loaded.skills) {
      const key = fold(s.name);
      const had = kept.skills.get(key);
      if (!had && kept.skills.size >= MAX_PER_AGENT) continue;
      const newest = !had || at >= had.last;
      kept.skills.set(key, { name: s.name, first: Math.min(at, had?.first ?? at), last: Math.max(at, had?.last ?? at), chars: newest ? s.chars : had.chars });
      this.changed = true;
    }
  }

  servers(runtime: string): ReadonlyMap<string, LoadedServer> {
    return this.of(runtime).servers;
  }

  skills(runtime: string): ReadonlyMap<string, LoadedSkill> {
    return this.of(runtime).skills;
  }

  flush(): boolean {
    if (this.file === null || !this.changed) return true;
    try {
      mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.${process.pid}.tmp`;
      const agents = Object.fromEntries([...this.agents].map(([runtime, a]) => [runtime, { servers: Object.fromEntries(a.servers), skills: Object.fromEntries(a.skills) }]));
      writeFileSync(tmp, JSON.stringify({ v: 1, agents }), { mode: 0o600 });
      renameSync(tmp, this.file);
      this.changed = false;
      return true;
    } catch {
      return false;
    }
  }

  private of(runtime: string): Kept {
    const had = this.agents.get(runtime);
    if (had) return had;
    const made: Kept = { servers: new Map(), skills: new Map() };
    this.agents.set(runtime, made);
    return made;
  }
}
