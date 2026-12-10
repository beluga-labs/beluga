import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentRunInput, FollowUp, RoomBridge, Steer } from '../src/agent/types.js';
import { LIMIT_UNKNOWN_MS } from '../src/shared/auto-continue.js';
import { answeredBy, opusStandsIn } from '../src/shared/fable-limit.js';
import { CONTINUE_PROMPT, RunFailedError } from '../src/shared/run-failure.js';

/**
 * Claude Code 2.1.301 at a limit, as the real one streams it: a rate_limit_event when the limit's
 * state changes, the notice as a synthetic message, and a result with the API's 429. `refuses`:
 * which window refuses each model family. A prompt it took off its queue before a model switch
 * reached it still runs on the old one (`late`: how many do).
 */
const OWN = 'seven_day_overage_included';
const claude = {
  refuses: {} as Record<string, string | undefined>,
  resetsAt: undefined as number | undefined,
  asked: [] as Array<{ model: string; prompt: string }>,
  /** Run as each prompt is read. */
  onPrompt: undefined as ((prompt: string) => void) | undefined,
  usage: undefined as object | undefined,
  late: 0,
};
const full = (model: string | undefined): string => (model === 'opus' ? 'claude-opus-5-5' : model?.startsWith('claude-') ? model : 'claude-fable-5-1');

vi.mock('@anthropic-ai/claude-agent-sdk', async (original) => ({
  ...(await original<object>()),
  query: ({ prompt, options }: { prompt: AsyncIterable<{ uuid: string; message: { content: string } }>; options: { model?: string } }) => {
    let model = full(options.model);
    let next: string | undefined;
    let last = 'allowed';
    return Object.assign(
      (async function* () {
        for await (const msg of prompt) {
          if (next && claude.late-- <= 0) [model, next] = [next, undefined];
          const on = model;
          const text = msg.message.content;
          claude.asked.push({ model: on, prompt: text });
          claude.onPrompt?.(text);
          yield { type: 'system', subtype: 'init', session_id: 's1', model: on };
          const limit = claude.refuses[on.includes('fable') ? 'fable' : 'opus'];
          if ((limit ?? 'allowed') !== last) {
            last = limit ?? 'allowed';
            yield { type: 'rate_limit_event', rate_limit_info: limit ? { status: 'rejected', rateLimitType: limit, ...(claude.resetsAt ? { resetsAt: claude.resetsAt / 1000 } : {}) } : { status: 'allowed' } };
          }
          const said = limit ? (limit === OWN ? "You've reached your Fable limit. Switch to another model to continue." : "You've hit your weekly limit · resets 6:43pm") : `${on} answers`;
          yield { type: 'assistant', parent_tool_use_id: null, user_message_uuids: [msg.uuid], ...(limit ? { error: 'rate_limit' } : {}), message: { content: [{ type: 'text', text: said }], usage: { input_tokens: 10 } } };
          yield { type: 'result', subtype: 'success', is_error: Boolean(limit), api_error_status: limit ? 429 : null, result: said, session_id: 's1', modelUsage: {}, total_cost_usd: 0, user_message_uuids: [msg.uuid] };
        }
      })(),
      {
        setModel: async (to?: string) => void (next = full(to)),
        usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: async () => claude.usage,
        close: () => undefined,
      },
    );
  },
}));

const { createClaudeBackend } = await import('../src/agent/runner.js');

