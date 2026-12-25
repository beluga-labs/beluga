import { useMemo } from 'react';
import { botOf } from '@beluga/core/sentinel/bot.js';
import { FIRST_SENTINEL_CHAT, sentinelChatOf, sentinelChatTitle } from '@beluga/core/sentinel/model.js';
import { channelOf } from '@beluga/core/store.js';
import { activityOf } from '@beluga/ui/workspace-models.js';
import { Attention } from '../../chat/Attention.js';
import { ChatLog } from '../../chat/ChatLog.js';
import { Composer } from '../../chat/Composer.js';
import { SpeakerContext } from '../../chat/speaker.js';
import { Icon } from '../../components/Icon.js';
import { type ActionItem, ActionsDropdown } from '../../components/SpecMenu.js';
import { Button, IconButton } from '../../components/ui.js';
import { useActions } from '../../lib/actions.js';
import { useApi, useApp } from '../../lib/beluga.js';
import { openSheet } from '../../lib/sheets.js';
import { sameDeep } from '../../lib/stable.js';
import { useDark } from '../../lib/use-dark.js';
import { PickMenu } from '../../tasks/PickMenu.js';
import { useSentinelActions } from '../use-sentinel.js';
import { Creature, coatStyle } from './Creature.js';
import { Water } from './Water.js';
import v from '../../views/views.module.css';
import b from './bot.module.css';
import s from './pod-chat.module.css';

/** The water they are all in: nobody's own colour. */
const SEA = 'lagoon';
/** As many as swim beside each other without a crowd. */
const SHOWN = 5;

/** What to ask everybody, as it is said on the button, and in full. */
const ASKS: ReadonlyArray<{ readonly label: string; readonly say: string; readonly some?: boolean }> = [
  { label: 'What did you all find this week?', say: 'What did my whales find this week? Lead with anything that needs me.', some: true },
  { label: 'What needs me first?', say: 'What needs me first right now, across my whales? One line each, the most urgent on top.', some: true },
  { label: 'Who is missing? Look at my projects', say: 'Look at my projects and what they use, and suggest three whales I could have, each in one plain line. Set them up when I say yes.' },
  { label: 'Put what matters on a dashboard', say: 'Make me a dashboard with the numbers that matter across my projects and what my whales keep.' },
];

/**
 * The chat with all of them at once, a page like each one's own (BotChat.tsx): who is here on top, in
 * one water, then the conversation. Your agent answers for the pod: it knows each one and what they
 * found, and can make, change and turn on whichever you ask it to.
 */
export function PodChat() {
  const channel = channelOf(useApp((st) => st.view));
  const id = sentinelChatOf(channel) ?? FIRST_SENTINEL_CHAT;
  const items = useApp((st) => st.sentinel.items);
  const speaker = useMemo(
    () => ({
      name: 'The Pod',
      face: (
        <span className={s.mark}>
          <Icon name="sentinel" size={17} />
        </span>
      ),
    }),
    [],
  );
  // The ones that are up, first.
  const school = useMemo(() => [...items].sort((x, y) => Number(x.paused) - Number(y.paused)).slice(0, SHOWN).map(botOf), [items]);
  return (
    <div className={b.talk} data-sentinel-chat={id} data-testid="sentinel-pod-chat">
      <Head id={id} channel={channel} school={school} count={items.length} />
      <SpeakerContext.Provider value={speaker}>
        <div className={v.chat} data-drop-zone>
          <ChatLog key={channel} channel={channel} empty={<Meet school={school} />} />
          <Attention channel={channel} planInChat />
          <Composer />
        </div>
      </SpeakerContext.Provider>
    </div>
  );
}

type School = ReadonlyArray<ReturnType<typeof botOf>>;

