import { z } from 'zod';
import { Account, type SignInFile } from './adapters/sign-in-file.js';
import type { SharedServer } from './elsewhere.js';
import { SharedServers } from './elsewhere.js';
import { notSafe } from './domain/server.js';

/**
 * One sign-in on all your computers. They swap what they have with each device sync
 * (machines/machines.ts), over the encrypted link between them: which accounts, how new, and the
 * tokens that the other side lacks. Never to a phone, a factory or a friend.
 *
 * Many services take a refresh token once, and may end the whole sign-in when it comes twice. So
 * "the newest wins" isn't enough: before a computer spends one it takes a turn. It asks the others
 * that are on. One that has a newer token gives it, and one that spends it now says so. No computer
 * is in charge: when two ask at once, the one with the smaller id goes first.
 *
 * What stays: a computer that renews and goes to sleep before any other heard has the only good
 * token. The others then need it back, or a new sign-in.
 */

const Id = z.string().min(1).max(64);
const Version = z.object({ id: Id, rev: z.number().int().min(0), by: Id.optional() });
type Version = z.infer<typeof Version>;

export const SignInFrame = z.object({
  /** The accounts the sender has, and how new its tokens are. One without good tokens says so. */
  have: z.array(Version.extend({ dead: z.boolean().optional() })).max(500),
  /** Signed out for good. */
  gone: z.array(Id).max(500),
  /** Whole, those the receiver lacks or has older. */
  give: z.array(z.unknown()).max(500),
  /** Names given since: they don't wait for new tokens. */
  names: z.array(z.object({ id: Id, name: z.string().min(1).max(60), renamed: z.number() })).max(500),
  /** Refresh tokens the sender means to spend, or spends now (`held`). */
  turns: z.array(z.object({ id: Id, held: z.boolean() })).max(100),
  /** The web servers its agents have, for yours that lack them. Unset: not known yet, which says nothing of what is gone. */
  servers: z.array(z.unknown()).max(200).optional(),
});
export type SignInFrame = z.infer<typeof SignInFrame>;

export interface DeviceSyncDeps {
  readonly file: SignInFile;
  /** You let your computers share their sign-ins, and Beluga connects to your servers. */
  readonly on: () => boolean;
  /** This computer's id among yours; undefined: it has no other. */
  readonly self: () => string | undefined;
  /** One sync with each computer of yours that is on now. Resolves once each answered, or took too long. */
  readonly exchange: () => Promise<void>;
  /** Accounts at these addresses came, went or are good again. */
  readonly arrived: (urls: ReadonlySet<string>) => void;
  /** The servers this computer's agents have, to tell the others. */
  readonly servers: () => readonly SharedServer[] | undefined;
  readonly elsewhere: SharedServers;
  readonly log?: (line: string) => void;
  /** How long a turn waits for another computer that spends the token now, and between two looks. */
  readonly waitMs?: number;
  readonly lookMs?: number;
}

/** Longer than one request to a service may take. */
const WAIT_MS = 25_000;
const LOOK_MS = 400;

/** `a` has the newer tokens. The same count from two computers: every one of them picks the same. */
const newer = (a: Version, b: Version): boolean => a.rev > b.rev || (a.rev === b.rev && (a.by ?? '') > (b.by ?? ''));
const versionOf = ({ id, rev, by }: Account): Version => ({ id, rev, ...(by ? { by } : {}) });

export class DeviceSync {
  /** Turns this computer asks for (false) or has (true). */
  private readonly turns = new Map<string, boolean>();
  /** What each other computer last said: its accounts and its turns. */
  private readonly told = new Map<string, { readonly have: ReadonlyMap<string, Version>; readonly turns: ReadonlyMap<string, boolean> }>();
  /** Given to that computer already in this version: one that doesn't take it isn't pressed again. */
  private readonly given = new Set<string>();

  constructor(private readonly deps: DeviceSyncDeps) {}

  /** What this computer says to `peer`; undefined: it shares nothing. */
  frame(peer: string): SignInFrame | undefined {
    if (!this.deps.on()) return undefined;
    const servers = this.deps.servers();
    const accounts = this.deps.file.accounts();
    const told = this.told.get(peer);
    return {
      have: accounts.map((a) => ({ ...versionOf(a), ...(a.tokens ? {} : { dead: true }) })),
      gone: [...this.deps.file.gone()],
      give: told ? accounts.filter((a) => lacks(told.have, a)) : [],
      names: accounts.flatMap((a) => (a.renamed ? [{ id: a.id, name: a.name, renamed: a.renamed }] : [])),
      turns: [...this.turns].map(([id, held]) => ({ id, held })),
      ...(servers ? { servers: [...servers] } : {}),
    };
  }