let on = true;
let lines: string[] = [];
/** Who the cards say answers, as the runner told it. */
let cards: Array<string | undefined> = [];
beforeEach(() => {
  on = true;
  lines = [];
  cards = [];
  Object.assign(claude, { refuses: {}, resetsAt: Date.now() + 3 * 3_600_000, asked: [], onPrompt: undefined, usage: undefined, late: 0 });
});
const bridge = { selfName: () => 'kay', reportUsage: () => undefined, opusAtFableLimit: () => on, note: (text: string) => void lines.push(text), standIn: (model?: string) => void cards.push(model) } as unknown as RoomBridge;
const backend = () => createClaudeBackend({ cwd: '/tmp', autoEdit: false, additionalDirectories: [], bridge });
const input = (over: Partial<AgentRunInput> = {}): AgentRunInput & { said: string[]; standIn: () => number | undefined } => {
  const said: string[] = [];
  let standIn: number | undefined;
  return {
    prompt: 'build it', model: 'fable', requesterName: 'kay', viaAgent: false, context: [], scope: 'full', signal: new AbortController().signal,
    onEvent: (kind, text) => {
      if (kind === 'text') said.push(text);
      if (kind === 'context') standIn = (JSON.parse(text) as { standIn?: number }).standIn;
    },
    onFileTouched: () => undefined, canUseTool: async () => true, said, standIn: () => standIn, ...over,
  };
};
const asked = (): string[] => claude.asked.map((a) => `${a.model.split('-')[1]}: ${a.prompt.includes(CONTINUE_PROMPT) ? 'continue' : /build it|and then|steered/.exec(a.prompt)?.[0]}`);
const failureOf = async (run: Promise<string>) => run.then(() => undefined, (err: unknown) => (err as RunFailedError).failure);

describe('a run that Fable’s own limit stops', () => {
  it('goes on with Opus in the same session, told to continue once, with a line in the chat', async () => {
    claude.refuses = { fable: OWN };
    const run = input();
    expect(await backend().run(run)).toBe('claude-opus-5-5 answers');
    expect(asked()).toEqual(['fable: build it', 'opus: continue']);
    expect(lines).toHaveLength(1);
    expect(run.said).toEqual(['claude-opus-5-5 answers']); // Claude Code's "switch to another model" isn't an answer
    expect(run.standIn()).toBe(claude.resetsAt);
    expect(cards).toEqual([undefined, 'opus']);
  });

  it('turned off, stops as before', async () => {
    on = false;
    claude.refuses = { fable: OWN };
    expect(await failureOf(backend().run(input()))).toMatchObject({ kind: 'usage_limit', resetsAt: claude.resetsAt });
    expect(asked()).toEqual(['fable: build it']);
    expect(lines).toEqual([]);
  });

  it.each(['five_hour', 'seven_day'])('a limit for every model (%s) waits: Opus isn’t tried', async (limit) => {
    claude.refuses = { fable: limit, opus: limit };
    expect(await failureOf(backend().run(input()))).toMatchObject({ kind: 'usage_limit', resetsAt: claude.resetsAt });
    expect(asked()).toEqual(['fable: build it']);
  });

  it('with Opus at its limit too, tries it once and waits', async () => {
    claude.refuses = { fable: OWN, opus: 'seven_day' };
    expect(await failureOf(backend().run(input()))).toMatchObject({ kind: 'usage_limit', detail: expect.stringContaining('weekly limit') });
    expect(asked()).toEqual(['fable: build it', 'opus: continue']);
    expect(lines).toEqual([]); // Opus never went on, so nothing says it does
  });

  it.each([['refused as well, before the switch', 1], ['on Opus already', 0]])('a message already behind the refused turn (%s) is answered, not failed', async (_, late) => {
    claude.refuses = { fable: OWN };
    claude.late = late;
    let steer: Steer | undefined;
    const got: string[] = [];
    const behind: FollowUp = { prompt: 'steered', model: 'fable', requesterName: 'kay', viaAgent: false, context: [], onEvent: () => undefined, onDone: () => got.push('done'), onError: (why) => got.push(`error: ${why}`), onFolded: () => got.push('folded') };
    claude.onPrompt = (prompt) => void (prompt.includes('build it') && steer!(behind));
    expect(await backend().run(input({ onSteer: (s) => void (s && (steer = s)) }))).toMatch(/^claude-opus-5-5 answers/);
    expect(asked().filter((a) => a === 'opus: continue')).toHaveLength(1);
    expect(got).toEqual(['folded']);
  });

  it('another model’s run never switches', async () => {
    claude.refuses = { opus: OWN };
    expect(await failureOf(backend().run(input({ model: 'opus' })))).toMatchObject({ kind: 'usage_limit' });
    expect(asked()).toEqual(['opus: build it']);
  });
});

