import { useState } from 'react';
import type { Sentinel, SentinelPatch } from '@beluga/core/sentinel/model.js';
import { botOf } from '@beluga/core/sentinel/bot.js';
import { Icon } from '../../components/Icon.js';
import { IconButton } from '../../components/ui.js';
import { AccountsBanner } from '../place.js';
import { VariablesCard } from '../VariablesCard.js';
import { coatStyle } from '../bot/Creature.js';
import { HowITalk } from '../bot/HowITalk.js';
import { useDark } from '../../lib/use-dark.js';
import { Files } from '../files/Files.js';
import { Days } from './Days.js';
import { Keeps } from './Keeps.js';
import { Knows } from './Knows.js';
import { Lives } from './Lives.js';
import { MayDo } from './MayDo.js';
import { Now } from './Now.js';
import { OnMind } from './OnMind.js';
import { Reach } from './Reach.js';
import { Story } from './Story.js';
import { Tells } from './Tells.js';
import { ThinksWith } from './ThinksWith.js';
import { Useful } from './Useful.js';
import s from './inside.module.css';

/**
 * A sentinel's own page, beside its chat (docs/sentinel-bots.md): it tells you about itself. How
 * things stand now, whether it was of use, and how far it may go. The rest is a click away under
 * Settings: its story, how it is with you, what is on its mind, how it reaches you, what it
 * remembers. Everything saves at once. The parts it is built from are one step further, Under the Hood.
 */
export function Inside({ item, save, close, onHood }: { item: Sentinel; save: (patch: SentinelPatch) => void; close: () => void; onHood: (part: 'steps' | 'runs' | 'memory' | 'limits', stepId?: string) => void }) {
  const me = botOf(item);
  const dark = useDark();
  const [more, setMore] = useState(false);
  return (
    <div className={s.inside} style={coatStyle(me.tint, dark)} data-testid="sentinel-inside">
      <header className={s.head}>
        <h2>About {me.name}</h2>
        <IconButton size="small" icon="x" label="Close Details" onClick={close} />
      </header>
      <div className={s.body}>
        <AccountsBanner item={item} save={save} />
        <Now item={item} />
        <Useful item={item} />
        <MayDo item={item} save={save} />
        <button type="button" className={s.hood} aria-expanded={more} onClick={() => setMore(!more)}>
          <Icon name={more ? 'chevronDown' : 'chevronRight'} size={12} />
          Settings
          <span>my job, how I reach you, what I know</span>
        </button>
        {more ? (
          <div className={s.settings}>
            <Story item={item} save={save} onStep={(id) => onHood('steps', id)} />
            <Files item={item} />
            <Days item={item} />
            <section className={s.block} aria-label="How I am">
              <h3 className={s.title}>How I am</h3>
              <HowITalk bot={me} onPick={(manner) => save({ bot: { manner } })} />
            </section>
            <Tells item={item} save={save} />
            <OnMind item={item} save={save} />
            {item.from ? null : <ThinksWith item={item} save={save} />}
            <Reach item={item} save={save} />
            <Knows item={item} save={save} />
            <Lives item={item} save={save} />
            <Keeps item={item} save={save} onAll={() => onHood('memory')} />
            <section className={s.block} aria-label="What I can use">
              <h3 className={s.title}>What I can use</h3>
              <VariablesCard item={item} />
              {item.from || item.friend ? null : <p className={s.also}>I can also look around Beluga itself and change things in it for you: settings, worktrees, git, checks. When it is risky, I ask you first.</p>}
            </section>
          </div>
        ) : null}
        <button type="button" className={s.hood} onClick={() => onHood('steps')}>
          <Icon name="wrench" size={13} />
          Under the Hood
          <span>every step, run and limit</span>
        </button>
      </div>
    </div>
  );
}
