import type { Computer, MakeView, StartActions, StartState, Trouble } from './state.js';
import { clip, h, icon, leftWords, nameOf } from './dom.js';
import { type Mood, makeScene } from './whale.js';

/**
 * What the start page looks like: one scene that stays (whale.ts), and above it a few words and at most one main
 * button. Each state is a screen; a state of the same screen (a wrong password, more of the code) changes it in
 * place, so a field keeps its focus and the keyboard stays. main.ts says what to show.
 */

type Of<A extends StartState['at']> = Extract<StartState, { at: A }>;

interface Screen<S extends StartState = StartState> {
  readonly parts: readonly (Node | undefined)[];
  /** The same screen, with something new in it. */
  update?(state: S): void;
  /** Where the focus goes; else to the title. */
  readonly focus?: HTMLElement;
  leave?(): void;
}

const SOURCE = 'https://github.com/beluga-labs/beluga';
const android = /Android/.test(navigator.userAgent);
const BROWSER = android ? 'Chrome' : 'Safari';

const title = (...words: (Node | string)[]): HTMLElement => h('h1', { tabindex: '-1' }, ...words);
const text = (...words: (Node | string)[]): HTMLElement => h('p', {}, ...words);
const main = (label: string, onclick: () => void): HTMLButtonElement => h('button', { class: 'main', type: 'button', onclick }, label);
const quiet = (label: string, onclick: () => void): HTMLButtonElement => h('button', { class: 'quiet', type: 'button', onclick }, label);
const path = (): HTMLElement => h('b', {}, 'Settings › Devices › Phone');

/** Every second while a screen is up, and once now. */
function everySecond(run: () => void): () => void {
  run();
  const timer = setInterval(run, 1000);
  return () => clearInterval(timer);
}

const STEPS = ['Open', 'Password', 'Home Screen'];
/** A first connection: the three steps there are, as the pages of a computer's own link have them (src/daemon/web-door-page.ts). */
const steps = (at: number): HTMLElement =>
  h('ol', { class: 'steps', 'aria-label': 'Connecting this phone' }, ...STEPS.map((word, i) => h('li', { class: i < at ? 'was' : undefined, 'aria-current': i === at && 'step' }, h('i', {}, i < at ? icon('check') : String(i + 1)), word)));
const brand = (): HTMLElement => h('div', { class: 'brand' }, 'Beluga');

/** How a code is made: on the computer, always the same words. */
const how = (): HTMLElement =>
  h('ol', { class: 'how' }, h('li', {}, 'Open Beluga on your computer.'), h('li', {}, 'Go to ', path(), ' and click ', h('b', {}, 'Connect a Phone'), '.'), h('li', {}, 'Point your phone’s camera at the code.'));

const welcome = (): Screen => ({
  parts: [
    brand(),
    title('Your computer’s Beluga, on your phone'),
    text('Beluga runs Claude Code across your projects. Follow the work from your phone, and answer when it needs you.'),
    h('h2', {}, 'Connect a phone'),
    how(),
    h('p', { class: 'foot' }, 'Don’t have it yet? ', h('a', { href: SOURCE, rel: 'noreferrer' }, 'Get Beluga on GitHub'), h('span', {}, 'This page is open source, and nobody’s data is on it. Your phone talks to your own computer.')),
  ],
});

function inside(state: Of<'inside'>): Screen {
  const copy = main('Copy Link', () => {
    const fallBack = (): void => {
      copy.replaceWith(h('textarea', { class: 'link', readonly: true, rows: '3', 'aria-label': 'The link' }, state.link));
      said.textContent = `Hold the link to copy it, then paste it in ${BROWSER}.`;
    };
    if (!navigator.clipboard) return fallBack();
    navigator.clipboard.writeText(state.link).then(() => {
      copy.textContent = 'Copied';
      said.textContent = `Now open ${BROWSER} and paste it.`;
    }, fallBack);
  });
  const said = h('p', { class: 'note', role: 'status' });
  return {
    parts: [brand(), title(`Open this in ${BROWSER}`), text(`This page opened inside another app, and Beluga can’t stay on your phone from there. Copy the link and paste it in ${BROWSER}. It works for ten minutes.`), h('div', { class: 'acts' }, copy, said)],
  };
}

