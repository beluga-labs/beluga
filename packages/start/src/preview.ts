/**
 * Every state of the start page, to look at while it's drawn. Never published: the build leaves this file out.
 * `?state=<name>` shows one; without it, all of them side by side; `?flow` plays a first connection.
 */
import type { Computer, StartActions, StartState } from './state.js';
import { makeView } from './view.js';

const laptop: Computer = { id: 'a', name: 'Mia’s MacBook Pro' };
const studio: Computer = { id: 'b', name: 'studio' };
const long: Computer = { id: 'c', name: 'the-very-long-name-of-a-computer-in-an-office-somewhere\u202e<b>txt' };
const soon = (ms: number): number => Date.now() + ms;

export const STATES: Readonly<Record<string, () => StartState>> = {
  welcome: () => ({ at: 'welcome' }),
  inside: () => ({ at: 'inside', link: 'https://beluga-labs.github.io/#example' }),
  another: () => ({ at: 'another', have: [laptop, studio] }),
  connecting: () => ({ at: 'connecting' }),
  'connecting-known': () => ({ at: 'connecting', computer: laptop }),
  'connecting-slow': () => ({ at: 'connecting', computer: laptop, slow: true }),
  'connecting-around': () => ({ at: 'connecting', around: true }),
  password: () => ({ at: 'password', computer: laptop, first: true }),
  'password-busy': () => ({ at: 'password', computer: laptop, first: true, busy: true }),
  'password-wrong': () => ({ at: 'password', computer: laptop, first: true, wrong: true }),
  'password-wait': () => ({ at: 'password', computer: laptop, first: false, wrong: true, waitUntil: soon(42_000) }),
  preparing: () => ({ at: 'preparing', computer: laptop, part: 0.56, mb: 2.1 }),
  'trouble-away': () => ({ at: 'trouble', what: 'away', computer: laptop, nextAt: soon(8000) }),
  'trouble-away-long': () => ({ at: 'trouble', what: 'away', computer: long }),
  'trouble-offline': () => ({ at: 'trouble', what: 'offline', computer: laptop }),
  'trouble-old-code': () => ({ at: 'trouble', what: 'old-code' }),
  'trouble-removed': () => ({ at: 'trouble', what: 'removed', computer: laptop }),
  'trouble-not-a-code': () => ({ at: 'trouble', what: 'not-a-code' }),
  'trouble-unpublished': () => ({ at: 'trouble', what: 'unpublished', computer: laptop }),
  'trouble-browser': () => ({ at: 'trouble', what: 'browser' }),
  computers: () => ({ at: 'computers', all: [laptop, studio, long], current: 'a' }),
};

const root = document.getElementById('root')!;
const asked = new URLSearchParams(location.search);

if (asked.has('flow')) {
  const done: string[] = [];
  const note = (name: string) => (): void => void done.push(name);
  let sent = (): void => {};
  const actions: StartActions = { yes: note('yes'), back: note('back'), password: () => sent(), again: note('again'), open: note('open'), forget: note('forget'), computers: note('computers') };
  const view = makeView(root, actions);
  view.show({ at: 'connecting' });
  setTimeout(() => view.show({ at: 'password', computer: laptop, first: true }), 2600);
  sent = () => {
    view.show({ at: 'password', computer: laptop, first: true, busy: true });
    for (let i = 0; i <= 20; i++) setTimeout(() => view.show({ at: 'preparing', computer: laptop, part: i / 20, mb: 2.1 }), 900 + i * 170);
  };
} else if (asked.get('state')) {
  const view = makeView(root, { yes() {}, back() {}, password: () => view.show({ at: 'password', computer: laptop, first: true, wrong: true }), again() {}, open() {}, forget() {}, computers: () => view.show(STATES.computers!()) });
  (window as { show?: unknown }).show = (name: string) => view.show(STATES[name]!());
  view.show(STATES[asked.get('state')!]!());
} else {
  root.className = 'gallery';
  for (const name of Object.keys(STATES)) {
    const frame = document.createElement('iframe');
    frame.src = `?state=${name}`;
    frame.title = name;
    frame.width = '390';
    frame.height = '760';
    root.append(frame);
  }
}
