import { readsPrivate } from '../sentinel/clone.js';
import { sentinelOf } from '../sentinel/registry.js';
import type { Store } from '../store.js';
import type { OutsideService } from './service.js';

/** The demo: GitHub and Telegram are connected, and its first whale is let on both. Nobody is there, and nothing is sent. */
export function seedDemoOutside(store: Store, session: object, service: OutsideService): () => void {
  const off = store.subscribe(() => {
    const { projects, sentinel } = store.getState();
    const api = projects.find((p) => p.name === 'bob-api');
    const whale = sentinel.items.find((s) => s.steps.length && !s.friend && !s.from && !s.askedBy && !s.team);
    if (!api || !whale) return;
    off();
    // After the whales' own seeding: it still looks back in time while it runs.
    timer = setTimeout(() => {
      service.seed({
        github: { me: { id: '1', name: 'alex' }, repos: [{ projectId: api.id, host: 'github.com', owner: 'acme', repo: 'bob-api' }] },
        telegram: { token: 'pretend', bot: { id: '1', name: 'acme_pod_bot' }, me: { id: '1', name: 'Alex' }, places: [] },
      });
      if (sentinelOf(session)?.get(whale.id)) sentinelOf(session)?.setOutside(whale.id, { apps: ['github', 'telegram'], others: !readsPrivate(whale) });
    }, 500);
    timer.unref?.();
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  return () => {
    off();
    clearTimeout(timer);
  };
}
