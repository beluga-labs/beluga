import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import { patientFetch } from '../../capabilities/adapters/careful-fetch.js';
import { wayTo } from '../../capabilities/adapters/mcp-link.js';
import type { McpServer } from '../../capabilities/domain/server.js';
import { Relay, type RelayServer } from '../../capabilities/adapters/relay.js';
import { tokenValues } from '../../capabilities/oauth.js';
import { ServerError } from '../../capabilities/ports/server-link.js';
import { currentAsker } from '../../core/client-context.js';
import type { RunChromeHere, RunToolServer, RunToolsHere } from '../../agent/types.js';
import { type FactoryTools, ToolAdd, ToolBack, ToolId, type ToolRow, ToolTarget } from '../../shared/factory-tools.js';
import type { FactoryView, SignInTarget } from '../../shared/factory.js';
import type { FactoryExtension } from '../host.js';
import { FACTORY_HOME, type HomeOwner, MemberHomes } from '../member-home.js';
import { ToolsBook, type SavedTool } from './book.js';
import { ToolSignIns } from './oauth.js';
import { probeTool } from './probe.js';
import { MEMBER_PEER } from '../sign-ins.js';
import { type RunTool, accountsBrief, runTools, toolsFor } from './run-tools.js';

/**
 * Tools (MCP servers) on a factory: each member's own, and the factory's own, kept and used apart as
 * its accounts are (docs/factory.md, Tools there). It answers `factory.tools.*` for the member who
 * asks, and gives each run its servers: a web one through the relay that your own computer's runs use too
 * (capabilities/adapters/relay.ts), a program with its values.
 */

const FRESH_MS = 60_000;
const ADMINS_ONLY = 'Only an admin changes the factory’s own tools. Add your own instead.';
const FROM_YOUR_APP = 'Your own tools are set up from your app.';

export interface FactoryToolsDeps {
  /** The factory's folder (~/.beluga/factory). */
  readonly dir: string;
  readonly name: () => string;
  readonly isAdmin: (peer: string) => boolean;
  /** Whose turn it is in a conversation (runs-here.ts turnOf). */
  readonly turnOf: (channel: string) => string | undefined;
  readonly asker?: () => string | undefined;
  readonly now?: () => number;
  /** An owner's own Chrome there for a run of theirs (factory/chrome); undefined: they have none. */
  readonly chrome?: (owner: HomeOwner, still: () => boolean) => RunChromeHere | undefined;
  /** Someone signed in, set a value or turned one on: what waited for it is looked at again. */
  readonly changed?: () => void;
  /** How a tool is (tests: a stand-in). */
  readonly probe?: typeof probeTool;
}

/** A run's tools there, and how to end them. */
export interface OpenTools {
  readonly here: RunToolsHere;
  close(): void;
}

const memberAsking = (): string | undefined => {
  const by = currentAsker();
  return by?.kind === 'member' ? by.id : undefined;
};

export class FactoryToolsHere implements FactoryExtension {
  readonly homes: MemberHomes;
  readonly book: ToolsBook;
  readonly signIns: ToolSignIns;
  readonly relay: Relay;
  /** Which tool each server at the relay is: whose sign-in its requests carry. */
  private readonly servers = new WeakMap<McpServer, RunTool>();
  /** How each was when last tried, by owner and id. */
  private readonly seen = new Map<string, { readonly at: number; readonly why: Promise<string | undefined> }>();
  /** Those whose server asked for a sign-in, or took none of it. */
  private readonly refused = new Set<string>();

  constructor(private readonly deps: FactoryToolsDeps) {
    this.homes = new MemberHomes(deps.dir);
    this.book = new ToolsBook(this.homes);
    this.signIns = new ToolSignIns(this.book, deps.now);
    const opts = { vars: () => ({}), home: deps.dir, fetchFor: (s: McpServer) => this.fetchFor(this.toolOf(s)), secretsFor: (s: McpServer) => this.secretsOf(this.toolOf(s)) };
    this.relay = new Relay({ wayTo: (server, lost) => wayTo(server, opts, lost) });
  }

  handles(method: string): boolean {
    return method.startsWith('factory.tools.') && method !== 'factory.tools.offers';
  }

  view(v: FactoryView): FactoryView {
    return v;
  }

  async memberRemoved(peer: string): Promise<void> {
    const tools = this.book.list(peer);
    // Signed out at the servers while the sign-ins are still here to say so, then all of it goes.
    await Promise.all(tools.map((t) => this.signIns.forget(peer, t).catch(() => undefined)));
    this.homes.remove(peer);
  }

