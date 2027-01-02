import { type Code, STUN, computerOf, secretOf } from '@beluga/direct/code.js';
import { newIdentity } from '@beluga/direct/seal.js';
import { Link, type LinkPhase } from '../../mac/src/direct/link.js';
import { type Said, type Secret, askDoor, askPage, give } from './door.js';
import { getReady, tidy } from './files.js';
import type { Computer, StartState } from './state.js';
import { type Home, changeHome, empty, forgetHome, homes, keepHome, quiet, say, switched, word } from './store.js';

/**
 * From a scanned code, or a computer this phone knows, to its Beluga: one run at a time. It finds the computer, gives
 * the password when it's due, gets that Beluga's code from this page's site, and opens it. It goes on by itself through
 * everything but the password.
 */

/** Longer than it usually takes; and long enough to say that the computer may be off. */
const SLOW_MS = 6_000;
const AWAY_MS = 25_000;

type Show = (state: StartState) => void;

export class Opening {
  private link?: Link;
  private over = false;
  private timers: ReturnType<typeof setTimeout>[] = [];
  private computer?: Computer;
  private on = false;
  private asked?: (password: string) => void;
  private again?: () => void;

  constructor(
    private readonly show: Show,
    /** Where Beluga opens. */
    private readonly go: () => void,
  ) {}

  stop(): void {
    this.over = true;
    this.timers.forEach(clearTimeout);
    this.link?.stop();
  }
  password(text: string): void {
    this.asked?.(text);
  }
  /** "Try again". */
  retry(): void {
    this.link?.again();
    this.again?.();
  }

  private say(state: StartState): void {
    if (!this.over) this.show(state);
  }

  /** What is shown until it's connected, and when a connection was lost at the door. */
  private looking(): void {
    this.timers.forEach(clearTimeout);
    const at = (more: object = {}): void => this.say({ at: 'connecting', ...(this.computer ? { computer: this.computer } : {}), ...more });
    at();
    this.timers = [
      setTimeout(() => void (this.on || at({ slow: true })), SLOW_MS),
      setTimeout(() => void (this.on || this.say({ at: 'trouble', what: navigator.onLine ? 'away' : 'offline', ...(this.computer ? { computer: this.computer } : {}) })), AWAY_MS),
    ];
  }
  private phase(p: LinkPhase): void {
    this.on = p.state === 'on';
    if (this.on) this.timers.forEach(clearTimeout);
    else if (p.way === 'around' && !this.atDoor) this.say({ at: 'connecting', ...(this.computer ? { computer: this.computer } : {}), slow: true, around: true });
    else if (p.state === 'looking' && !this.atDoor) this.looking();
  }
  /** The password is being typed: what the connection does isn't news. */
  private atDoor = false;

  private typed(state: Extract<StartState, { at: 'password' }>): Promise<string> {
    this.atDoor = true;
    this.say(state);
    return new Promise((resolve) => {
      this.asked = (password) => {
        this.asked = undefined;
        this.say({ at: 'password', computer: state.computer, first: state.first, busy: true });
        resolve(password);
      };
    });
  }

  /** Ask for the password until it's right. `old`: the code or this phone's place there ran out meanwhile. */
  private async door(computer: Computer, first: boolean, waitMs: number | undefined, send: (password: string) => Promise<Said>): Promise<Said | 'old'> {
    let more: { wrong?: boolean; waitUntil?: number } = waitMs ? { waitUntil: Date.now() + waitMs } : {};
    for (;;) {
      const password = await this.typed({ at: 'password', computer, first, ...more });
      const said = await this.kept(() => send(password));
      if (this.over) return 'old';
      if (said.status === 200) {
        this.atDoor = false;
        return said;
      }
      // Wrong, or too soon: another try. Busy with others' passwords: the same again in a moment.
      if (said.status === 503) more = { waitUntil: Date.now() + 3_000 };
      else if (said.password || said.status === 429 || (!first && said.status === 401 && said.error && said.wait !== undefined) || (!first && said.status === 401 && !/signed out/.test(said.error ?? ''))) more = { wrong: said.status !== 429, ...(said.wait ? { waitUntil: Date.now() + said.wait * 1000 } : {}) };
      else return 'old';
    }
  }

  /** The connection may drop while something is asked: asked again on the next one. */
  private async kept<T>(work: () => Promise<T>): Promise<T> {
    for (let tries = 0; ; tries++) {
      try {
        return await work();
      } catch (err) {
        if (this.over || tries >= 4) throw err;
        await new Promise((r) => setTimeout(r, 300 * (tries + 1)));
      }
    }
  }