const another = (state: Of<'another'>, act: StartActions): Screen => ({
  parts: [
    brand(),
    title('Is this code on your own computer’s screen?'),
    text('It connects one more computer to this phone. Go on only if you see the code on your computer right now.'),
    text('If somebody sent it to you, or you found it somewhere, stop. That computer isn’t yours, and it would get what you type.'),
    h('div', { class: 'acts' }, main('Don’t Connect', () => act.back()), quiet('It’s on My Screen, Connect', () => act.yes())),
    state.have.length > 0 && h('p', { class: 'note' }, 'This phone already opens ', ...namesOf(state.have), '.'),
  ].filter((x) => x !== false),
});
/** "studio", "studio and laptop", "studio and 3 others". */
function namesOf(all: readonly Computer[]): (Node | string)[] {
  if (all.length === 2) return [nameOf(all[0]), ' and ', nameOf(all[1])];
  return all.length === 1 ? [nameOf(all[0])] : [nameOf(all[0]), ` and ${all.length - 1} others`];
}

const connectingWords = (s: Of<'connecting'>): string =>
  s.around
    ? 'This network doesn’t let your phone straight through. Your computer is opening a way around it. This goes on by itself.'
    : s.slow
      ? 'It takes longer than usual. If your computer is asleep, wake it. This goes on by itself.'
      : 'It usually takes a few seconds.';

function connecting(state: Of<'connecting'>, act: StartActions, say: (words: string) => void): Screen<Of<'connecting'>> {
  const words = text(connectingWords(state));
  const other = h('div', { class: 'acts' }, quiet('Other Computers', () => act.computers()));
  const show = (s: Of<'connecting'>): void => void (other.hidden = !s.computer || !(s.slow || s.around));
  show(state);
  return {
    parts: [state.computer ? brand() : steps(0), state.computer ? title('Connecting to ', nameOf(state.computer)) : title('Finding your computer'), words, other],
    update(s) {
      show(s);
      const next = connectingWords(s);
      if (words.textContent === next) return;
      words.textContent = next;
      appear(words);
      say(next);
    },
  };
}

function password(state: Of<'password'>, act: StartActions): Screen<Of<'password'>> {
  const field = h('input', { id: 'pw', name: 'password', type: 'password', autocomplete: 'current-password', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false', enterkeyhint: 'go', maxlength: '200', required: true, 'aria-describedby': 'said' });
  const eye = h('button', { class: 'eye', type: 'button', 'aria-pressed': 'false', 'aria-label': 'Show the password' }, icon('eye'));
  const said = h('p', { id: 'said', class: 'said', role: 'alert' });
  const go = h('button', { class: 'main', type: 'submit' }, 'Open Beluga');
  const see = (on: boolean): void => {
    field.type = on ? 'text' : 'password';
    eye.setAttribute('aria-pressed', String(on));
  };
  // Keep the keyboard: the field never loses the focus to the button beside it.
  eye.addEventListener('pointerdown', (e) => e.preventDefault());
  eye.addEventListener('click', () => see(field.type === 'password'));
  // The name is for password managers: they keep a password under one.
  const form = h('form', { novalidate: true }, h('input', { type: 'text', name: 'username', autocomplete: 'username', value: 'Beluga', hidden: true }), h('label', { for: 'pw' }, 'Password'), h('div', { class: 'field' }, field, eye), said, go);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (go.disabled) return;
    if (!field.value) return field.focus();
    see(false);
    sent = true;
    act.password(field.value);
  });
  field.addEventListener('input', () => {
    if (!waiting()) tell('');
  });
  // Only when it changes, so a screen reader hears it once.
  const tell = (words: string): void => void (said.textContent !== words && (said.textContent = words));

  let now = state;
  /** One was given, and there's no answer to it yet. */
  let sent = false;
  const waiting = (): boolean => (now.waitUntil ?? 0) > Date.now();
  let stop = (): void => {};
  const draw = (s: Of<'password'>): void => {
    stop();
    now = s;
    field.readOnly = Boolean(s.busy);
    go.textContent = s.busy ? 'Checking…' : 'Open Beluga';
    form.toggleAttribute('data-wrong', Boolean(s.wrong));
    if (!waiting()) {
      go.disabled = Boolean(s.busy);
      tell(s.wrong && !s.busy ? 'That wasn’t it. Type it once more.' : '');
      return;
    }
    go.disabled = true;
    stop = everySecond(() => {
      const left = now.waitUntil! - Date.now();
      if (left > 0) return tell(`Too many tries. Try again in ${leftWords(left)}.`);
      stop();
      go.disabled = false;
      tell('');
    });
  };
  draw(state);
  return {
    parts: [
      state.first ? steps(1) : brand(),
      title('Type your password'),
      state.first ? text('The one you chose for Beluga on ', nameOf(state.computer, 'your computer'), '.') : text('Beluga on ', nameOf(state.computer, 'your computer'), ' asks for it again after a while away.'),
      form,
      state.first ? h('p', { class: 'note' }, 'Not your own computer’s code? Close this page and type nothing.') : h('div', { class: 'acts' }, quiet('Other Computers', () => act.computers())),
    ],
    focus: field,
    update(s) {
      draw(s);
      if (s.busy || !sent) return;
      sent = false;
      if (s.wrong) {
        field.value = '';
        field.focus({ preventScroll: true });
      }
    },
    leave() {
      stop();
      field.value = '';
    },
  };
}

