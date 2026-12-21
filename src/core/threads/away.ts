import type { ThreadStartInput } from '../../agent/types.js';
import type { AgentRef } from '../../protocol.js';
import { checkModel, needPlace, type TaskPlace, type TaskPlaces } from '../board/task-places.js';

/**
 * A thread on another place (BLG-1667): "this thread starts on lucebox, with Qwen". It starts there
 * the way a chat or a board task does (the place model and TaskPlaces: the project made ready there,
 * a worktree with the task as its first message, the model and, on a factory, Runs With). An
 * offline place or a model that isn't there is a plain error that lists what there is.
 */

/** A thread started elsewhere, as this computer remembers it. */
export interface AwayThread {
  readonly parent: string;
  readonly place: string;
  readonly placeName: string;
  /** Its worktree there. */
  readonly worktree: string;
  readonly title: string;
  readonly model?: string;
  readonly startedAt: number;
}

/** The place a thread_start asks for: none or `here` → undefined (it runs here). */
export function awayPlace(places: TaskPlaces | undefined, input: Pick<ThreadStartInput, 'place'>): TaskPlace | undefined {
  const want = input.place?.trim();
  if (!want || want.toLowerCase() === 'here') return undefined;
  if (!places) throw new Error('A thread on another computer or a factory needs the Beluga app with your computers or a factory.');
  const at = needPlace(places, want);
  return at === 'here' ? undefined : at;
}

export interface AwayStartInput {
  readonly parent: string;
  readonly projectId: string;
  readonly title: string;
  readonly prompt: string;
  readonly agent?: AgentRef;
  readonly readOnly: boolean;
}

/** Start the thread on `place` → what it is now, kept by the caller. */
export async function startAwayThread(places: TaskPlaces, place: TaskPlace, input: AwayStartInput, now = Date.now()): Promise<AwayThread> {
  if (input.readOnly) throw new Error(`A read-only thread runs here. Leave out place, or use where "worktree" to start it on ${place.name}.`);
  if (!place.online) throw new Error(`${place.name} is offline now. Places: ${places.names().join(', ')}. Start it here, or again when ${place.name} is back.`);
  const runsWith = place.kind === 'factory' ? places.defaultRunsWith(place, input.agent?.model) : undefined;
  const model = checkModel(places, place, input.agent, runsWith);
  const worktree = await places.start(place, { project: input.projectId, name: input.title, prompt: input.prompt, ...(input.agent ? { agent: input.agent } : {}), ...(runsWith ? { runsWith } : {}) });
  return { parent: input.parent, place: place.id, placeName: place.name, worktree, title: input.title, ...(model ? { model } : {}), startedAt: now };
}

/** What thread_start says about a thread started elsewhere. */
export const awayStartedWords = (t: AwayThread): string =>
  `Started the thread on ${t.placeName}${t.model ? ` with ${t.model}` : ''}, in its worktree ${t.worktree} there. Its chat is on ${t.placeName}: open it there (the sidebar lists ${t.placeName}'s work). Its result does not come back into this chat by itself; thread_status lists it with its place.`;

/** thread_status's lines for the threads started elsewhere from this chat. */
export const awayStatusLines = (list: readonly AwayThread[]): string[] => list.map((t) => `- on ${t.placeName}: "${t.title}"${t.model ? ` (${t.model})` : ''}, worktree ${t.worktree} there`);
