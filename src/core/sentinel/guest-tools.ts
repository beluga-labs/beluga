import type { SentinelTools } from '../../agent/types.js';
import type { SentinelGuests } from './guests.js';
import { type RunSummary, type Sentinel, type SentinelDraft, type SentinelPatch, firstLine, scheduleSentence } from './model.js';
import type { SentinelTest } from './preview.js';
import { sentinelMaterial } from './prompt.js';
import type { ToolDraft, ToolPatch } from './tool-draft.js';

/**
 * Your agent's sentinel tools for the ones on a factory (guests.ts): the same tools, done there. Only
 * from a conversation you're in: a sentinel's own run never reaches another computer with them, as
 * what it read could steer it.
 */

export interface GuestToolsDeps {
  readonly guests: SentinelGuests;
  /** One of this computer's own goes by that id or name: it is meant, not a copy. */
  readonly own: (ref: string) => boolean;
  /** Nobody watches this conversation (a sentinel's run). */
  readonly unwatched: boolean;
  readonly draft: (d: ToolDraft) => SentinelDraft;
  readonly patch: (p: ToolPatch) => SentinelPatch;
}

const NOT_WATCHED = 'A sentinel run can’t change what runs on a factory: the user does, or their agent in one of their chats';

const whereWords = (s: Sentinel): string => `It is on ${s.from?.name ?? 'the factory'} and runs there, also while this computer is off`;

/** What of a sentinel an agent may read as material: a teammate's shared one has no insides, and says so. */
const about = (s: Sentinel): string => (s.from?.mine === false ? `${s.from.owner} shared it on ${s.from.name}: its steps' prompts and commands stay with them, and only they change or run it.\n` : `${whereWords(s)}.\n`);

export function withGuests(tools: SentinelTools, d: GuestToolsDeps): SentinelTools {
  const far = (ref: string): Sentinel | undefined => (d.own(ref) ? undefined : d.guests.find(ref));
  const watched = (): void => {
    if (d.unwatched) throw new Error(NOT_WATCHED);
  };
  return {
    ...tools,
    create: async (given) => {
      if (!given.on) return tools.create(given);
      watched();
      const s = await d.guests.createOn(given.on, d.draft(given), given.team === true);
      return `Made “${s.name}” (${scheduleSentence(s.trigger)}) on ${s.from?.name ?? given.on}, paused: \`sentinel:${s.id}\`. ${whereWords(s)}; its results come back to the user’s Sentinel page. ${given.team ? 'The team there can follow it and sees its reports and numbers, never its prompts or commands.' : 'Only the user sees it.'} Its steps: ${s.steps.map((st) => `${st.name} (step ${st.id})`).join(', ')}. sentinel_test checks its sources there; it runs once it is on: the user turns it on from its page, or you do with sentinel_resume when they ask.`;
    },
    run: async (ref) => {
      const s = far(ref);
      if (!s) return tools.run(ref);
      watched();
      const run = (await d.guests.call('sentinel.run', [s.id])) as RunSummary;
      return run.state === 'skipped' ? `“${s.name}” didn’t run: ${run.headline}` : `Started “${s.name}” on ${s.from?.name} (\`sentinel:${s.id}\`).`;
    },
    test: async (ref) => {
      const s = far(ref);
      if (!s) return tools.test(ref);
      watched();
      return ((await d.guests.call('sentinel.test', [s.id])) as SentinelTest).text;
    },
    pause: async (ref) => {
      const s = far(ref);
      if (!s) return tools.pause(ref);
      watched();
      await d.guests.call('sentinel.pause', [s.id, true]);
      return `“${s.name}” is paused on ${s.from?.name}; sentinel_resume or its page turns it back on`;
    },
    resume: async (ref) => {
      const s = far(ref);
      if (!s) return tools.resume(ref);
      watched();
      await d.guests.call('sentinel.pause', [s.id, false]);
      return `“${s.name}” is on (\`sentinel:${s.id}\`): ${scheduleSentence(s.trigger)}. ${whereWords(s)}.`;
    },
    get: (ref) => {
      const s = far(ref);
      return s ? `“${s.name}” (${scheduleSentence(s.trigger)}) ${s.paused ? 'is paused' : 'is on'}. ${about(s)}As material:\n${sentinelMaterial(s)}` : tools.get(ref);
    },
    update: async (ref, given) => {
      const s = far(ref);
      if (!s) return tools.update(ref, given);
      watched();
      const next = (await d.guests.call('sentinel.update', [s.id, d.patch(given) as never])) as Sentinel;
      return `Changed “${next.name}” on ${s.from?.name} (${Object.keys(given).join(', ') || 'nothing'}): ${scheduleSentence(next.trigger)}; ${next.steps.length} ${next.steps.length === 1 ? 'step' : 'steps'}. ${next.paused ? 'It is paused.' : 'It stays on: its next run uses the change.'} \`sentinel:${s.id}\``;
    },
    remove: async (ref) => {
      const s = far(ref);
      if (!s) return tools.remove(ref);
      watched();
      await d.guests.call('sentinel.remove', [s.id]);
      return `Deleted “${s.name}” from ${s.from?.name}.`;
    },
    runs: async (ref) => {
      const s = far(ref);
      if (!s) return tools.runs(ref);
      const runs = (await d.guests.call('sentinel.runs', [s.id])) as readonly RunSummary[];
      if (!runs.length) return `“${s.name}” hasn’t run yet.`;
      const models = (r: RunSummary): string => [...new Set(r.steps.flatMap((st) => st.ranWith ?? []))].join(', ');
      return [`“${s.name}” on ${s.from?.name}: ${runs.length} ${runs.length === 1 ? 'run' : 'runs'}, newest first.`, ...runs.slice(0, 100).map((r) => `- ${r.id} · ${new Date(r.startedAt).toLocaleString()} · ${r.state}${r.headline ? ` · ${firstLine(r.headline, 120)}` : ''}${models(r) ? ` · ran with ${models(r)}` : ''}`)].join('\n');
    },
    deleteRuns: async (ref, which, what) => {
      const s = far(ref);
      if (s) throw new Error(`“${s.name}” is on ${s.from?.name}: delete its runs from a run’s page (••• › Delete Run…)`);
      return tools.deleteRuns(ref, which, what);
    },
  };
}
