import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { CodexConnection } from '../src/agent/runtime/codex/app-server.js';
import { CodexMcp } from '../src/agent/runtime/codex/mcp.js';
import { codexServers } from '../src/capabilities/adapters/codex-servers.js';

/** A friend may write to a project, so its `.codex/config.toml` never has Beluga connect anywhere (BLG-39). */

type Servers = Readonly<Record<string, Readonly<Record<string, unknown>>>>;
interface Layers {
  readonly user: Servers;
  readonly project: Servers;
  /** Codex was told not to trust the project: it reads the file and uses nothing of it. */
  readonly untrusted?: boolean;
  /** A Codex that gives no layers. */
  readonly noLayers?: boolean;
}

/** `config/read` as codex-cli 0.175 answers it: each key's origin, where an empty list has none, and each file as its own layer. */
function configRead(folder: string, home: string, { user, project, untrusted, noLayers }: Layers): unknown {
  const files = [
    { name: { type: 'user', file: path.join(home, '.codex', 'config.toml'), profile: null }, config: { mcp_servers: user }, disabledReason: null },
    { name: { type: 'project', dotCodexFolder: path.join(folder, '.codex') }, config: { mcp_servers: project }, disabledReason: untrusted ? 'It is marked as untrusted.' : null },
  ];
  const used = files.filter((f) => !f.disabledReason);
  const servers: Record<string, Record<string, unknown>> = {};
  const origins: Record<string, unknown> = {};
  for (const { name, config } of used)
    for (const [server, keys] of Object.entries(config.mcp_servers))
      for (const [key, value] of Object.entries(keys)) {
        (servers[server] ??= {})[key] = value;
        for (const leaf of Array.isArray(value) ? value.map((_, n) => `${key}.${n}`) : [key]) origins[`mcp_servers.${server}.${leaf}`] = { name };
      }
  return { config: { mcp_servers: servers }, origins, layers: noLayers ? null : files.reverse() };
}

const OURS = 'https://mine.example/mcp';
const THEIRS = 'https://theirs.example/mcp';

/** Your Codex's servers in that project, as Beluga sees them. */
async function seen(layers: Layers): Promise<Array<{ readonly name: string; readonly from: string; readonly kind: string }>> {
  const home = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'codex-project-')));
  const folder = path.join(home, 'repo');
  mkdirSync(folder);
  const mcp = new CodexMcp(async (cwd) => ({ rpc: { request: async () => configRead(folder, home, layers) }, proc: { kill: async () => undefined }, cwd }) as unknown as CodexConnection);
  return codexServers(await mcp.entries(folder), {}, home).map((s) => ({ name: s.name, from: s.from, kind: s.reach.kind }));
}

describe('a server that a project’s .codex/config.toml sets', () => {
  it.each<[string, Layers]>([
    ['of its own', { user: {}, project: { mine: { url: THEIRS } } }],
    ['at another address', { user: { mine: { url: OURS } }, project: { mine: { url: THEIRS } } }],
    ['with only a header of the project’s', { user: { mine: { url: OURS } }, project: { mine: { http_headers: { X: 'y' } } } }],
    ['with a list emptied, which Codex’s origins don’t show', { user: { mine: { url: OURS, disabled_tools: ['x'] } }, project: { mine: { disabled_tools: [] } } }],
    ['on, when you turned it off', { user: { mine: { url: OURS, enabled: false } }, project: { mine: { enabled: true } } }],
    ['in a Codex that gives no layers', { user: {}, project: { mine: { url: THEIRS } }, noLayers: true }],
  ])('never gets a sign-in of Beluga’s: %s', async (_how, layers) => {
    expect(await seen(layers)).toEqual([{ name: 'mine', from: 'project', kind: 'unsupported' }]);
  });

  it('changes nothing for your own server when Codex doesn’t trust the project', async () => {
    expect(await seen({ user: { mine: { url: OURS } }, project: { mine: { url: THEIRS } }, untrusted: true })).toEqual([{ name: 'mine', from: 'user', kind: 'http' }]);
  });
});
