import path from 'node:path';
import os from 'node:os';
import { belugaHome } from '../core/home.js';
import type { Session } from '../core/session.js';
import type { Store } from '../core/store.js';
import type { OpenGateway } from '../agent/mcp-gateway.js';
import { claudeServers, underYourClaudeRules } from './adapters/claude-servers.js';
import { codexServers } from './adapters/codex-servers.js';
import { type McpLinkOptions, mcpLinks, wayTo } from './adapters/mcp-link.js';
import { Relay } from './adapters/relay.js';
import { SIGN_IN_FILE, SignInFile } from './adapters/sign-in-file.js';
import { DeviceSync } from './device-sync.js';
import type { McpServer } from './domain/server.js';
import { SharedServers, toShare } from './elsewhere.js';
import { McpGateway } from './gateway.js';
import { type McpBackend, OwnConnections } from './own-connections.js';
import { SignIns } from './sign-ins.js';

/** Beluga's own connections to your MCP servers, held by the daemon. */

interface Running {
  readonly own: OwnConnections;
  readonly gateway: McpGateway;
  readonly devices: DeviceSync;
  readonly close: () => void;
}
const running = new WeakMap<object, Running>();

/** Your other computers, as their sync tells of them (machines/machines.ts). */
export interface YourDevices {
  readonly self: () => string | undefined;
  /** One sync with each that is on now. */
  readonly exchange: () => Promise<void>;
}
const yourDevices = new WeakMap<object, YourDevices>();
export const attachYourDevices = (session: object, devices: YourDevices): void => void yourDevices.set(session, devices);

/** One sign-in on all your computers: what each device sync carries (device-sync.ts). Undefined where no daemon runs it. */
export const signInSyncOf = (session: object): DeviceSync | undefined => running.get(session)?.devices;

/** An agent's own way to its MCP servers, with Beluga's part in it. As it is where no daemon runs that (the demo). */
export const mcpOf = (session: object, agent: McpBackend, runtime?: 'claude' | 'codex'): McpBackend => running.get(session)?.own.over(agent, runtime) ?? agent;

/** Sign out of an account Beluga keeps, on all your computers. */
export const signOutOf = (session: object, account: string): boolean => running.get(session)?.own.signOut(account) ?? false;

/** The way to your MCP servers for a run of yours; undefined while it's off, or where no daemon runs it. */
export function mcpGatewayOf(session: object): OpenGateway | undefined {
  const here = running.get(session);
  return here?.own.connections ? here.gateway.open : undefined;
}

interface Host {
  readonly session: Pick<Session, 'backend' | 'env'>;
  readonly store: Store;
  readonly demo: boolean;
}

/** Not while Beluga itself starts. */
const PREPARE_AFTER_MS = 10_000;
/** Codex starts a process to say its servers: what it said is kept this long. */
const CODEX_SAID_MS = 5 * 60_000;

export function launchCapabilities(host: Host): () => void {
  if (host.demo) return () => undefined;
  const here = yourConnections(host);
  running.set(host.session, here);
  return () => {
    here.close();
    running.delete(host.session);
  };
}

