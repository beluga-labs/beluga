import type { ReactNode } from 'react';
import type { Tile } from '@beluga/core/sentinel/dashboard-model.js';
import { useApp } from '../../lib/beluga.js';
import w from '../board/widgets.module.css';
import { End } from './End.js';
import { useEnds } from './use-ends.js';
import s from './ends.module.css';

/** Loose ends on a dashboard: the most pressing ones, with their buttons. */
export function OpenEnds({ tile, titleInput }: { tile: Tile; titleInput?: ReactNode }) {
  const ends = useEnds(tile.sentinelId);
  const items = useApp((st) => st.sentinel.items);
  return (
    <div className={s.tile}>
      <span className={w.label}>{titleInput ?? <span>{tile.title ?? 'Loose ends'}</span>}</span>
      {ends.length ? (
        <ul>
          {ends.slice(0, tile.height === 2 ? 6 : 3).map((e) => {
            const item = items.find((x) => x.id === e.sentinelId);
            return item ? <End key={e.id} e={e} item={item} /> : null;
          })}
        </ul>
      ) : (
        <p>Nothing is open</p>
      )}
    </div>
  );
}
