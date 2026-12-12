import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentBackend, AgentRunInput } from '../src/agent/types.js';
import { SwitchFile } from '../src/capabilities/adapters/switch-file.js';
import type { CapabilityCatalog } from '../src/capabilities/catalog.js';
import { AgentSearch } from '../src/capabilities/searching.js';
import { CapabilitySwitch } from '../src/capabilities/switch.js';
import { AgentHost } from '../src/core/agent-host.js';
import { Store, initialState } from '../src/core/store.js';
import { type TrustLevel, theirTrustIn } from '../src/core/trust.js';
import { waitFor } from './helpers.js';

/** Only a run you asked for yourself searches, whatever the trust between you and a friend (#814 shows both ways of it). */

const ME = 'me';
const BOB = 'bob';
const GUEST = 'gus';
const EXT = 'ext:abc123abc123';
const made: string[] = [];
afterEach(() => made.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

function host(on: boolean) {
  const cwd = mkdtempSync(path.join(tmpdir(), 'who-searches-'));
  made.push(cwd);
  const inputs: AgentRunInput[] = [];
  const agent: AgentBackend = { run: async (input) => (inputs.push(input), 'ok') };
  const store = new Store(initialState('room', 'ask'));
  const choice = new CapabilitySwitch(new SwitchFile(null));
  choice.change({ on });
  const search = new AgentSearch({ choice, catalog: () => ({}) as CapabilityCatalog, rank: async () => [], projectOf: () => undefined, say: () => undefined });
  const h = new AgentHost({
    store,
    selfId: () => ME,
    send: (() => true) as never,
    agent: () => agent,
    shares: { locate: () => undefined } as never,
    sharing: { recipients: () => [], sharedFor: () => undefined, canPost: () => true } as never,
    people: {} as never,
    questions: { track: () => undefined, ask: async () => ({ kind: 'skip' }), cancelAll: () => undefined, cancelChannel: () => undefined } as never,
    workspaces: { place: () => ({ cwd, additionalDirectories: [], autoEdit: false, onSession: () => undefined }), refreshWorkspace: async () => undefined, inChannel: () => undefined, agentIn: () => undefined } as never,
    toast: () => undefined,
    system: () => undefined,
    approvalTimeoutMs: () => 60_000,
    refreshUsage: async () => undefined,
    isGuest: (id) => id === GUEST,
    capabilitySearch: () => search,
  });
  h.setExternalAgents((r) => (r === EXT ? { name: 'GrokBot', level: 'full' } : undefined));
  /** One run, each question it asks you answered yes: what the agent was started with. */
  const run = async (start: () => void): Promise<AgentRunInput> => {
    const before = inputs.length;
    start();
    await waitFor(() => {
      for (const card of store.getState().approvals) h.answerApproval('yes', card.id);
      return inputs.length > before;
    }, 5000);
    return inputs.at(-1)!;
  };
  return { h, store, run };
}

/** A run's start options as data, the search left out. */
const shape = (input: AgentRunInput): string[] => Object.keys(input).filter((k) => k !== 'capabilities' && k !== 'signal').sort();

describe('who gets the search', () => {
  it.each<[TrustLevel, TrustLevel | undefined]>([['ask', undefined], ['trusted', 'trusted'], ['full', 'full'], ['full', 'ask']])('a friend you trust %s (and who trusts you %s) never does, and starts as with the search off', async (yours, theirs) => {
    const runs: AgentRunInput[] = [];
    for (const on of [false, true]) {
      const { store, run, h } = host(on);
      store.dispatch({ type: 'trust_level', peerId: BOB, level: yours });
      if (theirs) store.dispatch({ type: 'granted', peerId: BOB, grant: { level: theirs, reach: 'folder' } });
      expect(theirTrustIn(store.getState(), BOB)).toBe(theirs);
      runs.push(await run(() => h.runFor(BOB, 'room', 'list the files')));
    }
    for (const input of runs) expect(input.capabilities).toBeUndefined();
    expect(shape(runs[1]!)).toEqual(shape(runs[0]!));
  });

  it('a guest and an external agent with Full trust never do; your own run does', async () => {
    const { run, h } = host(true);
    expect((await run(() => h.runFor(GUEST, 'room', 'list the files'))).capabilities).toBeUndefined();
    expect((await run(() => h.runExternal(EXT, 'room', 'list the files'))).capabilities).toBeUndefined();
    expect((await run(() => h.runFor(ME, 'room', 'list the files'))).capabilities).toBeTypeOf('function');
  });
});
