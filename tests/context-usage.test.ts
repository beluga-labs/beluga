import { describe, expect, it } from 'vitest';
import { autoCompactDue, compactEnv, compactLimit, contextTokens } from '../src/shared/context-usage.js';

describe('context accounting', () => {
  it('counts what the model saw: fresh input plus cache reads and cache writes (not output)', () => {
    expect(contextTokens({ input_tokens: 1_200, cache_read_input_tokens: 90_000, cache_creation_input_tokens: 6_800 })).toBe(98_000);
    expect(contextTokens({ input_tokens: 500 })).toBe(500);
    expect(contextTokens({ input_tokens: null, cache_read_input_tokens: null })).toBe(0);
    expect(contextTokens(undefined)).toBe(0);
  });
});

describe('auto-compact threshold', () => {
  it('is due at or past the threshold, only when on, not while compacting, and once per run', () => {
    const info = (pct: number) => ({ used: pct * 2_000, window: 200_000 });
    expect(autoCompactDue({ on: true, at: 85, info: info(85) })).toBe(true);
    expect(autoCompactDue({ on: true, at: 85, info: info(84) })).toBe(false);
    expect(autoCompactDue({ on: false, at: 85, info: info(99) })).toBe(false);
    expect(autoCompactDue({ on: true, at: 85 })).toBe(false);
    expect(autoCompactDue({ on: true, at: 85, info: { ...info(95), compacting: true } })).toBe(false);
    expect(autoCompactDue({ on: true, at: 85, info: info(95), triedSinceRun: true })).toBe(false);
    // A threshold outside the range counts as its nearest end.
    expect(autoCompactDue({ on: true, at: 10, info: info(51) })).toBe(true);
    // No window known yet: nothing to compare with.
    expect(autoCompactDue({ on: true, at: 85, info: { used: 0, window: 0 } })).toBe(false);
  });

  it('is the percent or the tokens, whichever comes first', () => {
    expect(compactLimit({ window: 1_000_000, at: 80, tokens: 300_000 })).toBe(300_000);
    expect(compactLimit({ window: 272_000, at: 80, tokens: 300_000 })).toBe(217_600);
    expect(compactLimit({ window: 200_000, at: 80, tokens: 300_000 })).toBe(160_000);
    expect(compactLimit({ window: 1_000_000, at: 85 })).toBe(850_000);
    expect(autoCompactDue({ on: true, at: 80, tokens: 300_000, info: { used: 300_000, window: 1_000_000 } })).toBe(true);
    expect(autoCompactDue({ on: true, at: 80, tokens: 300_000, info: { used: 299_999, window: 1_000_000 } })).toBe(false);
  });
});

describe('Claude Code’s own auto-compact', () => {
  /** Where Claude Code compacts, as measured on 2.1.358: a percent of the window less 20k, and never past the window less 33k. */
  const compactsAt = (env: Record<string, string>): number => {
    const window = Number(env.CLAUDE_CODE_AUTO_COMPACT_WINDOW);
    return Math.min((window - 20_000) * (Number(env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE) / 100), window - 33_000);
  };

  it('compacts at the token limit, whatever the percent', () => {
    for (const at of [50, 80, 85, 95]) {
      for (const tokens of [100_000, 137_501, 300_000, 450_000]) {
        const env = compactEnv({ at, tokens, window: 1_000_000 });
        expect(Math.abs(compactsAt(env) - tokens)).toBeLessThanOrEqual(1);
      }
    }
  });

  it('gets the percent alone when that comes first, there is no token limit, or you set a window yourself', () => {
    const percent = { CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: '80' };
    expect(compactEnv({ at: 80, window: 1_000_000 })).toEqual(percent);
    expect(compactEnv({ at: 80, tokens: 300_000, window: 200_000 })).toEqual(percent);
    expect(compactEnv({ at: 80, tokens: 300_000, window: 1_000_000, ownWindow: '430000' })).toEqual(percent);
    expect(compactEnv({ window: 1_000_000 })).toEqual({});
    // Your window in Claude Code's settings: kept when it compacts before the token limit (144k), not after it (328k).
    expect(compactEnv({ at: 80, tokens: 300_000, window: 1_000_000, settingsWindow: 200_000 })).toEqual(percent);
    expect(compactsAt(compactEnv({ at: 80, tokens: 300_000, window: 1_000_000, settingsWindow: 430_000 }))).toBe(300_000);
  });
});