  async call(method: string, args: readonly unknown[]): Promise<unknown> {
    const peer = (this.deps.asker ?? memberAsking)();
    if (method === 'factory.tools.list') return this.list(peer);
    if (method === 'factory.tools.setForAll') {
      const owner = this.ownerFor('factory', peer);
      this.book.change(owner, ToolId.parse(args[1]), { forAll: args[2] === true });
      return this.list(peer);
    }
    const owner = this.ownerFor(ToolTarget.parse(args[1]), peer);
    if (method === 'factory.tools.add') {
      this.book.add(owner, ToolAdd.parse(args[2]));
      return this.list(peer);
    }
    const id = ToolId.parse(args[2]);
    const tool = this.book.need(owner, id);
    this.seen.delete(keyOf(owner, id));
    switch (method) {
      case 'factory.tools.remove':
        await this.signIns.forget(owner, tool);
        this.book.remove(owner, id);
        break;
      case 'factory.tools.setOn':
        this.book.change(owner, id, { on: args[3] === true });
        break;
      case 'factory.tools.setValue':
        this.book.setValue(owner, id, String(args[3]), String(args[4] ?? ''));
        this.refused.delete(keyOf(owner, id));
        break;
      case 'factory.tools.signIn':
        if (typeof args[3] !== 'string') throw new Error('Sign in from the Beluga app on your own computer: the page has to come back to it.');
        return this.signIns.start(owner, tool, args[3]);
      case 'factory.tools.signedIn':
        await this.signIns.finish(owner, tool, ToolBack.parse(args[3]));
        this.refused.delete(keyOf(owner, id));
        break;
      case 'factory.tools.signOut':
        await this.signIns.forget(owner, tool);
        this.refused.add(keyOf(owner, id));
        break;
      default:
        throw new Error('This factory’s Beluga doesn’t know that yet. An admin updates it.');
    }
    this.deps.changed?.();
    return this.list(peer);
  }

  /** Whose tools a call changes: the asker's own, or the factory's for its admins (and its own terminal). Checked here, whatever the app showed. */
  private ownerFor(target: SignInTarget, peer: string | undefined): HomeOwner {
    if (target === 'factory') {
      if (peer !== undefined && !this.deps.isAdmin(peer)) throw new Error(ADMINS_ONLY);
      return FACTORY_HOME;
    }
    if (!peer) throw new Error(FROM_YOUR_APP);
    return peer;
  }

  // ---- how each is

  async list(peer: string | undefined): Promise<FactoryTools> {
    const admin = peer === undefined || this.deps.isAdmin(peer);
    const [mine, own] = await Promise.all([peer ? this.rows(peer) : [], this.rows(FACTORY_HOME)]);
    // What is wrong with the factory's own, and what it needs, is its admins' to know.
    return { v: 1, mine, factory: admin ? own : own.map(({ why: _w, missing: _m, signedIn: _s, ...row }) => row) };
  }

  /** Its next look at this one is a real one (doctor: it may answer again). */
  tryAgain(owner: HomeOwner, id: string): void {
    this.seen.delete(keyOf(owner, id));
  }

  rows(owner: HomeOwner): Promise<ToolRow[]> {
    return Promise.all(this.book.list(owner).map((t) => this.row(owner, t)));
  }

  private async row(owner: HomeOwner, tool: SavedTool): Promise<ToolRow> {
    const signedIn = Boolean(this.book.secret(owner, tool.id).signIn);
    const base = { id: tool.id, name: tool.name, label: tool.label, kind: tool.config.kind, ...(signedIn ? { signedIn } : {}), ...(tool.forAll ? { forAll: true } : {}) };
    if (!tool.on) return { ...base, state: 'off' };
    const missing = this.book.missing(owner, tool);
    if (missing.length) return { ...base, state: 'values', missing };
    const why = await this.look(owner, tool);
    if (why === undefined) return { ...base, state: 'ready' };
    if (!this.refused.has(keyOf(owner, tool.id))) return { ...base, state: 'failed', why };
    // It has a key, and the server doesn't take it: another one is asked for.
    if (tool.config.kind === 'web' && tool.config.headers.length) return { ...base, state: 'values', missing: [...tool.config.headers], why: 'Its server doesn’t take the key it has.' };
    return { ...base, state: 'sign-in' };
  }

