import type { Session } from '../core/session.js';
import type { RunSummary } from '../core/sentinel/model.js';
import type { Sentinels } from '../core/sentinel/sentinels.js';
import type { Store } from '../core/store.js';
import { WhalePlacesHere, attachPlaces } from './places-here.js';

/**
 * The demo's places: this computer, one of yours that is off, and the build-box once you joined it. What
 * it lacks is worked out as for a real one, from the demo whales and the demo factory's own answers.
 */

const HERE = 'd0'.repeat(8);
const OFF = 'd1'.repeat(8);
/** The tools the demo's whales used, by what they do: their made-up runs name none. */
const USED: Readonly<Record<string, readonly string[]>> = { 'Fix what broke': ['slack', 'claude-in-chrome'], 'Uptime guard': ['slack'] };

export function startDemoPlaces(session: Session, store: Store, sentinels: Sentinels, name: string, call: (method: string, args: readonly unknown[]) => unknown): () => void {
  const port = sentinels.coverPort();
  const used = (r: RunSummary): RunSummary => ({ ...r, steps: r.steps.map((st, i) => (i === 0 ? { ...st, used: USED[sentinels.get(r.sentinelId)?.name ?? ''] ?? [] } : st)) });
  attachPlaces(
    session,
    new WhalePlacesHere({
      prefs: () => store.getState().prefs,
      setList: (ids) => void session.setPrefs({ whalePlaces: [...ids] }),
      cover: async (id) => void session.setPrefs({ coverFactory: id, coverAuto: id !== '' }),
      here: () => ({ id: HERE, name }),
      computers: () => [{ id: OFF, name: 'Mac mini at home', online: false }],
      heard: () => undefined,
      factories: () => store.getState().factories ?? [],
      call: async (_factory, method, args) => call(method, args),
      items: () => sentinels.list(),
      runsOf: (id) => port.runsOf(id).map(used),
      lacks: () => undefined,
      coverView: () => undefined,
      facts: (s) => {
        const project = store.getState().projects.find((p) => p.id === s.projectId);
        return { pick: { runtime: 'claude' }, has: [], ...(project ? { project: { name: project.name } } : {}) };
      },
      servers: () => ['slack', 'linear'],
    }),
  );
  return () => attachPlaces(session, undefined);
}