  /** A computer this phone was let in to. `next`: what to do when it was removed there. */
  async known(home: Home, next?: () => void): Promise<void> {
    this.computer = { id: home.id, name: home.name };
    this.looking();
    const gone = async (): Promise<void> => {
      if (this.over) return;
      await forgetHome(home.id);
      if (next) return next();
      this.say({ at: 'trouble', what: 'removed', computer: this.computer! });
      this.stop();
    };
    this.link = new Link(home.link, (p) => this.phase(p), () => void gone(), (link) => changeHome(home.id, { link }));
    await this.safely(async () => {
      const door = await this.kept(() => askDoor(this.link!));
      if (!door) return this.cant();
      if (door.state === 'out') return gone();
      this.computer = { id: home.id, name: door.name };
      await changeHome(home.id, { name: door.name });
      if (door.state === 'locked' && (await this.door(this.computer, false, door.wait, (password) => give(this.link!, '/unlock', { password }))) === 'old') return this.over ? undefined : gone();
      await this.enter(home.id);
    });
  }

  /** A code was scanned, or an icon made with one was opened. */
  async code(code: Code): Promise<void> {
    this.looking();
    const me = await newIdentity();
    if (this.over) return;
    this.link = new Link({ key: me.key, pub: me.pub, computer: '', code: code.computer, secret: await secretOf(code.word), points: [], ice: STUN }, (p) => this.phase(p), () => undefined, () => Promise.resolve());
    await this.safely(async () => {
      const door = await this.kept(() => askDoor(this.link!));
      if (!door) return this.cant();
      const computer = (this.computer = { id: code.computer, name: door.name });
      const old = (): void => (this.say({ at: 'trouble', what: 'old-code', computer }), this.stop());
      let said: Said;
      if (code.kind === 'hand') said = await give(this.link!, '/home', { token: code.word });
      else {
        const secret = code.word;
        said = await this.kept(() => give(this.link!, '/join', { secret }));
        // Beluga's always asks. One that doesn't isn't Beluga: somebody would like you to be on their computer without a word.
        if (said.status === 200) return old();
        if (said.status === 401 && said.password) {
          const in_ = await this.door(computer, true, undefined, (password) => give(this.link!, '/join', { secret, password }));
          if (in_ === 'old') return this.over ? undefined : old();
          said = in_;
        }
      }
      if (said.status !== 200 || !said.direct) return old();
      await this.becomes(code, me, said.direct, door.name);
      await this.enter(code.computer);
    });
  }

  /** It's let in: from now on the two have a secret of their own, and the code is worth nothing. */
  private async becomes(code: Code, me: { key: CryptoKey; pub: string }, { secret, computer, points, ice }: Secret, name: string): Promise<void> {
    if ((await computerOf(computer)) !== code.computer) throw new Error('Not the computer the code is of');
    const link = { key: me.key, pub: me.pub, computer, secret, points, ice };
    await keepHome({ id: code.computer, name, link, at: Date.now() });
    this.link!.become(link);
    void (navigator.storage?.persist?.() as Promise<boolean> | undefined)?.catch(() => undefined);
    if (code.kind === 'link') lead();
  }

  /** Let in: its code, then its page. */
  private async enter(id: string): Promise<void> {
    const page = await this.kept(() => askPage(this.link!));
    if (this.over) return;
    if (!page) throw new Error('Not let in after all');
    const computer = this.computer!;
    let last = 0;
    const ready = await this.kept(() =>
      getReady(page.build, (part, mb) => {
        if (part < 1 && performance.now() - last < 80) return;
        last = performance.now();
        this.say({ at: 'preparing', computer, part, mb });
      }),
    );
    if (this.over) return;
    if (ready === 'missing') return this.cant();
    await changeHome(id, { page, at: Date.now() });
    await change(id);
    void tidy((await homes()).flatMap((h) => h.page?.build ?? [])).catch(() => undefined);
    const { go } = this;
    this.stop();
    go();
  }

  private cant(): void {
    this.say({ at: 'trouble', what: 'unpublished', ...(this.computer ? { computer: this.computer } : {}) });
    this.stop();
  }

  private async safely(work: () => Promise<unknown>): Promise<void> {
    try {
      await work();
    } catch (err) {
      if (this.over) return;
      console.warn(err);
      this.atDoor = false;
      const nextAt = Date.now() + 8_000;
      this.say({ at: 'trouble', what: navigator.onLine ? 'away' : 'offline', ...(this.computer ? { computer: this.computer } : {}), nextAt });
      await new Promise<void>((resolve) => {
        this.timers.push(setTimeout(resolve, nextAt - Date.now()));
        this.again = resolve;
      });
      if (!this.over) await this.safely(work);
    }
  }
}

/** Beluga's page leads on to the Home Screen after a first connection (packages/mac/public/web-app.js). */
const LEADS = 'beluga.connect';
function leads(): boolean {
  try {
    return sessionStorage.getItem(LEADS) === '1';
  } catch {
    return false;
  }
}
function lead(): void {
  try {
    sessionStorage.setItem(LEADS, '1');
  } catch {
    // No storage here: it's offered later.
  }
}

/** What Beluga kept in this phone's storage belongs to one computer: another one starts with nothing of it. */
async function change(id: string): Promise<void> {
  if ((await word('current')) !== id) {
    const connect = leads();
    // First, so that a tab that hears it opens on the new one.
    await say('current', id);
    await switched(id);
    empty();
    await quiet();
    if (connect) lead();
    await say('start', undefined);
  }
}