function Head({ id, channel, school, count }: { id: string; channel: string; school: School; count: number }) {
  const actions = useActions();
  const api = useApi();
  const a = useSentinelActions();
  const dark = useDark();
  const chats = useApp((st) => st.sentinel.chats?.chats ?? [], sameDeep);
  // The chats' names, from what you wrote first in each (picked as text, so streaming doesn't redraw the bar).
  const titles = useApp((st) => JSON.stringify(chats.map((c) => sentinelChatTitle(c.channel, st.log))));
  const names = useMemo(() => JSON.parse(titles) as string[], [titles]);
  const has = useApp((st) => st.log.some((l) => l.channel === channel));
  const busy = useApp((st) => activityOf(st.log, channel).running);
  const name = names[chats.findIndex((c) => c.id === id)] ?? 'New chat';
  const show = (chat?: string): void => actions.run({ type: 'view', view: { kind: 'sentinel_chat', ...(chat ? { chat } : {}) } });
  const fresh = async (): Promise<void> => {
    const made = await a.act(() => api.sentinel.chatNew());
    if (made) show(made.id);
  };
  const more: ActionItem[] = [
    { label: 'Clear', icon: 'x', hint: 'Its messages go, and the agent starts afresh; the chat stays', disabled: !has, onSelect: () => void a.act(() => api.sentinel.chatClear(id), 'Cleared. The agent starts a fresh conversation here') },
    {
      label: 'Delete Chat…',
      danger: true,
      onSelect: () =>
        openSheet({
          kind: 'confirm',
          title: `Delete “${name}”?`,
          message: 'Its messages and the agent’s memory of it go for good. Your whales and dashboards stay as they are.',
          confirm: 'Delete Chat',
          destructive: true,
          // The one now open (the next, or a fresh first one) is shown.
          run: () => void a.act(() => api.sentinel.chatDelete(id), 'Deleted the chat').then(() => show()),
        }),
    },
  ];
  return (
    <header className={b.head} style={coatStyle(SEA, dark)} data-perk>
      <Water />
      {/* Before the first word they are in the middle of the page. */}
      {school.length && has ? (
        <span className={s.school}>
          {school.map((bot, i) => (
            <Creature key={i} bot={bot} size={i ? 42 : 52} />
          ))}
        </span>
      ) : null}
      <div className={b.who}>
        <span className={s.name}>Everyone</span>
        <span className={s.sub}>{busy ? 'Thinking…' : count ? `Ask all ${count} at once` : 'Nobody here yet'}</span>
      </div>
      <span className={b.grow} />
      {chats.length > 1 ? (
        <PickMenu<string>
          label="Chats"
          choices={chats.map((c, i) => ({ value: c.id, label: names[i] ?? 'New chat', mark: <Icon name="chat" size={13} /> }))}
          chosen={[id]}
          onPick={(chat) => (void a.act(() => api.sentinel.chatOpen(chat)), show(chat))}
        >
          <button type="button" className={s.pick} aria-label={`Chat: ${name}`}>
            <span>{name}</span>
            <Icon name="chevronDown" size={10} />
          </button>
        </PickMenu>
      ) : null}
      {has ? (
        <Button size="regular" icon="plus" onClick={() => void fresh()}>
          New Chat
        </Button>
      ) : null}
      <ActionsDropdown items={more}>
        <IconButton size="small" icon="more" label="More for this chat" />
      </ActionsDropdown>
    </header>
  );
}

/** Before anyone wrote in it: all of them, looking your way, and a few things to ask. */
function Meet({ school }: { school: School }) {
  const actions = useActions();
  const dark = useDark();
  // The middle one is nearest, the ones beside it a little behind.
  const across = [3, 1, 0, 2, 4].flatMap((i) => (school[i] ? [{ bot: school[i], size: [148, 112, 112, 84, 84][i]!, at: i }] : []));
  return (
    <div className={s.meet} data-testid="sentinel-starts" data-perk>
      {across.length ? (
        <div className={s.sea} style={coatStyle(SEA, dark)}>
          <Water />
          {across.map((x) => (
            <span key={x.at} style={{ zIndex: 5 - x.at }}>
              <Creature bot={x.bot} size={x.size} mood="happy" />
            </span>
          ))}
        </div>
      ) : null}
      <h2 className={b.meetTitle}>{school.length ? 'What do you want to know?' : 'Who do you need?'}</h2>
      <div className={s.asks} role="group" aria-label="Things to ask">
        {ASKS.filter((x) => school.length || !x.some).map((x) => (
          <button key={x.label} type="button" className={b.start} onClick={() => actions.submit(x.say)}>
            {x.label}
          </button>
        ))}
      </div>
    </div>
  );
}
