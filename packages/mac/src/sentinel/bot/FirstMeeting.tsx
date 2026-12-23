import type { CreatureTint, Species } from '@beluga/shared/creature.js';
import { Icon } from '../../components/Icon.js';
import { FIRST_SENTINEL_CHAT, sentinelChatChannel } from '@beluga/core/sentinel/model.js';
import { useActions } from '../../lib/actions.js';
import { useApi, useApp } from '../../lib/beluga.js';
import { openSheet } from '../../lib/sheets.js';
import { Creature } from './Creature.js';
import { useMakeOne } from './make-one.js';
import { TellNew } from './TellNew.js';
import s from './pod.module.css';

/** What a first one could do, one tap each: it is made and told. */
const IDEAS: ReadonlyArray<{ readonly label: string; readonly prompt: string }> = [
  { label: 'A morning brief', prompt: 'Every weekday morning, tell me on my phone what changed in my projects and what needs me first.' },
  { label: 'Watch my website', prompt: 'Check my website every 5 minutes and tell me the moment it stops answering, and when it’s back.' },
  { label: 'Fix failing tests', prompt: 'When the tests fail on GitHub for one of my projects, fix it and open a pull request for me to merge.' },
  { label: 'Sort my downloads', prompt: 'When a file lands in Downloads, tell me in one line what it is and where it belongs.' },
];
const SUGGEST = 'I’m new to Sentinel. Look at my projects and what they use, and suggest three helpers I could have, each in one plain line. Set them up when I say yes.';

const LITTLE_POD: ReadonlyArray<{ readonly species: Species; readonly tint: CreatureTint; readonly size: number }> = [
  { species: 'narwhal', tint: 'heather', size: 104 },
  { species: 'beluga', tint: 'sage', size: 156 },
  { species: 'orca', tint: 'slate', size: 112 },
];

/** Nobody here yet: who they are, one box, and a few first jobs. */
export function FirstMeeting() {
  const make = useMakeOne();
  const api = useApi();
  const actions = useActions();
  const active = useApp((st) => st.sentinel.chats?.active ?? FIRST_SENTINEL_CHAT);
  const talked = useApp((st) => st.log.some((l) => l.channel === sentinelChatChannel(active)));
  const talk = (words?: string): void => {
    if (words) void api.session.submit(words, { channel: sentinelChatChannel(active) });
    actions.run({ type: 'view', view: { kind: 'sentinel_chat', chat: active } });
  };
  return (
    <div className={s.first} data-testid="sentinel-first">
      <div className={s.firstPod} aria-hidden="true">
        {LITTLE_POD.map((c) => (
          <Creature key={c.species} bot={c} size={c.size} />
        ))}
      </div>
      <h1 className={s.firstTitle}>Someone to keep an eye on things</h1>
      <p className={s.firstLine}>Say what you want done, and one of them takes it: it sets itself up, works while you don’t, and tells you what it found. Nothing runs until you turn it on.</p>
      <TellNew large />
      <div className={s.ideas} role="group" aria-label="First jobs">
        {IDEAS.map((x) => (
          <button key={x.label} type="button" className={s.idea} onClick={() => void make(x.prompt)}>
            {x.label}
          </button>
        ))}
        <button type="button" className={s.idea} data-lead onClick={() => talk(SUGGEST)}>
          <Icon name="sparkles" size={13} />
          Suggest some for me
        </button>
      </div>
      <div className={s.firstFoot}>
        {talked ? (
          <button type="button" className={s.link} onClick={() => talk()}>
            Back to your conversation
          </button>
        ) : null}
        <button type="button" className={s.link} onClick={() => openSheet({ kind: 'new_sentinel', way: 'recipe' })}>
          Every recipe
        </button>
        <button type="button" className={s.link} onClick={() => openSheet({ kind: 'new_sentinel', way: 'build' })}>
          Build one step by step
        </button>
      </div>
    </div>
  );
}