const mega = (mb: number): string => (mb < 10 ? mb.toFixed(1) : String(Math.round(mb)));

function preparing(state: Of<'preparing'>, first: boolean): Screen<Of<'preparing'>> {
  const fill = h('i');
  const bar = h('div', { class: 'bar', role: 'progressbar', 'aria-label': 'Getting Beluga ready', 'aria-valuemin': '0', 'aria-valuemax': '100' }, fill);
  const much = h('p', { class: 'note' });
  const draw = (s: Of<'preparing'>): void => {
    const part = Math.min(1, Math.max(0, s.part));
    fill.style.transform = `scaleX(${part})`;
    bar.setAttribute('aria-valuenow', String(Math.round(part * 100)));
    much.textContent = part >= 1 ? 'Opening…' : `${mega(part * s.mb)} of ${mega(s.mb)} MB`;
  };
  draw(state);
  return { parts: [first ? steps(2) : brand(), title('Getting Beluga ready'), text('It comes onto this phone once. Next time it opens right away.'), bar, much], update: draw };
}

interface TroubleWords {
  readonly title: (Node | string)[];
  readonly text: (Node | string)[][];
  /** The code is made on the computer: show how. */
  readonly how?: true;
  /** The one thing to do here. */
  readonly again?: string;
}
function troubleWords(what: Trouble, c: Computer | undefined): TroubleWords {
  switch (what) {
    case 'away':
      return { title: [nameOf(c), ' doesn’t answer'], text: [['It may be off, asleep or without internet. Wake it, and this goes on by itself.']], again: 'Try Now' };
    case 'offline':
      return { title: ['This phone is offline'], text: [['Turn on Wi-Fi or mobile data. Beluga goes on by itself when you’re back.']], again: 'Try Now' };
    case 'old-code':
      return { title: ['This code doesn’t work any more'], text: [['A code works once, and for ten minutes. Get a new one:']], how: true };
    case 'removed':
      return { title: ['This phone was removed'], text: [['It was removed on ', nameOf(c, 'your computer'), ', so nothing of it is left here. To connect it again:']], how: true };
    case 'not-a-code':
      return { title: ['This isn’t a code from Beluga'], text: [['Scan the code your computer shows. This is where it is:']], how: true };
    case 'unpublished':
      return { title: ['Update Beluga on ', nameOf(c, 'your computer')], text: [['It runs a version this page doesn’t have: one built from its source, or newer than the last release. With a released version it opens here.']], again: 'Try Again' };
    case 'browser':
      return { title: ['This browser can’t open Beluga'], text: [[`It’s too old, or it blocks something Beluga needs. Update it, or scan the code again with ${BROWSER}.`]] };
  }
}

function trouble(state: Of<'trouble'>, act: StartActions): Screen<Of<'trouble'>> {
  const words = troubleWords(state.what, state.computer);
  const next = h('p', { class: 'note' });
  let now = state;
  const stop = words.again
    ? everySecond(() => {
        const left = (now.nextAt ?? 0) - Date.now();
        next.textContent = now.nextAt === undefined ? '' : left > 0 ? `Trying again in ${leftWords(left)}.` : 'Trying again…';
      })
    : undefined;
  const acts: (Node | undefined)[] = [words.again ? main(words.again, () => act.again()) : undefined, state.computer && words.again ? quiet('Other Computers', () => act.computers()) : undefined, words.how ? quiet('Back', () => act.back()) : undefined];
  return {
    parts: [brand(), title(...words.title), ...words.text.map((t) => text(...t)), words.how ? how() : undefined, words.again ? next : undefined, h('div', { class: 'acts' }, ...acts)],
    update(s) {
      now = s;
    },
    ...(stop ? { leave: stop } : {}),
  };
}

