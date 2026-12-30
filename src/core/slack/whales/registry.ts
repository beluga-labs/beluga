import type { WhaleSlack } from './service.js';

/** Which whales' Slack part serves a session (the daemon's). */
const all = new WeakMap<object, WhaleSlack>();

export const attachWhales = (session: object, whales: WhaleSlack | undefined): void => void (whales ? all.set(session, whales) : all.delete(session));
export const whalesInSlack = (session: object): WhaleSlack | undefined => all.get(session);
export function needWhales(session: object): WhaleSlack {
  const w = all.get(session);
  if (!w) throw new Error('Whales join Slack from the Beluga app on your own computer, not from a factory');
  return w;
}
