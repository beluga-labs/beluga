import { type ReactNode, useEffect } from 'react';
import type { NetworkState } from '@beluga/net/mesh/views.js';
import type { SocketClient } from '@beluga/ipc/socket-client.js';
import { Icon } from '../components/Icon.js';
import { type ActionItem, ActionsContext, ActionsDropdown } from '../components/SpecMenu.js';
import { Badge, Tip, cx } from '../components/ui.js';
import { copyText } from '../lib/copy.js';
import { useBeluga } from '../lib/beluga.js';
import { getPrefs, setPrefs, usePrefs } from '../lib/prefs.js';
import { GroupAvatar, PersonAvatar } from './Avatars.js';
import { chatTabs, closeTab, openTab } from './chat-model.js';
import { conversationOf, openGroupInvitation, shownState, sortFriends } from './net-model.js';
import { openNet } from './net-sheets.js';
import { openConversation, useNetwork, useSay } from './use-net.js';
import s from './network.module.css';

/**
 * Chats as tabs above the conversation: the channels and people you opened. Close a tab and the
 * chat stays in the sidebar; + starts a new channel or opens a friend (⌘W stays the window's: the
 * menu bar owns it).
 */

/**
 * Close a chat's tab (the conversation stays in the sidebar); the one on screen goes to its
 * neighbour, or to Overview if it was the last tab.
 */
export function closeChat(client: SocketClient, id: string, shown: string | undefined): void {
  const { open, next } = closeTab(getPrefs().chatTabs, id);
  setPrefs({ chatTabs: open });
  if (shown !== id) return;
  if (next) openConversation(client, next);
  else client.store.dispatch({ type: 'view', view: { kind: 'overview' } });
}

function tabInfo(id: string, net: NetworkState): { name: string; unread: number; icon: ReactNode } | undefined {
  const target = conversationOf(id);
  if (target?.kind === 'dm') {
    const f = net.friends.find((x) => x.peerId === target.peerId);
    return f ? { name: f.name, unread: f.unread, icon: <PersonAvatar name={f.name} id={f.peerId} state={shownState(f)} size={16} /> } : undefined;
  }
  const g = target ? net.groups.find((x) => x.id === target.groupId) : undefined;
  return g ? { name: g.name, unread: g.active ? g.unread : 0, icon: <GroupAvatar name={g.name} id={g.id} size={16} muted={!g.active} /> } : undefined;
}

export function ChatTabs({ shown }: { shown: string }) {
  const { client } = useBeluga();
  const net = useNetwork();
  const prefs = usePrefs();
  const say = useSay();
  const tabs = chatTabs(prefs.chatTabs, shown, net);
  // What's on screen has a tab (opened from the sidebar, a notification, a link).
  useEffect(() => {
    if (!getPrefs().chatTabs.includes(shown) && conversationOf(shown)) setPrefs({ chatTabs: openTab(getPrefs().chatTabs, shown) });
  }, [shown]);

  const newItems: ActionItem[] = [
    { label: 'New Channel…', icon: 'people', onSelect: () => openNet({ kind: 'new_group' }) },
    ...(net.friends.length
      ? [
          {
            label: 'Message',
            icon: 'chat' as const,
            onSelect: () => undefined,
            submenu: sortFriends(net.friends).map((f) => ({ label: f.name, onSelect: () => openConversation(client, `dm:${f.peerId}`) })),
          },
        ]
      : []),
    { label: 'Add a Friend…', icon: 'plus', separate: true, onSelect: () => openNet({ kind: 'add_friend' }) },
  ];
  const itemsFor = (id: string): ActionItem[] => {
    const target = conversationOf(id);
    const g = target?.kind === 'group' ? net.groups.find((x) => x.id === target.groupId) : undefined;
    const copyLink = async (): Promise<void> => {
      if (!g) return;
      const open = openGroupInvitation(net.invitations, g.id) ?? (await client.api.network['groups.invite'](g.id));
      await copyText(open.link);
      say(`Copied the invite link to ${g.name}`);
    };
    return [
      ...(g?.active && g.admin
        ? [
            { label: 'Add People…', icon: 'plus' as const, onSelect: () => openNet({ kind: 'add_people', groupId: g.id }) },
            { label: 'Copy Invite Link', icon: 'link' as const, onSelect: () => void copyLink().catch(() => undefined) },
          ]
        : []),
      ...(g ? [{ label: 'Channel Info', icon: 'info' as const, onSelect: () => openNet({ kind: 'group_info', groupId: g.id }) }] : []),
      { label: 'Close Tab', separate: true, onSelect: () => closeChat(client, id, shown) },
      { label: 'Close Other Tabs', disabled: tabs.length <= 1, onSelect: () => setPrefs({ chatTabs: [id] }) },
      ...(g?.active ? [{ label: 'Leave Channel…', danger: true, separate: true, onSelect: () => openNet({ kind: 'leave_group', groupId: g.id }) }] : []),
      ...(g && !g.active ? [{ label: 'Delete Channel…', danger: true, separate: true, onSelect: () => openNet({ kind: 'delete_group', groupId: g.id }) }] : []),
    ];
  };

  return (
    <div className={s.tabs} role="tablist" aria-label="Chats">
      {tabs.map((id) => {
        const info = tabInfo(id, net);
        if (!info) return null;
        const selected = id === shown;
        return (
          <ActionsContext key={id} items={() => itemsFor(id)}>
            <div className={cx(s.tab, selected && s.tabOn)} data-chat-tab={id}>
              <button
                type="button"
                role="tab"
                aria-selected={selected}
                className={s.tabMain}
                onClick={() => openConversation(client, id)}
                onAuxClick={(e) => {
                  if (e.button === 1) closeChat(client, id, shown);
                }}
              >
                <span className={s.tabIcon}>{info.icon}</span>
                <span className={s.tabName}>{info.name}</span>
                {info.unread && !selected ? <Badge count={info.unread} urgent /> : null}
              </button>
              <button type="button" className={s.tabClose} aria-label={`Close ${info.name}`} onClick={() => closeChat(client, id, shown)}>
                <Icon name="x" size={9} />
              </button>
            </div>
          </ActionsContext>
        );
      })}
      <ActionsDropdown items={newItems} align="start">
        <span>
          <Tip label="New channel, or message a friend">
            <button type="button" className={s.tabNew} aria-label="New chat">
              <Icon name="plus" size={12} />
            </button>
          </Tip>
        </span>
      </ActionsDropdown>
    </div>
  );
}
