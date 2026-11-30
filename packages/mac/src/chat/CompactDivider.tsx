import { memo, useState } from 'react';
import { Icon } from '../components/Icon.js';
import { cx } from '../components/ui.js';
import { Sheet } from '../dialogs/native/parts.js';
import { useApp } from '../lib/beluga.js';
import { type CompactItem, dividerText } from './context-model.js';
import { Markdown } from './Markdown.js';
import s from './context.module.css';

/**
 * Where Claude compacted its working memory. The chat above stays as it was; clicking the
 * divider opens the summary Claude continues from in a wide sheet that scrolls, so a long
 * summary never stretches the chat.
 */
export const CompactDivider = memo(function CompactDivider({ item }: { item: CompactItem }) {
  const [open, setOpen] = useState(false);
  // "Compacting…" only while Claude still is (a daemon that quit mid-way leaves it unfinished).
  const live = useApp((st) => Boolean(st.context[item.channel]?.compacting));
  const m = item.compact;
  const running = m.state === 'running' && live;
  const failed = m.state === 'failed' || (m.state === 'running' && !live);
  const text = dividerText(item, !live);
  return (
    <div className={cx(s.divider, running && s.running, failed && s.failed)} data-compact-divider={running ? 'running' : failed ? 'failed' : 'done'} role="separator" aria-label={text}>
      <div className={s.rule}>
        {m.state === 'done' ? (
          <button type="button" className={s.label} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)} title="Show what your agent kept">
            <Icon name="gauge" size={11} />
            {text}
            <Icon name="chevronRight" size={10} className={s.chev} />
          </button>
        ) : (
          <span className={s.label} role="status">
            {running ? <span className={s.shimmer}>{text}</span> : text}
          </span>
        )}
      </div>
      {open && m.state === 'done' ? (
        <Sheet title="What your agent kept" subtitle={`${text} · it continues from this; everything above stays in the chat.`} icon="gauge" className={s.reader} close={() => setOpen(false)}>
          <div className={`${s.summary} selectable`}>
            {m.summary ? <Markdown text={m.summary} paths localImages tasks /> : <div className={s.summaryEmpty}>Your agent didn’t share its summary for this one.</div>}
          </div>
        </Sheet>
      ) : null}
    </div>
  );
});
