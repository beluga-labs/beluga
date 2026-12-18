import type { Identity } from '../crypto.js';
import type { MessageSocket } from '../transport.js';
import { type DropPass, PASS_TTL_MS, RENEW_BEFORE_MS, makePass, passId, signedPass } from './drop-pass.js';
import { readJson, writeJson } from './files.js';
import type { MailAction, MailChannel, MailRoute } from './mailbox.js';

/**
 * Passes to members' boxes at factories' drops (BLG-1565), on both sides of a friendship:
 *
 * - A member (with their box on at a factory) gives each friend who isn't a member there a pass, over
 *   that friend's link (per computer of theirs: the pass names its address), renews it before it ends,
 *   and takes it back when the box goes off.
 * - A friend keeps the passes they were given, and each one is a way to that member's mailbox: their
 *   Beluga dials the drop with its own computer's key, shows the pass, and puts or takes messages.
 *   Nothing else goes that way (`channels`: messages only), and nothing shows differently.
 */

/** A factory you're a member of whose drop keeps your mail for outside friends. */
export interface DropHost {
  /** The drop's address (hex). */
  readonly drop: string;
  /** Your box there is on. */
  readonly on: boolean;
  /** That factory's members (they use the factory itself, never the drop). */
  readonly members: readonly string[];
}

/** The frame a pass rides in, between friends: a pass, or that one drop's passes are off. */
export interface PassFrame {
  readonly t: 'drop_pass';
  readonly p: unknown;
}

const MESSAGES: ReadonlySet<MailChannel> = new Set<MailChannel>(['dm']);
const TIMEOUT_MS = 15_000;

export interface DropClientDeps {
  readonly identity: Identity;
  /** This computer's own address (what a friend's pass names). */
  readonly deviceAddress: () => string;
  /** Where the passes given to you are kept. */
  readonly file: string;
  /** A link of yours to the drop, with this computer's own key. */
  readonly dial: (address: string) => Promise<MessageSocket>;
  readonly isFriend: (peerId: string) => boolean;
  readonly note?: (line: string) => void;
}

export class DropClient {
  /** Passes given to you, by member. */
  private kept = new Map<string, DropPass>();
  /** Passes you gave: `${drop}:${friend}:${addr}` → the pass. */
  private readonly given = new Map<string, DropPass>();
  private hosts: () => readonly DropHost[] = () => [];
  /** Ids of passes you took back (sent to the drop through the factory). */
  readonly takenBack = new Set<string>();

  constructor(private readonly deps: DropClientDeps) {
    const raw = readJson(deps.file);
    for (const p of Array.isArray(raw) ? raw : []) {
      const pass = signedPass(p);
      if (pass && pass.friend === deps.identity.peerId) this.kept.set(pass.member, pass);
    }
  }

  setHosts(hosts: () => readonly DropHost[]): void {
    this.hosts = hosts;
  }

  // ---- a member's side

  /**
   * Passes for a friend's computer linked now (`addr`): a new one for each box of yours that's on and
   * that they don't have, or whose pass ends soon; `off` frames for boxes you turned off.
   */
  passesFor(friend: string, addr: string, now = Date.now()): PassFrame[] {
    const out: PassFrame[] = [];
    for (const h of this.hosts()) {
      if (h.members.includes(friend)) continue;
      const key = `${h.drop}:${friend}:${addr}`;
      const had = this.given.get(key);
      if (!h.on) {
        if (had) {
          this.takenBack.add(passId(had));
          this.given.delete(key);
          out.push({ t: 'drop_pass', p: { off: h.drop } });
        }
        continue;
      }
      if (had && had.until - now > RENEW_BEFORE_MS) continue;
      const pass = makePass(this.deps.identity, { friend, addr, drop: h.drop, until: now + PASS_TTL_MS });
      this.given.set(key, pass);
      out.push({ t: 'drop_pass', p: pass });
    }
    return out;
  }

  /** A friend is no longer one: their passes are taken back. */
  forget(friend: string): void {
    for (const [key, pass] of [...this.given]) {
      if (pass.friend !== friend) continue;
      this.takenBack.add(passId(pass));
      this.given.delete(key);
    }
    this.kept.delete(friend);
    this.save();
  }

  // ---- a friend's side

  /** A member's frame: their pass to you, or that their box is off. */
  take(from: string, p: unknown): void {
    if (!this.deps.isFriend(from)) return;
    const off = (p as { off?: unknown } | undefined)?.off;
    if (typeof off === 'string') {
      const was = this.kept.get(from);
      if (was && was.drop === off) {
        this.kept.delete(from);
        this.save();
      }
      return;
    }
    const pass = signedPass(p);
    if (!pass || pass.member !== from || pass.friend !== this.deps.identity.peerId || pass.addr !== this.deps.deviceAddress()) return;
    const was = this.kept.get(from);
    if (was && was.until >= pass.until && was.drop === pass.drop) return;
    this.kept.set(from, pass);
    this.save();
  }

  /** The passes you hold now (tests). */
  passes(): readonly DropPass[] {
    return [...this.kept.values()];
  }

  private save(): void {
    writeJson(this.deps.file, [...this.kept.values()]);
  }

  /** Each pass you hold as a way to that member's mailbox (messages only). */
  routes(now = Date.now()): MailRoute[] {
    return [...this.kept.values()]
      .filter((p) => p.until > now && this.deps.isFriend(p.member))
      .map((pass) => ({
        name: 'drop',
        channels: MESSAGES,
        serves: (to: string) => to === pass.member,
        call: (box: string, action: MailAction, body: Record<string, unknown>) => this.call(pass, box, action, body),
      }));
  }

  /** One request at the drop: a link of its own, the pass, the request, its answer. */
  private async call(pass: DropPass, box: string, action: MailAction, body: Record<string, unknown>): Promise<Record<string, unknown> | undefined> {
    let socket: MessageSocket;
    try {
      socket = await this.deps.dial(pass.drop);
    } catch {
      return undefined;
    }
    return new Promise((resolve) => {
      let done = false;
      const finish = (v: Record<string, unknown> | undefined): void => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(v);
        if (socket.isOpen) socket.close(1000);
      };
      const timer = setTimeout(() => finish(undefined), TIMEOUT_MS);
      timer.unref?.();
      socket.on('error', () => undefined);
      socket.once('close', () => finish(undefined));
      socket.on('message', (text: string) => {
        let msg: { t?: string; n?: number; status?: number; body?: Record<string, unknown> };
        try {
          msg = JSON.parse(text) as typeof msg;
        } catch {
          return finish(undefined);
        }
        if (msg.t === 'welcome') {
          const ask = action === '' ? { t: 'put', n: 1, to: box, body } : { t: action, n: 1, box, body };
          return socket.send(JSON.stringify(ask));
        }
        if (msg.t !== 'res' || msg.n !== 1) return;
        const answer = msg.body && typeof msg.body === 'object' ? msg.body : {};
        finish((msg.status ?? 500) < 300 ? answer : { refused: msg.status, error: typeof answer.error === 'string' ? answer.error : 'Refused' });
      });
      socket.send(JSON.stringify({ t: 'hello', pass }));
    });
  }
}