  private look(owner: HomeOwner, tool: SavedTool): Promise<string | undefined> {
    const key = keyOf(owner, tool.id);
    const now = (this.deps.now ?? Date.now)();
    const had = this.seen.get(key);
    if (had && now - had.at < FRESH_MS) return had.why;
    const why = this.ask(owner, tool).catch(() => 'It couldn’t be tried.');
    this.seen.set(key, { at: now, why });
    return why;
  }

  private async ask(owner: HomeOwner, tool: SavedTool): Promise<string | undefined> {
    const probe = this.deps.probe ?? probeTool;
    if (tool.config.kind === 'program') return probe({ command: tool.config.command, args: tool.config.args, env: this.values(owner, tool), home: this.homes.of(owner) });
    const way = await this.relay.mount([this.served({ owner, tool, as: tool.name }, () => true)], undefined, 'address');
    try {
      return await probe({ web: way.servers[tool.name]!.url });
    } finally {
      way.close();
    }
  }

  // ---- what a run gets

  /** A run in `channel` starts. `acts`: the member it acts for, asked again at each use (another member may join the turn). */
  async openFor(channel: string, acts: () => string | undefined): Promise<OpenTools> {
    const said = toolsFor(this.deps.turnOf(channel), acts());
    // An id that is no member's has no home here.
    const who = said.kind === 'member' && !MEMBER_PEER.test(said.peer) ? ({ kind: 'nobody' } as const) : said;
    const all = runTools(who, (owner) => this.book.list(owner));
    const list = all.filter(({ owner, tool }) => !this.book.missing(owner, tool).length);
    const brief = who.kind === 'member' ? accountsBrief(all.map((t) => ({ ...t, usable: list.includes(t) && !this.refused.has(keyOf(t.owner, t.tool.id)) })), this.deps.name()) : undefined;
    const still = (owner: HomeOwner): boolean => owner === FACTORY_HOME || acts() === owner;
    const web = list.filter(({ tool }) => tool.config.kind === 'web');
    const way = web.length ? await this.relay.mount(web.map((t) => this.served(t, () => still(t.owner))), undefined, 'address') : undefined;
    const servers = Object.fromEntries(
      list.map(({ owner, tool, as }): [string, RunToolServer] => [
        as,
        // A program's values are in its process, and the run starts it: what it needs, a run of its owner can read.
        tool.config.kind === 'program' ? { type: 'stdio', command: tool.config.command, args: [...tool.config.args], env: this.values(owner, tool) } : { type: 'http', url: way!.servers[as]!.url },
      ]),
    );
    const theirs = new Map(list.filter(({ owner }) => owner !== FACTORY_HOME).map(({ owner, as }) => [as, owner] as const));
    const chrome = who.kind === 'nobody' ? undefined : this.deps.chrome?.(who.kind === 'factory' ? FACTORY_HOME : who.peer, () => still(who.kind === 'factory' ? FACTORY_HOME : who.peer));
    const here: RunToolsHere = {
      servers,
      ...(way ? { check: (calls) => way.check(calls), agentStarts: () => way.agentStarts() } : {}),
      ...(chrome ? { chrome } : {}),
      member: who.kind !== 'factory',
      ...(brief ? { brief } : {}),
      refuses: (toolName) => {
        const owner = theirs.get(/^mcp__(.+?)__/.exec(toolName)?.[1] ?? '');
        return owner === undefined || still(owner) ? undefined : 'Another person joined this turn, so their own tools are not used in it any more. Go on without them, or wait for a message of their owner.';
      },
      ...(who.kind === 'factory' ? {} : { about: this.about(who.kind === 'member' ? who.peer : undefined) }),
    };
    return { here, close: () => way?.close() };
  }

