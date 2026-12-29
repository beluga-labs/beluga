import { type ReactNode, useState } from 'react';
import { type BriefView, accessWords, authorWords } from '../../../../src/shared/request-brief.js';
import { Icon } from '../components/Icon.js';
import s from './brief.module.css';

/**
 * A friend's request in plain words, wherever you're asked about it (the pop-up, the request sheet,
 * a card in a chat): whether anything changes and what it does, and behind See more the steps, who
 * wrote this, and the request itself, word for word.
 */

const ACCESS_ICON = { read: 'eye', change: 'pencil', unclear: 'alert' } as const;
const accessOf = (b: BriefView): keyof typeof ACCESS_ICON => (b.by === 'none' ? 'unclear' : b.changes ? 'change' : 'read');

export function Effects({ brief }: { brief: BriefView }) {
  const access = accessOf(brief);
  return (
    <div className={s.brief}>
      <span className={s.access} data-access={access}>
        <Icon name={ACCESS_ICON[access]} size={12} />
        {accessWords(brief)}
      </span>
      <ul className={s.effects} aria-label="What it does">
        {brief.effects.map((e) => (
          <li key={e}>{e}</li>
        ))}
      </ul>
    </div>
  );
}

/** `original`: the request, word for word. `children`: more about it (where it runs, what goes back). */
export function SeeMore({ brief, peer, original, children }: { brief?: BriefView | undefined; peer: string; original: string; children?: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={s.more}>
      <button type="button" className={s.toggle} aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name={open ? 'chevronDown' : 'chevronRight'} size={11} />
        {open ? 'See less' : 'See more'}
      </button>
      {open ? (
        <div className={s.detail} data-testid="request-detail">
          {brief?.steps.length ? (
            <>
              <div className={s.label}>What your agent would do</div>
              <ol className={s.steps}>
                {brief.steps.map((step, i) => (
                  <li key={i}>{step}</li>
                ))}
              </ol>
            </>
          ) : null}
          <div className={s.label}>What {peer} sent, word for word</div>
          <pre className={`${s.original} selectable`}>{original}</pre>
          {children}
          {brief ? <div className={s.author}>{authorWords(brief, peer)}</div> : null}
        </div>
      ) : null}
    </div>
  );
}
