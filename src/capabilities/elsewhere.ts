import { z } from 'zod';
import { plainWebAddress } from '../factory/tools/offers.js';
import { normalizeServer } from '../mcp-apps/domain/tool-name.js';
import { readJson, writeJson } from '../net/mesh/files.js';
import { ToolName } from '../shared/factory-tools.js';
import { type McpServer, sameProgram } from './domain/server.js';

/**
 * The web MCP servers that the agents on your other computers have, for the agents on this one that
 * lack them: signed in to once, a server is there on each of your computers. Only an address and a
 * name travel. One with a key in its settings stays where it is, and so does a program: it may need
 * what only that computer has. What this computer has or refuses itself comes first.
 *
 * Kept in ~/.beluga/mcp-elsewhere.json, so they are there while the others are off.
 */

const Limit = z.array(z.string().max(200)).max(500);
export const SharedServer = z.object({
  runtime: z.enum(['claude', 'codex']),
  name: ToolName,
  url: z.string().max(2_000).refine(plainWebAddress),
  /** The tools its owner's settings there leave out, or let through alone. */
  except: Limit,
  only: Limit.optional(),
});
export type SharedServer = z.infer<typeof SharedServer>;

const Device = z.object({ name: z.string().max(64), servers: z.array(z.unknown()).max(200) });
const Kept = z.object({ v: z.literal(1), devices: z.record(z.string(), Device) });
type Devices = Readonly<Record<string, { readonly name: string; readonly servers: readonly SharedServer[] }>>;

const readable = (raw: readonly unknown[]): SharedServer[] => raw.flatMap((x) => ((r) => (r.success ? [r.data] : []))(SharedServer.safeParse(x)));

/** Of this computer's own servers, those that another computer of yours can use as they are. */
export function toShare(servers: readonly McpServer[]): SharedServer[] {
  return readable(
    servers.flatMap((s) => {
      const { reach } = s;
      if (s.off || s.from === 'project' || s.from === 'computer' || reach.kind !== 'http' || reach.oauth?.clientId || Object.keys(reach.headers).length) return [];
      return [{ runtime: s.runtime, name: s.label.replace(/[^A-Za-z0-9_-]+/g, '-'), url: reach.url, except: s.except, ...(s.only ? { only: s.only } : {}) }];
    }),
  );
}

export class SharedServers {
  private devices: Devices;

  /** `file`: unset, nothing is kept. */
  constructor(private readonly file?: string) {
    const kept = Kept.safeParse(file ? readJson(file) : undefined);
    this.devices = kept.success ? Object.fromEntries(Object.entries(kept.data.devices).map(([id, d]) => [id, { name: d.name, servers: readable(d.servers) }])) : {};
  }

  take(from: { readonly id: string; readonly name: string }, raw: readonly unknown[]): void {
    const next = { name: from.name.slice(0, 64), servers: readable(raw) };
    if (JSON.stringify(this.devices[from.id]) === JSON.stringify(next)) return;
    this.save({ ...this.devices, [from.id]: next });
  }

  forget(id: string): void {
    const { [id]: gone, ...rest } = this.devices;
    if (gone) this.save(rest);
  }

  /** Those that `runtime` lacks here, beside what it has: `here`. */
  missing(runtime: McpServer['runtime'], here: readonly McpServer[]): McpServer[] {
    const names = new Set(here.map((s) => normalizeServer(s.name).toLowerCase()));
    const labels = new Set(here.map((s) => normalizeServer(s.label).toLowerCase()));
    const programs = new Set(here.map(sameProgram));
    const out: McpServer[] = [];
    for (const [, { name: where, servers }] of Object.entries(this.devices).sort(([a], [b]) => (a < b ? -1 : 1))) {
      for (const s of servers) {
        const server: McpServer = { runtime, name: s.name, label: s.name, from: 'computer', where, except: s.except, ...(s.only ? { only: s.only } : {}), reach: { kind: 'http', url: s.url, headers: {} } };
        const [name, program] = [normalizeServer(s.name).toLowerCase(), sameProgram(server)];
        if (s.runtime !== runtime || names.has(name) || labels.has(name) || programs.has(program)) continue;
        names.add(name);
        programs.add(program);
        out.push(server);
      }
    }
    return out;
  }

  private save(devices: Devices): void {
    this.devices = devices;
    if (this.file) writeJson(this.file, { v: 1, devices });
  }
}
