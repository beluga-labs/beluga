import { botChannel } from '@beluga/core/sentinel/bot.js';
import { useApi } from '../../lib/beluga.js';
import { describedName } from '../sentinel-model.js';
import { useSentinelActions } from '../use-sentinel.js';

/** A new sentinel from your words: it is there at once, asleep, and you're in its chat, where it sets itself up. */
export function useMakeOne(): (words: string, projectId?: string) => Promise<boolean> {
  const a = useSentinelActions();
  const api = useApi();
  return async (words, projectId) => {
    const text = words.trim();
    if (!text) return false;
    const made = await a.act(() => a.create({ name: describedName(text), projectId: projectId ?? null, trigger: { kind: 'manual' }, steps: [] }));
    if (!made) return false;
    a.open(made.id);
    void api.session.submit(text, { channel: botChannel(made.id) });
    return true;
  };
}
