import type { Session } from '../core/session.js';
import type { DecisionModelChoice, DecisionModelView } from '../shared/capability-compare.js';
import { type DecisionServer, decisionModel, onThisComputer } from './adapters/decision-model.js';
import type { DecisionModel } from './ports/decision-model.js';

/**
 * The decision model the owner picked to compare with the other methods: a model of one of the local
 * servers Beluga knows (Settings › Agents › Local models), and only on this computer.
 */
type Host = Pick<Session, 'local' | 'store' | 'setPrefs'>;

/** Two lookups give the same one while nothing changed, so its name and its address can't part. */
export function pickedDecisionModel(host: Host): () => DecisionModel | undefined {
  let last: { readonly key: string; readonly model: DecisionModel } | undefined;
  return () => {
    const picked = host.store.getState().prefs.decisionModel;
    const server = picked ? serverOf(host, picked) : undefined;
    if (!picked || !server) return undefined;
    const key = JSON.stringify([picked, server]);
    if (last?.key !== key) last = { key, model: decisionModel(picked, server) };
    return last.model;
  };
}

/** Pick a model, or none. It's tried once first, so one that can't rank is never picked. */
export async function pickDecisionModel(host: Host, value: string | null): Promise<{ readonly error?: string }> {
  if (value !== null) {
    const found = host.local.resolve(value);
    if (!found) return { error: 'That model server isn’t in your list any more.' };
    if (!onThisComputer(found.baseUrl)) return { error: 'Pick a model server on this computer: what you wrote never goes to another one.' };
    try {
      await decisionModel(value, found, { ms: TRY_MS }).order('send an email', [{ id: 'a', text: 'send_email Send an email' }, { id: 'b', text: 'delete_file Delete a file' }]);
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) };
    }
  }
  host.setPrefs({ decisionModel: value });
  return {};
}
/** The first answer may wait for the model to load. */
const TRY_MS = 30_000;

export function decisionModelView(host: Host): DecisionModelView {
  const picked = host.store.getState().prefs.decisionModel;
  const choices = host.local.views().flatMap((e): DecisionModelChoice[] => {
    if (!onThisComputer(e.baseUrl) || !e.reachable) return [];
    return (e.models.length ? e.models : (e.found ?? [])).map((m) => ({ value: `${e.id}/${m}`, label: `${m} (${e.label})` }));
  });
  return { choices, ...(picked ? { picked, answers: choices.some((c) => c.value === picked) } : {}) };
}

function serverOf(host: Host, picked: string): DecisionServer | undefined {
  const found = host.local.resolve(picked);
  // Its address may have changed since it was picked.
  return found && onThisComputer(found.baseUrl) ? { baseUrl: found.baseUrl, model: found.model, ...(found.key ? { key: found.key } : {}) } : undefined;
}
