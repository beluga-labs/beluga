import { readCode } from '@beluga/direct/code.js';
import { Opening } from './open.js';
import type { StartActions, StartState } from './state.js';
import { forgetHome, homes, say, word } from './store.js';
import { makeView } from './view.js';

/**
 * The start page: what a phone opens first, and again whenever Beluga can't show at once (docs/web.md, "The start
 * page"). Everything after the # stays on this phone, and leaves the address bar as soon as it's read.
 */

const asked = location.hash.slice(1);
const wants = new URLSearchParams(location.search);
// What Beluga was opened for (a notification) goes on with it.
const go = /^go=/.test(asked) ? `#${asked}` : '';
const choosing = wants.has('computers');
const link = location.href;

const can = (): boolean => 'serviceWorker' in navigator && typeof RTCPeerConnection !== 'undefined' && Boolean(globalThis.crypto?.subtle) && typeof indexedDB !== 'undefined' && typeof caches !== 'undefined';
const standalone = (): boolean => (navigator as { standalone?: boolean }).standalone === true || matchMedia('(display-mode: standalone)').matches;
/** A page inside another app keeps nothing, and can't be put on the Home Screen. */
const inside = (): boolean => {
  const ua = navigator.userAgent;
  return !standalone() && (/; wv\)|FBAN|FBAV|Instagram|Line\//.test(ua) || (/iPhone|iPad/.test(ua) && !/Safari\//.test(ua)));
};

async function start(root: HTMLElement): Promise<void> {
  let opening: Opening | undefined;
  let yes: () => void = () => undefined;
  const enter = async (): Promise<void> => {
    // Beluga's own page is the worker's to give: without it this page would only load again.
    await navigator.serviceWorker.ready;
    // (Going to the same address but for the # would load nothing.)
    history.replaceState(null, '', `/${go}`);
    location.reload();
  };
  const fresh = (): Opening => {
    opening?.stop();
    return (opening = new Opening((s) => view.show(s), () => void enter()));
  };
  const pick = async (): Promise<void> => {
    opening?.stop();
    const all = (await homes()).map(({ id, name }) => ({ id, name }));
    const current = await word('current');
    show(all.length ? { at: 'computers', all, ...(current ? { current } : {}) } : { at: 'welcome' });
  };
  const open = async (id?: string): Promise<void> => {
    const home = (await homes()).find((h) => h.id === id);
    if (!home) return show({ at: 'welcome' });
    void fresh().known(home);
  };
  const actions: StartActions = {
    yes: () => yes(),
    back: () => void (word('current').then((c) => (c ? open(c) : pick()))),
    password: (text) => opening?.password(text),
    again: () => opening?.retry(),
    open: (id) => void open(id),
    forget: (id) => void forgetHome(id).then(pick),
    computers: () => void pick(),
  };
  const view = makeView(root, actions);
  const show = (s: StartState): void => view.show(s);

  const told = /^hand=/.test(asked) ? asked.slice(5) : wants.has('c') ? asked : undefined;
  const code = told === undefined ? undefined : readCode(told);
  // Opened inside another app, it has to go on in the browser, code and all.
  if (told !== undefined && inside()) return show({ at: 'inside', link });
  if (location.hash || location.search) history.replaceState(null, '', location.pathname);
  if (!can()) return show({ at: 'trouble', what: 'browser' });
  await navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' });

  const all = await homes();
  if (told !== undefined && !code) return show({ at: 'trouble', what: 'not-a-code' });
  if (code) {
    const there = all.find((h) => h.id === code.computer);
    const scan = (): void => void fresh().code(code);
    // Known already: the way it has works, unless it was removed there. A link doesn't change which one is open: you do.
    const current = await word('current');
    if (there && current !== undefined && current !== there.id) return pick();
    if (there) return void fresh().known(there, scan);
    // Anyone can send a link. An icon's own code is believed only where an icon opens it, on a phone that has nothing yet;
    // a first computer is asked for its password, which says whose it is.
    if (!all.length && (code.kind === 'link' || standalone())) return scan();
    yes = scan;
    return show({ at: 'another', have: all.map(({ id, name }) => ({ id, name })) });
  }
  if (choosing) return pick();
  const gone = await word('removed');
  if (gone !== undefined) {
    await say('removed', undefined);
    return show({ at: 'trouble', what: 'removed', computer: { id: '', name: gone } });
  }
  return open((await word('current')) ?? all[0]?.id);
}

// Nobody shows this page inside theirs. (GitHub Pages can't say so for it.)
if (top === self) void start(document.getElementById('root')!);