  /** mcp_servers and mcp_sign_in in a member's run: their tools there, and where they sign in. An agent never starts a sign-in there. */
  private about(peer: string | undefined): NonNullable<RunToolsHere['about']> {
    const where = `Settings › Devices › ${this.deps.name()} › My Tools There, in their Beluga app`;
    return {
      servers: async () => {
        const [mine, factory] = await Promise.all([peer ? this.rows(peer) : [], this.rows(FACTORY_HOME)]);
        const open = factory.map(({ why: _w, missing: _m, ...t }): ToolRow => t).filter((t) => t.forAll);
        const named = new Map(runTools(peer ? { kind: 'member', peer } : { kind: 'nobody' }, (owner) => this.book.list(owner)).map((t) => [t.tool.id, t.as]));
        const line = (t: ToolRow, whose: string): string => `${named.get(t.id) ?? t.name} (${whose}): ${t.state === 'ready' ? 'connected' : t.state === 'sign-in' ? 'needs sign-in' : t.state === 'values' ? `needs ${(t.missing ?? []).join(', ') || 'a value'}` : t.state === 'off' ? 'off' : `failed${t.why ? `: ${t.why}` : ''}`}`;
        const lines = [...mine.map((t) => line(t, 'the member’s own')), ...open.map((t) => line(t, 'the factory’s, for everyone'))];
        return `${lines.join('\n') || 'The member has no tools of their own on this factory.'}\nThey add tools and sign in at ${where}. What isn’t here may be on their own computer: user_computer finds and calls it.`;
      },
      signIn: async (name) => ({ ok: false, text: `The member signs in to ${name} themselves, at ${where}. Tell them that. It works from their next message.` }),
    };
  }

  private values(owner: HomeOwner, tool: SavedTool): Record<string, string> {
    return { ...this.book.secret(owner, tool.id).values };
  }

  /** A web tool as the relay has it for one run. `may`: asked at each request (a turn another member joined no longer uses this one's tools). */
  private served(t: RunTool, may: () => boolean): RelayServer {
    const { owner, tool, as } = t;
    if (tool.config.kind !== 'web') throw new Error(`${tool.label} is a program.`);
    const server: McpServer = { runtime: 'claude', name: as, label: tool.label, from: 'user', except: [], reach: { kind: 'http', url: tool.config.url, headers: {} } };
    this.servers.set(server, t);
    // One removed or turned off while a run goes on is gone for it too.
    const stands = (): boolean => this.book.list(owner).some((x) => x.id === tool.id && x.on && (owner !== FACTORY_HOME || !tool.forAll || x.forAll === true));
    return {
      name: as,
      server,
      refuses: () => (!stands() ? { status: 404, words: 'No such tool for this run.' } : may() ? undefined : { status: 403, words: 'Another person joined this turn, so their tools are not used in it any more.' }),
    };
  }

  private toolOf(server: McpServer): RunTool {
    const t = this.servers.get(server);
    if (!t) throw new Error('No such tool here.');
    return t;
  }

  /** Requests to exactly the address that was set up, with its values and its owner's sign-in. No redirect is followed: it would take the sign-in along. */
  private fetchFor({ owner, tool }: RunTool): FetchLike {
    const key = keyOf(owner, tool.id);
    const signIn = (): never => {
      this.refused.add(key);
      this.seen.delete(key);
      throw new ServerError('needs-auth', `${tool.label} needs its owner to sign in, in Beluga. mcp_servers says where.`);
    };
    const patient = patientFetch();
    const send = (url: string | URL, init: RequestInit | undefined, bearer: string | undefined): Promise<Response> => {
      const headers = new Headers(init?.headers);
      for (const [name, value] of Object.entries(this.values(owner, tool))) headers.set(name, value);
      headers.set('user-agent', 'Beluga');
      if (bearer) headers.set('authorization', `Bearer ${bearer}`);
      return patient(url, { ...init, headers, redirect: 'manual' });
    };
    return async (url, init) => {
      const had = Boolean(this.book.secret(owner, tool.id).signIn);
      const bearer = await this.signIns.bearer(owner, tool);
      if (had && !bearer) return signIn();
      let res = await send(url, init, bearer);
      if (res.status === 401) {
        await res.body?.cancel().catch(() => undefined);
        const again = bearer === undefined ? undefined : await this.signIns.bearer(owner, tool, bearer);
        if (!again) return signIn();
        res = await send(url, init, again);
        if (res.status === 401) return signIn();
      }
      if (res.status >= 300 && res.status < 400) {
        await res.body?.cancel().catch(() => undefined);
        throw new ServerError('failed', 'The tool’s server sent the request somewhere else. Its address may have changed.');
      }
      this.refused.delete(key);
      return res;
    };
  }

  /** What no answer of the tool's may repeat to a run. */
  private secretsOf({ owner, tool }: RunTool): string[] {
    const { values, signIn } = this.book.secret(owner, tool.id);
    return [...Object.values(values), ...(signIn ? tokenValues(signIn.tokens) : [])];
  }

  stop(): void {
    this.relay.kill();
  }
}

const keyOf = (owner: HomeOwner, id: string): string => `${owner} ${id}`;