  /** Take what `peer` said. */
  merge(peer: { readonly id: string; readonly name: string }, raw: unknown): void {
    if (!this.deps.on()) return;
    const parsed = SignInFrame.safeParse(raw);
    if (!parsed.success) return;
    const said = parsed.data;
    this.told.set(peer.id, { have: new Map(said.have.map((v) => [v.id, v])), turns: new Map(said.turns.map((t) => [t.id, t.held])) });
    if (said.servers) this.deps.elsewhere.take(peer, said.servers);
    this.takeAccounts(peer.name, said);
    // It lacks some of what is here, and couldn't be given it before it said so.
    const { have } = this.told.get(peer.id)!;
    const owed = this.deps.file.accounts().filter((a) => lacks(have, a)).map((a) => `${peer.id} ${a.id} ${a.rev} ${a.by ?? ''}`);
    if (!owed.some((o) => !this.given.has(o))) return;
    for (const o of owed) this.given.add(o);
    this.tell();
  }

  /** A computer of yours was forgotten. */
  forget(peer: string): void {
    this.told.delete(peer);
    this.deps.elsewhere.forget(peer);
  }

  tell(): void {
    if (this.deps.on() && this.deps.self()) void this.deps.exchange().catch(() => undefined);
  }

  /** Before this computer spends the refresh token of `account` (SharedWith.turn). Returns how to say that it's done. */
  async turn(account: string): Promise<() => void> {
    const self = this.deps.self();
    if (!this.deps.on() || self === undefined) return () => undefined;
    const until = Date.now() + (this.deps.waitMs ?? WAIT_MS);
    const before = this.versionHere(account);
    for (;;) {
      this.turns.set(account, false);
      // Only what is said from now on counts: who was busy may be asleep by now.
      for (const [peer, said] of this.told) this.told.set(peer, { ...said, turns: new Map() });
      await this.deps.exchange().catch(() => undefined);
      const now = this.versionHere(account);
      // One of them had a newer token, or you signed out: there is nothing left to spend.
      if (!now || (before && newer(now, before))) break;
      const first = [...this.told].some(([peer, said]) => said.turns.get(account) === true || (said.turns.get(account) === false && peer < self));
      if (!first || Date.now() >= until) break;
      this.turns.delete(account);
      await new Promise((resolve) => setTimeout(resolve, this.deps.lookMs ?? LOOK_MS));
    }
    this.turns.set(account, true);
    return () => {
      this.turns.delete(account);
      this.tell();
    };
  }

  private versionHere(id: string): Version | undefined {
    const account = this.deps.file.accounts().find((a) => a.id === id);
    return account && versionOf(account);
  }

  private takeAccounts(from: string, said: SignInFrame): void {
    const here = new Map(this.deps.file.accounts().map((a) => [a.id, a]));
    const out = new Set([...this.deps.file.gone(), ...said.gone]);
    const given = said.give.flatMap((raw) => ((r) => (r.success && !notSafe(r.data.url) && !out.has(r.data.id) ? [r.data] : []))(Account.safeParse(raw)));
    const taken = given.filter((a) => ((had) => (!had || newer(versionOf(a), versionOf(had))) && a.tokens !== undefined)(here.get(a.id)));
    const names = new Map(said.names.map((n) => [n.id, n]));
    const signedOut = said.gone.filter((id) => here.has(id));
    const renamed = [...here.values()].filter((a) => (names.get(a.id)?.renamed ?? 0) > (a.renamed ?? 0));
    const news = said.gone.some((id) => !this.deps.file.gone().includes(id));
    if (!taken.length && !signedOut.length && !renamed.length && !news) return;
    this.deps.file.edit((all) => {
      const next = new Map(all.filter((a) => !out.has(a.id)).map((a) => [a.id, a]));
      // Newer than what is here now, not than what was read above: a request may have renewed it since.
      for (const a of taken) if (!next.has(a.id) || newer(versionOf(a), versionOf(next.get(a.id)!))) next.set(a.id, a);
      return [...next.values()].map((a) => ((n) => (n && n.renamed > (a.renamed ?? 0) ? { ...a, name: n.name, renamed: n.renamed } : a))(names.get(a.id)));
    }, said.gone);
    const urls = new Set([...signedOut.map((id) => here.get(id)!.url), ...taken.filter((a) => !here.get(a.id)?.tokens).map((a) => a.url)]);
    if (taken.length || signedOut.length) this.deps.log?.(`mcp-sign-ins: ${taken.length} newer and ${signedOut.length} signed out, from ${from}`);
    if (urls.size) this.deps.arrived(urls);
  }
}

/** Whether whoever has `have` misses these tokens. */
function lacks(have: ReadonlyMap<string, Version>, a: Account): boolean {
  const theirs = have.get(a.id);
  return a.tokens !== undefined && (!theirs || newer(versionOf(a), theirs));
}
