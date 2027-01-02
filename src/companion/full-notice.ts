import type { NoticeEvent } from '../core/notify.js';
import { THIS_COMPUTER } from '../shared/assistant.js';

/** What this computer says about Full Beluga on a phone (BLG-2000): it asks, it was let, it opened it. */
export function fullNotice(what: 'asked' | 'allowed' | 'opened', phone: string): NoticeEvent {
  const where = 'Settings › Devices › Phone';
  if (what === 'asked') return { kind: 'needsYou', title: `${phone} asks to open Full Beluga`, body: `It could then do everything you can do in Beluga on ${THIS_COMPUTER}. To let it, turn Full Beluga on in ${where}.` };
  if (what === 'allowed') return { kind: 'people', title: `${phone} may open Full Beluga now`, body: `Everything you can do in Beluga on ${THIS_COMPUTER}, over its encrypted link. Not you? Turn it off in ${where}.` };
  return { kind: 'people', title: `${phone} opened Full Beluga`, body: `Not you? Turn it off in ${where}: that cuts it off at once.` };
}
