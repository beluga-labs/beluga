import { Icon } from '../components/Icon.js';
import { Button, Tip, cx } from '../components/ui.js';
import s from './key-paste.module.css';
import t from './time-offer.module.css';

/**
 * The card above the box when a message starts with a time ("in 10 minutes check the build"): it
 * offers to send the message then, the way the key card offers to keep a key (KeyCard.tsx). Nothing
 * changes until you click: Schedule uses the time, Change… opens the full sheet at it, Keep as Words
 * (or esc) leaves the words alone and doesn't ask about them again.
 */
export interface TimeOffer {
  /** The words that say the time ("in 10 minutes"). */
  readonly phrase: string;
  /** When that is, in words ("today at 8:10"). */
  readonly when: string;
  /** The clock time alone, for the button ("8:10", "Fri 9:00"). */
  readonly clock: string;
  /** The box is a schedule already: the card asks only whether these words are its time. */
  readonly scheduling: boolean;
}

export interface TimeOfferCardProps {
  readonly offer: TimeOffer;
  readonly onUse: () => void;
  readonly onChange: () => void;
  readonly onKeepWords: () => void;
}

export function TimeOfferCard({ offer, onUse, onChange, onKeepWords }: TimeOfferCardProps) {
  const { phrase, when, clock, scheduling } = offer;
  return (
    <section className={cx(s.card, t.card)} role="dialog" aria-label="Send this later" data-time-offer>
      <header className={s.head}>
        <span className={cx(s.badge, t.badge)} aria-hidden="true">
          <Icon name="clock" size={14} />
        </span>
        <div className={s.titles}>
          <div className={s.title}>{scheduling ? 'Use this as the time?' : 'Send this later?'}</div>
          <div className={cx(s.sub, t.sub)}>
            <span className={t.phrase}>{phrase}</span>
            <Icon name="arrowRight" size={10} className={t.arrow} />
            <span className={t.when}>{when}</span>
          </div>
        </div>
        <Tip label="Keep as words" keys="esc">
          <button type="button" className={s.close} aria-label="Keep as words" onClick={onKeepWords}>
            <Icon name="x" size={12} />
          </button>
        </Tip>
      </header>
      <footer className={s.foot}>
        <span className={s.scope}>{scheduling ? `Sends here ${when}. The time words aren’t sent.` : `Sends here ${when}, not now. The time words aren’t sent.`}</span>
        <span className={s.buttons}>
          <Button size="small" variant="quiet" onClick={onKeepWords} data-time-words>
            Keep as Words
          </Button>
          <Button size="small" variant="quiet" onClick={onChange} data-time-change>
            Change…
          </Button>
          <Button size="small" variant="primary" icon="clock" onClick={onUse} data-time-use>
            Schedule for {clock}
          </Button>
        </span>
      </footer>
    </section>
  );
}
