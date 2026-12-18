import path from 'node:path';
import { z } from 'zod';
import { readJson, writeJson } from '../../net/mesh/files.js';
import { TakeBack, signedTakeBack } from '../../net/mesh/drop-pass.js';
import type { MemberBook } from '../members.js';
import type { Answer } from './core.js';
import type { DropPort } from './port.js';
import { DropSupervisor } from './supervisor.js';

/**
 * The factory's side of its drop (BLG-1565): the admins' switch for the whole factory (Let Members
 * Keep a Mailbox for Outside Friends), each member's own switch (Keep My Messages on the factory While
 * I'm Offline), their take-back lists, and the drop's process. The daemon gives the drop only members'
 * public keys, switches and limits, and moves a member's own mail to and from it.
 */

const DropFile = z.object({
  v: z.literal(1),
  on: z.boolean().default(false),
  members: z.array(z.string().regex(/^[\w-]{32}$/)).max(1000).default([]),
  takeBacks: z.record(z.string(), TakeBack).default({}),
});
type DropFile = z.infer<typeof DropFile>;

export interface FactoryDropOptions {
  /** ~/.beluga/factory/drop.json */
  readonly file: string;
  /** The drop's own folder (its key and sealed mail only). */
  readonly folder: string;
  readonly members: MemberBook;
  /** The drop (default: its own process). */
  readonly port?: () => DropPort;
  readonly log?: (line: string) => void;
}

const refuse = (status: number, error: string): Answer => ({ status, body: { error } });

export class FactoryDrop {
  private state: DropFile;
  private port: DropPort | undefined;
  private totalNow = { items: 0, bytes: 0 };
  private readonly use = new Map<string, { items: number; bytes: number }>();

  constructor(private readonly opts: FactoryDropOptions) {
    const parsed = DropFile.safeParse(readJson(opts.file));
    this.state = parsed.success ? parsed.data : { v: 1, on: false, members: [], takeBacks: {} };
  }

  private save(): void {
    writeJson(this.opts.file, this.state);
  }

  private makePort(): DropPort {
    if (this.opts.port) return this.opts.port();
    const folder = path.resolve(this.opts.folder);
    return new DropSupervisor({
      folder,
      self: { command: process.execPath, args: [...process.execArgv, process.argv[1] ?? 'cli.js', 'factory', 'drop', folder] },
      readOnly: [path.dirname(process.execPath), path.dirname(path.dirname(path.resolve(process.argv[1] ?? '.')))],
      ...(this.opts.log ? { log: this.opts.log } : {}),
    });
  }

  /** The admins' switch. */
  get on(): boolean {
    return this.state.on;
  }

  /** A member's own switch (and the factory's on). */
  mine(peer: string): boolean {
    return this.state.on && this.state.members.includes(peer) && this.opts.members.get(peer) !== undefined;
  }

  get address(): string | undefined {
    return this.port?.address;
  }

  get isolation(): DropPort['isolation'] {
    return this.port?.isolation ?? 'process';
  }

  /** All mail in the drop: one total (admins see it). */
  total(): { readonly items: number; readonly bytes: number } {
    return this.totalNow;
  }

  /** A member's own box in use (only they see it). */
  usage(peer: string): { readonly items: number; readonly bytes: number } | undefined {
    return this.mine(peer) ? (this.use.get(peer) ?? { items: 0, bytes: 0 }) : undefined;
  }

  /** Start the drop when the admins' switch is on. */
  async start(): Promise<void> {
    if (!this.state.on) return;
    this.port ??= this.makePort();
    await this.port.start();
    this.pushView();
    await this.refresh();
  }

  async stop(): Promise<void> {
    await this.port?.stop();
    this.port = undefined;
  }

  /** The admins' switch: off turns every outside box off and stops the drop. */
  async setOn(on: boolean): Promise<void> {
    this.state = { ...this.state, on };
    this.save();
    if (on) return this.start();
    this.pushView();
    await this.stop();
  }

  /** A member's own switch. Off: their box is deleted (their Beluga took what was there first). */
  async setMine(peer: string, on: boolean): Promise<void> {
    if (!this.opts.members.get(peer)) throw new Error('That person isn’t a member of this factory');
    const members = this.state.members.filter((m) => m !== peer);
    this.state = { ...this.state, members: on ? [...members, peer] : members };
    this.save();
    this.pushView();
    if (!on) await this.port?.call({ op: 'dropMember', member: peer }).catch(() => undefined);
    await this.refresh();
  }

  /** A new address for the drop: every pass is refused until members' Belugas give new ones. */
  async newAddress(): Promise<string> {
    if (!this.port) throw new Error('The mailbox for outside friends is off');
    const { address } = await this.port.call<{ address: string }>({ op: 'rekey' });
    return address;
  }

  /** A member's signed list of passes they took back. */
  takeBack(peer: string, raw: unknown): boolean {
    const t = signedTakeBack(raw);
    if (!t || t.member !== peer) return false;
    const had = this.state.takeBacks[peer];
    if (had && had.at >= t.at) return true;
    this.state = { ...this.state, takeBacks: { ...this.state.takeBacks, [peer]: t } };
    this.save();
    this.pushView();
    return true;
  }

  /** Members changed: a removed member's box goes, and their passes with it. */
  membersChanged(): void {
    const gone = this.state.members.filter((m) => !this.opts.members.get(m));
    if (!gone.length) return;
    const takeBacks = { ...this.state.takeBacks };
    for (const g of gone) delete takeBacks[g];
    this.state = { ...this.state, members: this.state.members.filter((m) => !gone.includes(m)), takeBacks };
    this.save();
    this.pushView();
    for (const g of gone) void this.port?.call({ op: 'dropMember', member: g }).catch(() => undefined);
  }

  private pushView(): void {
    const members = this.state.members.flatMap((peer) => {
      const m = this.opts.members.get(peer);
      return m ? [[peer, m.card.publicKey] as const] : [];
    });
    this.port?.setView({ t: 'view', on: this.state.on, members, takeBacks: Object.values(this.state.takeBacks) });
  }

  /** What the drop holds: the total for admins, and each member's own use. */
  private async refresh(): Promise<void> {
    if (!this.port) return;
    try {
      this.totalNow = await this.port.call({ op: 'total' });
      for (const peer of this.state.members) this.use.set(peer, await this.port.call({ op: 'usage', member: peer }));
    } catch {
      // The drop is restarting: the numbers come next time.
    }
  }

  /**
   * A member's request over their own link: mail for a friend of theirs who isn't a member (`box`:
   * the friend), or their own mail taken from the drop (`box`: themselves).
   */
  async call(asker: string, action: '' | 'take' | 'done', box: string, body: Record<string, unknown>): Promise<Answer> {
    if (!this.port || !this.state.on) return refuse(403, 'This factory doesn’t keep mail for outside friends');
    if (action === '' && !this.mine(asker)) return refuse(403, 'Your mailbox for outside friends is off');
    if (action === '' && this.opts.members.get(box)) return refuse(403, 'A member’s mail goes to the factory’s own mailbox');
    if (action !== '' && box !== asker) return refuse(403, 'Not yours');
    try {
      const answer = action === '' ? await this.port.call<Answer>({ op: 'put', member: asker, friend: box, body }) : await this.port.call<Answer>({ op: action, member: asker, body });
      void this.refresh();
      return answer;
    } catch {
      return refuse(503, 'The mailbox is starting: try again in a moment');
    }
  }
}
