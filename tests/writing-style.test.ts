import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { runInstructions } from '../src/agent/run-instructions.js';
import type { AgentBackend, AgentRunInput } from '../src/agent/types.js';
import { AgentHost } from '../src/core/agent-host.js';
import { Store, initialState, prefsFrom } from '../src/core/store.js';
import { SETTING_LABELS, SYNCED_SETTINGS } from '../src/machines/sync.js';
import { Settings } from '../src/shared/settings-schema.js';
import { WRITING_STYLES, WRITING_STYLE_INFO, buildWritingStyleAppend } from '../src/shared/writing-style.js';
import { waitFor } from './helpers.js';

/**
 * BLG-1083: your agents write their prose in plain, controlled English after ASD-STE100
 * (Simplified Technical English). Plain English by default, Strict to the letter, or Off.
 */

const base = { prompt: 'hi', requesterName: 'Kayra', viaAgent: false, context: [], channel: 'ws:1', scope: 'full' } as unknown as AgentRunInput;

describe('the writing style block', () => {
  it('Plain goes most of the way to ASD-STE100, Strict all the way, Off adds nothing', () => {
    const plain = buildWritingStyleAppend('plain');
    expect(plain).toContain('80% of the way to ASD-STE100');
    expect(plain).toContain('Active voice');
    const strict = buildWritingStyleAppend('strict');
    expect(strict).toContain('ASD-STE100');
    expect(strict).toContain('at most 20 words');
    expect(strict).not.toContain('80%');
    expect(buildWritingStyleAppend('off')).toBe('');
    expect(buildWritingStyleAppend(undefined)).toBe('');
  });

  it('keeps code, quotes and other languages out of it, and lets the user’s own style win', () => {
    for (const style of ['plain', 'strict'] as const) {
      const text = buildWritingStyleAppend(style);
      expect(text).toContain('Never change code');
      expect(text).toContain('answer in that language');
      expect(text).toContain('theirs wins');
    }
  });

  it('every preset has a label and an example for Settings', () => {
    for (const style of WRITING_STYLES) expect(WRITING_STYLE_INFO[style].label.length).toBeGreaterThan(0);
    expect(WRITING_STYLE_INFO.plain.description).toContain('“');
  });
});

describe('the writing style setting', () => {
  it('is Plain English until you pick another, and an unknown value reads as Plain', () => {
    expect(Settings.parse({}).writingStyle).toBe('plain');
    expect(Settings.parse({ writingStyle: 'shakespeare' }).writingStyle).toBe('plain');
    expect(Settings.parse({ writingStyle: 'off' }).writingStyle).toBe('off');
    expect(prefsFrom({}).writingStyle).toBe('plain');
    expect(prefsFrom({ writingStyle: 'strict' }).writingStyle).toBe('strict');
  });

  it('is yours on every computer', () => {
    expect(SYNCED_SETTINGS).toContain('writingStyle');
    expect(SETTING_LABELS.writingStyle).toBe('Writing style');
  });
});

describe('what a run is told', () => {
  it('carries the block in the agent’s instructions, a terminal’s too', () => {
    const brief = buildWritingStyleAppend('plain');
    expect(runInstructions({ ...base, writingBrief: brief }, 'Kayra')).toContain('80% of the way to ASD-STE100');
    expect(runInstructions({ ...base, writingBrief: brief, terminal: true } as AgentRunInput, 'Kayra')).toContain('80% of the way to ASD-STE100');
    expect(runInstructions(base, 'Kayra')).not.toContain('ASD-STE100');
  });

  const host = (style?: 'plain' | 'strict' | 'off') => {
    const store = new Store(initialState('room', 'auto', style ? { writingStyle: style } : undefined));
    const runs: AgentRunInput[] = [];
    const agent: AgentBackend = {
      async run(input: AgentRunInput) {
        runs.push(input);
        return 'ok';
      },
    };
    const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-writing-'));
    const h = new AgentHost({
      store,
      selfId: () => 'me',
      send: () => true,
      agent: () => agent,
      shares: {} as never,
      sharing: { recipients: () => [], sharedFor: () => undefined, canPost: () => true } as never,
      people: {} as never,
      questions: { track: () => undefined, ask: async () => ({ kind: 'skip' }), cancelAll: () => undefined, cancelChannel: () => undefined } as never,
      toast: () => undefined,
      system: () => undefined,
      approvalTimeoutMs: () => 60_000,
      refreshUsage: async () => undefined,
      workspaces: { place: () => ({ cwd: dir, additionalDirectories: [], autoEdit: true, onSession: () => undefined }), refreshWorkspace: async () => undefined, manager: { list: [] } } as never,
    });
    return async (): Promise<AgentRunInput> => {
      await h.onAgentRequest('me', { kind: 'agent_request', requestId: `r-${style ?? 'default'}`, prompt: 'explain it', viaAgent: false, channel: 'ws:tree', urgent: false, plan: false });
      await waitFor(() => runs.length > 0);
      return runs[0]!;
    };
  };

  it('your agent gets Plain by default, Strict when you pick it, and nothing when Off', async () => {
    expect((await host()()).writingBrief).toContain('80% of the way');
    expect((await host('strict')()).writingBrief).toContain('at most 20 words');
    expect((await host('off')()).writingBrief).toBeUndefined();
  });
});
