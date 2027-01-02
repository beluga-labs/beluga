import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { expect, it } from 'vitest';
import { createDashboardTools } from '../src/agent/dashboard-tools.js';
import { oldNamesOf } from '../src/agent/old-names.js';
import { decideTool } from '../src/agent/policy.js';
import { createSentinelTools } from '../src/agent/sentinel-tools.js';
import { mcpServerFor } from '../src/agent/tool-host.js';
import type { ToolSuite } from '../src/agent/tool-kit.js';
import { stripCode } from '../src/companion/strip.js';
import { readInline } from '../src/shared/render/inline-model.js';
import { todaysTool } from '../src/shared/whale-words.js';

/** Whales were called sentinels: an older chat's calls still run, as today's tool and by its rules. */

const connected = async (suite: ToolSuite, gate: (name: string) => Promise<string | undefined>): Promise<Client> => {
  const [here, there] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'old chat', version: '1' });
  await mcpServerFor(suite, gate).connect(there);
  await client.connect(here);
  return client;
};

it('an old call runs today’s tool behind the gate for it, its arguments turned at every depth, and no old name is listed', async () => {
  const gated: string[] = [];
  const given: unknown[] = [];
  const gate = (name: string) => (gated.push(name), Promise.resolve(name.endsWith('_remove') ? 'no' : undefined));
  const pod = await connected(createSentinelTools({ create: (d: unknown) => (given.push(d), 'made'), remove: () => 'gone' } as never), gate);
  const boards = await connected(createDashboardTools({ addTile: (_d: string, t: unknown) => (given.push(t), 'added') } as never), gate);

  const source = { kind: 'http', url: 'https://mia.test', sentinel: 'theirs' };
  const steps = [{ kind: 'trigger', name: 'Then', sentinelId: 'sn_b' }, { kind: 'measure', name: 'Keep', from: 'source', source }];
  const draft = { name: 'Brief', trigger: { kind: 'after', sentinelId: 'sn_a', on: 'success' }, steps };
  expect((await pod.callTool({ name: 'sentinel_create', arguments: draft })).isError).toBeUndefined();
  await boards.callTool({ name: 'dashboard_add_tile', arguments: { dashboard: 'd', kind: 'series', metrics: [{ sentinel: 'sn_a', metric: 'stars' }] } });
  expect(given).toEqual([draft, { kind: 'series', metrics: [{ sentinel: 'sn_a', metric: 'stars' }] }]);

  expect(await pod.callTool({ name: 'sentinel_remove', arguments: { id: 'sn_a' } })).toMatchObject({ isError: true });
  expect(gated).toEqual(['mcp__beluga_pod__whale_create', 'mcp__beluga_dashboard__dashboard_add_tile', 'mcp__beluga_pod__whale_remove']);
  for (const c of [pod, boards]) expect(JSON.stringify((await c.listTools()).tools)).not.toMatch(/sentinel/i);
});

it('an old name has today’s permission, and another maker’s tool is never taken for ours', () => {
  const ctx = { cwd: '/tmp', roots: [], autoEdit: false };
  const names = oldNamesOf({ beluga_pod: createSentinelTools({} as never) });
  expect(names.mcp__beluga_sentinel__sentinel_list).toBe('mcp__beluga_pod__whale_list');
  for (const [old, now] of Object.entries(names)) expect([old, decideTool(old, {}, ctx)]).toEqual([old, decideTool(now, {}, ctx)]);
  expect(todaysTool('mcp__azure__sentinel_list')).toBe('mcp__azure__sentinel_list');
  expect(decideTool('mcp__azure__sentinel_list', {}, ctx)).toBe('ask');
});

it('both links open the whale, and a phone gets the one every version draws', () => {
  for (const link of ['whale:sn_abc', 'sentinel:sn_abc']) expect(readInline(link)).toEqual({ kind: 'sentinel', id: 'sn_abc' });
  expect(stripCode('Made `whale:sn_abc`.').text).toBe('Made `sentinel:sn_abc`.');
});