function computers(state: Of<'computers'>, act: StartActions): Screen<Of<'computers'>> {
  const list = h('ul', { class: 'list' });
  const rows = (s: Of<'computers'>): void => {
    list.replaceChildren(...s.all.map((c) => row(c, c.id === s.current)));
  };
  const row = (c: Computer, current: boolean): HTMLElement => {
    const sure = h('div', { class: 'sure', hidden: true });
    const more = h('button', { class: 'more', type: 'button', 'aria-expanded': 'false', 'aria-label': `More for ${clip(c.name) || 'this computer'}` }, icon('more'));
    const open = (on: boolean): void => {
      for (const other of list.querySelectorAll<HTMLElement>('.sure')) other.hidden = true;
      for (const other of list.querySelectorAll('.more')) other.setAttribute('aria-expanded', 'false');
      sure.hidden = !on;
      more.setAttribute('aria-expanded', String(on));
      if (on) appear(sure);
    };
    more.addEventListener('click', () => open(Boolean(sure.hidden)));
    sure.append(
      h('p', {}, 'Forget this computer on this phone? You need a new code to connect it again.'),
      h('div', {}, h('button', { class: 'small', type: 'button', onclick: () => (open(false), more.focus()) }, 'Keep'), h('button', { class: 'small bad', type: 'button', onclick: () => act.forget(c.id) }, 'Forget')),
    );
    return h('li', {}, h('div', { class: 'row' }, h('button', { class: 'pick', type: 'button', 'aria-current': current && 'true', onclick: () => act.open(c.id) }, icon('computer'), nameOf(c), current && icon('check')), more), sure);
  };
  rows(state);
  return {
    parts: [brand(), title('Your computers'), list, h('p', { class: 'add' }, 'To add one, open Beluga on that computer, go to ', path(), ', and point your phone’s camera at the code.'), state.current === undefined ? undefined : h('div', { class: 'acts' }, quiet('Back', () => act.back()))],
    update: rows,
  };
}

/** New words come in, from a little below. */
function appear(el: HTMLElement): void {
  el.classList.remove('in');
  void el.offsetWidth;
  el.classList.add('in');
}

/** What makes two states the same screen. */
const keyOf = (s: StartState): string => (s.at === 'trouble' ? `${s.at} ${s.what} ${s.computer?.id ?? ''}` : 'computer' in s ? `${s.at} ${s.computer?.id ?? ''}` : s.at);

const MOOD: Readonly<Record<StartState['at'], Mood>> = { welcome: 'float', inside: 'float', another: 'look', connecting: 'swim', password: 'float', preparing: 'swim', trouble: 'low', computers: 'float' };
const moodOf = (s: StartState): Mood => (s.at === 'trouble' && (s.what === 'away' || s.what === 'offline') ? 'rest' : s.at === 'password' && s.busy ? 'swim' : s.at === 'password' && s.wrong ? 'look' : MOOD[s.at]);

/** How far along the water the whale is: a connection takes it from one side to the other. */
function whereOf(s: StartState, now: number | undefined): number {
  if (s.at === 'connecting') return now ?? 0.1;
  if (s.at === 'password') return Math.max(now ?? 0, 0.42);
  if (s.at === 'preparing') return Math.max(now ?? 0, 0.5 + 0.5 * Math.min(1, Math.max(0, s.part)));
  return s.at === 'trouble' ? (now ?? 0.5) : 0.5;
}

export const makeView: MakeView = (root, actions) => {
  const scene = makeScene();
  const words = h('main');
  const status = h('div', { class: 'heard', role: 'status' });
  const page = h('div', { class: 'page' }, words, scene.el);
  root.replaceChildren(page, status);

  let was: StartState | undefined;
  let up: Screen<never> | undefined;
  let where: number | undefined;
  /** A first connection goes on through several states. */
  let first = false;

  const screenOf = (s: StartState): Screen<never> => {
    switch (s.at) {
      case 'welcome':
        return welcome();
      case 'inside':
        return inside(s);
      case 'another':
        return another(s, actions);
      case 'connecting':
        return connecting(s, actions, (t) => void (status.textContent = t));
      case 'password':
        return password(s, actions);
      case 'preparing':
        return preparing(s, first);
      case 'trouble':
        return trouble(s, actions);
      case 'computers':
        return computers(s, actions);
    }
  };

  return {
    show(s) {
      if (s.at === 'password') first = s.first;
      else if (s.at !== 'preparing') first = s.at === 'connecting' && !s.computer;
      const before = was;
      was = s;
      where = whereOf(s, where);
      page.dataset.at = s.at;
      scene.be(moodOf(s), where);
      if (s.at === 'welcome') scene.roam();
      if (up && before && keyOf(before) === keyOf(s)) {
        up.update?.(s as never);
        return;
      }
      up?.leave?.();
      up = screenOf(s);
      status.textContent = '';
      words.dataset.at = s.at;
      words.replaceChildren(...up.parts.filter((p): p is Node => p !== undefined));
      // It answered.
      if (before && (before.at === 'connecting' || before.at === 'trouble') && (s.at === 'password' || s.at === 'preparing')) scene.leap();
      if (!before) return void up.focus?.focus({ preventScroll: true });
      appear(words);
      scrollTo(0, 0);
      (up.focus ?? words.querySelector('h1'))?.focus({ preventScroll: true });
    },
  };
};