describe('while Fable is at its limit', () => {
  const limited = async () => {
    claude.refuses = { fable: OWN };
    const b = backend();
    await b.run(input({ channel: 'ws:a' }));
    claude.asked = [];
    return b;
  };

  it('the next messages go to Opus directly, said once in each chat', async () => {
    const b = await limited();
    const run = input({ prompt: 'and then', channel: 'ws:a' });
    await b.run(run);
    expect(asked()).toEqual(['opus: and then']);
    expect(run.standIn()).toBe(claude.resetsAt);
    expect(lines).toHaveLength(1);
    await b.run(input({ channel: 'ws:b' }));
    expect(lines).toHaveLength(2);
    expect(claude.asked.every((a) => a.model.includes('opus'))).toBe(true);
  });

  it('a chat on your default model goes there too, when that is Fable', async () => {
    claude.refuses = { fable: OWN };
    const b = backend();
    await b.run(input({ model: undefined }));
    await b.run(input({ model: undefined, prompt: 'and then' }));
    expect(asked()).toEqual(['fable: build it', 'opus: continue', 'opus: and then']);
  });

  it.each([['it resets', 3 * 3_600_000], ['30 minutes, when no reset is named', LIMIT_UNKNOWN_MS]])('goes back to Fable after %s', async (_, ms) => {
    if (ms === LIMIT_UNKNOWN_MS) claude.resetsAt = undefined;
    const b = await limited();
    claude.refuses = {};
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + ms - 60_000);
    try {
      await b.run(input());
      clock.mockReturnValue(now + ms + 1000);
      const run = input();
      await b.run(run);
      expect(asked()).toEqual(['opus: build it', 'fable: build it']);
      expect(run.standIn()).toBeUndefined();
      expect(cards.at(-1)).toBeUndefined();
    } finally {
      clock.mockRestore();
    }
  });

  it('goes back early when the plan’s usage says Fable has room again', async () => {
    const b = await limited();
    const usage = (utilization: number) => ({ subscription_type: 'max', rate_limits_available: true, rate_limits: { model_scoped: [{ display_name: 'Fable', utilization, resets_at: null }] } });
    claude.usage = usage(100);
    await b.refreshUsage!();
    await b.run(input());
    claude.usage = usage(3);
    claude.refuses = {};
    await b.refreshUsage!();
    await b.run(input());
    expect(asked()).toEqual(['opus: build it', 'fable: build it']);
  });

  it('turned off, uses Fable again', async () => {
    const b = await limited();
    on = false;
    claude.refuses = {};
    await b.run(input());
    expect(asked()).toEqual(['fable: build it']);
  });
});

describe('what the screens say', () => {
  it('a card names the model that answers', () => {
    const fable = { runtime: 'claude', label: 'Claude', model: 'fable' };
    expect(answeredBy(fable, 'opus')).toEqual({ ...fable, model: 'opus' });
    expect(answeredBy(fable, undefined)).toBe(fable);
    const sonnet = { ...fable, model: 'sonnet' };
    expect(answeredBy(sonnet, 'opus')).toBe(sonnet);
  });

  it('Opus answers only where Fable is picked, until the limit resets, with the setting on', () => {
    expect(opusStandsIn(true, 'fable', 2000, 1000)).toBe(true);
    expect(opusStandsIn(true, 'claude-fable-5-1', 2000, 1000)).toBe(true);
    expect(opusStandsIn(true, 'sonnet', 2000, 1000)).toBe(false);
    expect(opusStandsIn(true, 'fable', 2000, 2000)).toBe(false);
    expect(opusStandsIn(true, 'fable', undefined, 1000)).toBe(false);
    expect(opusStandsIn(false, 'fable', 2000, 1000)).toBe(false);
  });
});
