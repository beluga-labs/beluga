import { useState } from 'react';
import type { TalkView } from '@beluga/core/sentinel/cover.js';
import { OUTSIDE_NAMES } from '@beluga/shared/outside.js';
import { Switch } from '../../dialogs/settings-controls.js';
import { useApp } from '../../lib/beluga.js';
import { useSentinelActions } from '../use-sentinel.js';

/**
 * The one switch for the factory that covers (docs/factory.md, They answer from there too): it posts and
 * answers where your whales are let while your computers are off. Beside that factory in the list, and as
 * a quiet line on a whale's page. Nothing where no whale is anywhere outside Beluga.
 */
export function CoverTalk({ className, its }: { readonly className: string; /** On a whale's page. */ readonly its?: true }) {
  const cover = useApp((st) => st.sentinel.cover);
  const a = useSentinelActions();
  /** As you just set it, until the factory answered. */
  const [mine, setMine] = useState<boolean>();
  const talk = cover?.talk;
  if (!cover || !talk) return null;
  const on = mine ?? talk.on;
  const set = (v: boolean): void => {
    setMine(v);
    void a.act(() => a.api.setCoverTalk(v)).finally(() => setMine(undefined));
  };
  const label = `Answer and post from ${cover.factory} while my computers are off`;
  return (
    <label className={className} data-cover-talk={on ? 'on' : 'off'}>
      <span>
        {label}
        <small>
          {its ? 'For all your whales. ' : ''}
          {says(cover.factory, talk, on)}
        </small>
      </span>
      <Switch on={on} onChange={set} label={label} />
    </label>
  );
}

const list = (names: readonly string[]): string => (names.length < 2 ? (names[0] ?? 'your apps') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)!}`);

function says(factory: string, talk: TalkView, on: boolean): string {
  if (on && talk.why) return `${talk.why}.`;
  if (!on && talk.ending) return `${factory} hasn’t said yet that the keys are gone from there. It does when it is on.`;
  // For GitHub nothing is given: it answers with your own sign-in there.
  const given = talk.apps.filter((x) => x !== 'github').map((x) => OUTSIDE_NAMES[x]);
  const keys = given.length ? `The keys for ${list(given)} are ${on ? '' : 'then '}kept there, and its admins could read them.` : `It uses your own GitHub sign-in on ${factory}, which its admins could read.`;
  return on && talk.github ? `${given.length ? `${keys} ` : ''}GitHub waits for your computer: sign in to it on ${factory} yourself, and it answers there too.` : keys;
}
