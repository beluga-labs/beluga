import { type ReactElement, useState } from 'react';
import type { AppState } from '@beluga/core/store.js';
import { type SlackEndKind, slackEndsOf, slackPlace } from '@beluga/core/slack/offers.js';
import type { SocketClient } from '@beluga/ipc/socket-client.js';
import { Checkbox } from '../components/Alert.js';
import { useApi, useApp } from './beluga.js';
import { openSheet } from './sheets.js';
import { sameDeep } from './stable.js';

/**
 * A chat started from Slack is about to end (docs/slack.md): the dialog that merges, archives or
 * deletes it offers a summary for its thread. Beluga writes and posts it before the chat goes.
 */

export interface SlackOffer {
  /** The checkbox, or null when no Slack thread waits for an answer. */
  readonly box: ReactElement | null;
  /** Keep the choice: called right before the action, on the same connection, so Beluga has it first. */
  readonly answer: () => void;
}

function offerOf(st: AppState, ids: readonly string[], what: SlackEndKind): { readonly chats: readonly string[]; readonly to: string } {
  const open = st.slack.ends ?? [];
  if (!open.length) return { chats: [], to: '' };
  const all = st.projects.flatMap((p) => p.workspaces);
  const chats = slackEndsOf(all, ids, what, (c) => open.includes(c));
  return { chats, to: chats.length === 1 ? slackPlace(all, chats[0]!) : `their ${chats.length} Slack threads` };
}

export function useSlackOffer(ids: readonly string[], what: SlackEndKind): SlackOffer {
  const api = useApi();
  const { chats, to } = useApp((st) => offerOf(st, ids, what), sameDeep);
  const [send, setSend] = useState(false);
  if (!chats.length) return { box: null, answer: () => undefined };
  const one = chats.length === 1;
  const then = what === 'merge' ? '' : ` It leaves the sidebar now, and Beluga ${what}s it once the summary is posted.`;
  return {
    box: <Checkbox checked={send} onChange={setSend} label={`Send a summary to ${to}${what === 'merge' ? '' : ' first'}`} detail={`Beluga reads the ${one ? 'chat' : 'chats'} and writes a few sentences.${one ? then : then.replace('It leaves', 'They leave').replace(' it once the summary is', ' them once the summaries are')}`} />,
    // Nobody hears of it here when this fails: Beluga then asks in the chat itself.
    answer: () => void api.slack.endSummary([...chats], send).catch(() => undefined),
  };
}

/** A merge button with no dialog of its own: ask first when the work came from Slack, else go on at once. */
export function askSlackFirst(client: SocketClient, wsId: string, label: string, run: () => void): void {
  if (!offerOf(client.store.getState(), [wsId], 'merge').chats.length) return run();
  openSheet({ kind: 'confirm', icon: 'merge', title: `${label}?`, message: 'This work was asked for in Slack.', confirm: label, slack: { ids: [wsId], what: 'merge' }, run });
}