function yourConnections({ session, store }: Host): Running {
  const home = os.homedir();
  const vars = (folder: string): NodeJS.ProcessEnv => ({ ...process.env, ...session.env.envFor({ dir: folder }, { claude: true }) });
  const on = (): boolean => store.getState().prefs.mcpThroughBeluga !== false;
  const shares = (): boolean => on() && store.getState().prefs.sameSignInsOnDevices !== false;
  const others = (): YourDevices | undefined => yourDevices.get(session);

  const file = new SignInFile(path.join(belugaHome(), SIGN_IN_FILE));
  const signIns: SignIns = new SignIns(file, { shared: { self: () => others()?.self(), turn: (account) => devices.turn(account), tell: () => devices.tell() } });
  const elsewhere = new SharedServers(path.join(belugaHome(), 'mcp-elsewhere.json'));
  const codex = codexSays((folder) => session.backend?.mcpEntries?.(folder, 'codex') ?? Promise.resolve([]));

  /** Beside this computer's own, those that only another one of yours has. Your rules here count for them too. */
  const withElsewhere = (runtime: McpServer['runtime'], own: readonly McpServer[], places: { vars: NodeJS.ProcessEnv; home: string }): McpServer[] => [...own, ...(shares() ? underYourClaudeRules(elsewhere.missing(runtime, own), places) : [])];
  const servers = async (folder: string | undefined): Promise<readonly McpServer[]> => {
    const at = folder ?? home;
    const places = { vars: vars(at), home };
    return [...withElsewhere('claude', claudeServers(folder, places), places), ...withElsewhere('codex', underYourClaudeRules(codexServers(await codex.at(at), places.vars, home), places), places)];
  };

  const devices = new DeviceSync({
    file,
    on: shares,
    self: () => others()?.self(),
    exchange: async () => others()?.exchange(),
    arrived: (urls) => signIns.arrived(urls),
    // A sync waits for nothing: until Codex said its servers, none are told.
    servers: () => {
      const entries = codex.now(home);
      const places = { vars: vars(home), home };
      return entries && toShare([...claudeServers(undefined, places), ...codexServers(entries, places.vars, home)]);
    },
    elsewhere,
  });

  const links: McpLinkOptions = { fetchFor: (s) => signIns.fetchFor(s), secretsFor: (s) => signIns.secretsFor(s) };
  const relay = new Relay({
    wayTo: (s, lost) => wayTo(s, links, lost),
    failed: (s, problem) => own.connections?.found(s, problem),
    mends: (to, { problem }) => (problem === 'needs-auth' ? `Call mcp_sign_in with "${to.name}", then try once more.` : undefined),
  });
  const gateway = new McpGateway({
    on,
    connections: () => own.connections,
    account: (url) => signIns.account(url),
    copiesFor: async (run) => {
      const places = { vars: run.vars, home };
      // What Claude's rules refuse stays with Codex.
      const copies = run.runtime === 'claude' ? claudeServers(run.cwd, places) : underYourClaudeRules(codexServers(run.entries ?? [], run.vars, home), places);
      return withElsewhere(run.runtime, copies, places);
    },
    relay,
  });
  const own: OwnConnections = new OwnConnections({
    on,
    watch: (listener) => store.subscribe(listener),
    folders: () => store.getState().projects.filter((p) => p.root).map((p) => p.root),
    signIns,
    servers,
    open: mcpLinks(links),
    gateway: () => gateway,
  });

  let shared = shares();
  const unwatch = store.subscribe(() => {
    const now = shares();
    // No longer shared, and not only off here: each computer goes on with its own.
    if (shared && !now && store.getState().prefs.sameSignInsOnDevices === false) signIns.keepOwnOnly();
    shared = now;
  });
  const prepare = setTimeout(() => void own.prepare(), PREPARE_AFTER_MS);
  prepare.unref();
  return {
    own,
    gateway,
    devices,
    close: () => {
      clearTimeout(prepare);
      unwatch();
      own.close();
      relay.kill();
    },
  };
}

type Entries = Parameters<typeof codexServers>[0];

/** What Codex says of its servers, by folder: kept a while, and asked for once at a time. */
function codexSays(ask: (folder: string) => Promise<Entries>): { at(folder: string): Promise<Entries>; now(folder: string): Entries | undefined } {
  const said = new Map<string, { at: number; list: Promise<Entries>; known?: Entries }>();
  const look = (folder: string): { list: Promise<Entries>; known?: Entries } => {
    const had = said.get(folder);
    if (had && Date.now() - had.at < CODEX_SAID_MS) return had;
    const next: { at: number; list: Promise<Entries>; known?: Entries } = { at: Date.now(), list: ask(folder).catch(() => []), ...(had?.known ? { known: had.known } : {}) };
    void next.list.then((list) => (next.known = list));
    said.set(folder, next);
    return next;
  };
  return { at: (folder) => look(folder).list, now: (folder) => look(folder).known };
}
