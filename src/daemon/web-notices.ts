import type { NoticeEvent } from '../core/notify.js';
import { THIS_COMPUTER } from '../shared/assistant.js';
import type { WebAccessOptions } from './web-access.js';

/**
 * What this computer says about browsers (docs/security.md, Web access): a new one signed in, and
 * wrong passwords. If it wasn't you, the notice says where to sign it out.
 */
export const webNotices = (notify: (event: NoticeEvent) => void): Required<Pick<WebAccessOptions, 'onSignIn' | 'onWrong' | 'onPassword'>> => ({
  onSignIn: (browser) => notify({ kind: 'people', tag: 'joined', title: `${browser.name} signed in to Beluga`, body: `It can do what you can do on ${THIS_COMPUTER}. Not you? Remove it in Settings › Advanced › Web access.` }),
  onWrong: (what, browser) =>
    notify(
      what === 'link'
        ? { kind: 'problems', title: 'A browser link was used with wrong passwords', body: `${browser} typed five wrong passwords, so the link no longer works. Make a new one in Settings › Advanced › Web access.` }
        : { kind: 'problems', title: `Wrong passwords from ${browser}`, body: 'It has to wait before it can try again. Not you? Remove it in Settings › Advanced › Web access.' },
    ),
  onPassword: (what) =>
    notify({
      kind: 'people',
      title: what === 'set' ? 'The password for browsers changed' : 'Browsers need no password any more',
      body: what === 'set' ? 'Every browser has to give the new one. Not you? Set another and look through the browsers in Settings › Advanced › Web access.' : 'Every browser was signed out. Not you? Set one in Settings › Advanced › Web access.',
    }),
});
