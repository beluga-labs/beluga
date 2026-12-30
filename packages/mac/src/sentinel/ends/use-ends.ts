import { useMemo } from 'react';
import { type LooseEnd, shownEnds } from '@beluga/core/sentinel/ends.js';
import type { ActionItem } from '../../components/SpecMenu.js';
import { useApp } from '../../lib/beluga.js';
import { useClock } from '../../lib/window-active.js';
import { useSentinelActions } from '../use-sentinel.js';

const HOUR = 3_600_000;

/** The open ones you haven't put off, the most pressing first (of one whale, when named). */
export function useEnds(sentinelId?: string): readonly LooseEnd[] {
  const all = useApp((st) => st.sentinel.pod?.ends);
  const now = useClock(true, 60_000);
  return useMemo(() => shownEnds(all, now, sentinelId), [all, now, sentinelId]);
}

const morning = (days: number): number => {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days, 9).getTime();
};
/** The days to Friday, or to the one after when it is that already. */
const toDay = (weekday: number): number => (weekday - new Date().getDay() + 7) % 7 || 7;

/** What you can always say to one: it is done, it doesn't matter, or not now. */
export function useEndMenu(): (e: LooseEnd) => ActionItem[] {
  const a = useSentinelActions();
  return (e) => {
    const later = (until: number): void => void a.act(() => a.api.endLater(e.id, until), 'I’ll remind you then');
    if (e.state === 'closed') return [{ label: 'Open Again', icon: 'undo', onSelect: () => void a.act(() => a.api.endSettle(e.id, 'open')) }];
    return [
      { label: 'Done', icon: 'check', hint: 'It is settled', onSelect: () => void a.act(() => a.api.endSettle(e.id, 'done'), 'Settled') },
      {
        label: 'Remind Me',
        icon: 'clock',
        submenu: [
          { label: 'In Three Hours', onSelect: () => later(Date.now() + 3 * HOUR) },
          { label: 'Tomorrow Morning', onSelect: () => later(morning(1)) },
          ...(toDay(5) > 1 ? [{ label: 'On Friday', onSelect: () => later(morning(toDay(5))) }] : []),
          { label: 'Next Monday', onSelect: () => later(morning(toDay(1))) },
        ],
        onSelect: () => undefined,
      },
      { label: 'Not Important', icon: 'x', hint: 'You won’t hear of it unless it really changes', separate: true, onSelect: () => void a.act(() => a.api.endSettle(e.id, 'ignored'), 'Left alone') },
    ];
  };
}
