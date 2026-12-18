import { useState } from 'react';
import type { SlackBriefView } from '@beluga/shared/slack-brief.js';
import { Icon } from '../components/Icon.js';
import { openExternal } from '../lib/system.js';
import s from './slack-brief.module.css';

/** Thread messages shown before "Show N more". */
const SHOWN = 3;

/**
 * A worktree's first message when a Slack mention started it (src/core/slack/brief.ts): who asked
 * where, their words, and the thread under them. The agent's note and tags stay out of sight.
 */
export function SlackBriefCard({ brief }: { brief: SlackBriefView }) {
  const [open, setOpen] = useState(false);
  const hidden = open ? 0 : Math.max(0, brief.thread.length - SHOWN);
  const lines = hidden ? brief.thread.slice(-SHOWN) : brief.thread;
  return (
    <div className={s.card} data-slack-brief="">
      <div className={s.head}>
        <Icon name="chat" size={12} />
        <span>
          {brief.followUp ? `${brief.asker} in Slack` : `${brief.asker} asked in Slack`}
          {brief.where ? <span className={s.where}> · {brief.where}</span> : null}
        </span>
      </div>
      {brief.ask ? <div className={s.ask}>{brief.ask}</div> : <div className={s.noWords}>No words: the thread says what to do.</div>}
      {lines.length ? (
        <div className={s.thread} aria-label="Slack thread">
          {hidden ? (
            <button type="button" className={s.more} onClick={() => setOpen(true)}>
              Show {hidden} earlier {hidden === 1 ? 'message' : 'messages'}
            </button>
          ) : null}
          {lines.map((line, i) =>
            line.who ? (
              <div key={i} className={s.line}>
                <span className={s.who}>{line.who}</span>
                <span className={s.text}>{line.text}</span>
              </div>
            ) : (
              <div key={i} className={s.gap}>{line.text}</div>
            ),
          )}
        </div>
      ) : null}
      {brief.files.length ? (
        <div className={s.files}>
          {brief.files.map((f, i) => (
            <span key={i} className={s.file} title={`${f.who}'s ${f.kind === 'image' ? 'image' : 'file'}`}>
              <Icon name={f.kind === 'image' ? 'image' : 'file'} size={11} />
              {f.name}
            </span>
          ))}
        </div>
      ) : null}
      {brief.link ? (
        <button type="button" className={s.link} onClick={() => void openExternal(brief.link!)}>
          Open in Slack <Icon name="external" size={11} />
        </button>
      ) : null}
    </div>
  );
}
