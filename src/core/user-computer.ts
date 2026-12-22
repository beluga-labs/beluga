import type { AskUserComputer } from '../agent/user-computer-tool.js';
import { memberAsksOf } from '../factory/ask-member.js';
import { hostFactoriesOf } from '../factory/host.js';
import type { ComputerWant } from '../shared/computer-ask.js';
import type { Session } from './session.js';

/** What was asked for, in a line of the chat. */
function wantWords(w: ComputerWant): string {
  if (w.kind === 'projects') return 'its projects and their git status';
  if (w.kind === 'find') return `its tools for “${w.query}”`;
  if (w.kind === 'tool') return `\`${w.tool.split('__').slice(1).join(' ')}\``;
  return `${w.kind === 'run' ? `\`${w.command}\`` : `\`${w.path}\``}${w.project ? ` in ${w.project}` : ''}`;
}
const size = (text: string): string => (text.length < 1024 ? `${text.length} characters` : `${Math.round(text.length / 1024)} KB`);

/**
 * On a factory: the user_computer tool of the run in `channel` (BLG-1701), when a member's own
 * message started it; undefined otherwise. The member is read again at each call, so a run another
 * member wrote into reaches nobody's computer. The chat says what was asked for and what came.
 */
export function userComputerOf(session: Session, channel: string): AskUserComputer | undefined {
  const asks = memberAsksOf(session);
  if (!asks || !session.host.memberRun?.(channel)) return undefined;
  return async (want) => {
    const run = session.host.memberRun(channel);
    if (!run) return 'Not available now: somebody else wrote in this turn too, so it is not only that user’s. Go on without it.';
    const name = hostFactoriesOf(session)[0]?.members.find((m) => m.peerId === run.member)?.name ?? 'The member';
    const say = (text: string, level: 'info' | 'warn' = 'info'): void => session.store.dispatch({ type: 'system', channel, text, level });
    const what = wantWords(want);
    const answer = await asks.ask({ member: run.member, chat: channel, want, signal: run.signal, onAsking: () => say(`Asked ${name} for ${what} on their computer. Waiting for their answer there.`) });
    switch (answer.state) {
      case 'sent':
        say(`${name}’s computer sent ${what} (${size(answer.text)}).`);
        return answer.text;
      case 'offline':
        say(`${name}’s computer is offline or asleep, so it didn’t send ${what}.`, 'warn');
        return `${name}’s computer is offline or asleep. Go on with what you can do here, and say what is missing.`;
      case 'old':
        return `Beluga on ${name}’s computer is too old for this: they update it there. Go on without it.`;
      case 'not_here':
        return `${name}’s computer answers only for a chat they wrote in from there, for some hours after. Go on without it, or ask them to write here from that computer.`;
      default:
        say(`${name}’s computer didn’t send ${what}${answer.state === 'declined' ? ': declined' : answer.state === 'unanswered' ? ': no answer yet' : ''}.`);
        return answer.text;
    }
  };
}
