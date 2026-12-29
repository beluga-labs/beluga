import path from 'node:path';
import os from 'node:os';
import { belugaHome } from '../core/home.js';
import type { Session } from '../core/session.js';
import type { Store } from '../core/store.js';
import { experimentOn } from '../shared/experiments.js';
import type { OpenGateway } from '../agent/mcp-gateway.js';
import { selfServeCommand } from '../agent/tool-host.js';
import { claudeServers, underYourClaudeRules } from './adapters/claude-servers.js';
import { codexServers } from './adapters/codex-servers.js';
import { type McpLinkOptions, mcpLinks, wayTo } from './adapters/mcp-link.js';
import { ownerSources } from './adapters/owner-sources.js';
import { Relay } from './adapters/relay.js';
import { SIGN_IN_FILE, SignInFile } from './adapters/sign-in-file.js';
import type { CatalogSources } from './catalog.js';
import { DeviceSync } from './device-sync.js';
import { SharedServers, toShare } from './elsewhere.js';
import { DEMO_SERVERS, demoLinks, demoOwnTools } from './demo-connections.js';
import type { McpServer } from './domain/server.js';
import { type GatewayDeps, McpGateway } from './gateway.js';
import type { McpTools } from '../agent/types.js';
import { mendingTools } from './mend.js';
import { OwnConnections } from './own-connections.js';
import type { OpenLink } from './ports/server-link.js';
import { SignIns } from './sign-ins.js';

/** Beluga's own connections to your MCP servers, held by the daemon. */

interface Running {
  readonly own: OwnConnections;
  readonly gateway: McpGateway;
  readonly close: () => void;
  readonly devices?: DeviceSync;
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

/** Beluga's own connections to your MCP servers (Settings › Experimental). */
export function ownConnectionsOf(session: object): OwnConnections {
  const here = running.get(session);
  if (!here) throw new Error('Beluga’s own connections live in the Beluga desktop app (its daemon).');
  return here.own;
}

/** The agent's own MCP tools, which sign in for Beluga where Beluga connects; as they are while the experiment is off. */
export function mendsMcp(session: object, tools: McpTools, openPage: (url: string) => Promise<void>): McpTools {
  const own = running.get(session)?.own;
  return own?.connections ? mendingTools(tools, own, openPage) : tools;
}

/** The way to your MCP servers for a run of yours; undefined while the experiment is off, or where no daemon runs it. */
export function mcpGatewayOf(session: object): OpenGateway | undefined {
  const here = running.get(session);
  return here?.own.connections ? here.gateway.open : undefined;
}

interface Host {
  readonly session: Pick<Session, 'backend' | 'env'>;
  readonly store: Store;
  readonly demo: boolean;
}

export function launchCapabilities(host: Host): () => void {
  const here = host.demo ? demoConnections(host) : yourConnections(host);
  running.set(host.session, here);
  return () => {
    here.close();
    running.delete(host.session);
  };
}

function yourConnections(host: Host): Running {
  const file = new SignInFile(path.join(belugaHome(), SIGN_IN_FILE));
  const others = (): YourDevices | undefined => yourDevices.get(host.session);
  const signIns: SignIns = new SignIns(file, { shared: { self: () => others()?.self(), turn: (account) => devices.turn(account), tell: () => devices.tell() } });
  const elsewhere = new SharedServers(path.join(belugaHome(), 'mcp-elsewhere.json'));
  const shares = (): boolean => experimentOn(host.store.getState().prefs.experiments, 'mcpGateway') && host.store.getState().prefs.sameSignInsOnDevices !== false;
  const vars = (folder: string): NodeJS.ProcessEnv => ({ ...process.env, ...host.session.env.envFor({ dir: folder }, { claude: true }) });
  const home = os.homedir();
  const agent = (): Host['session']['backend'] => host.session.backend;
  const here = ownerSources({ agent, vars, home, accounts: (url) => signIns.accounts(url) });
  /** Beside this computer's own, those that only another one of yours has. Your rules here count for them too. */
  const more = (runtime: McpServer['runtime'], own: readonly McpServer[], at: NodeJS.ProcessEnv): McpServer[] => (shares() ? underYourClaudeRules(elsewhere.missing(runtime, own), { vars: at, home }) : []);
  // Codex starts a process to say its servers, and a sync comes twice a minute and waits for nothing: what it said is kept, and asked again behind a sync now and then.
  let codexSaid: readonly McpServer[] | undefined;
  let codexAsked = 0;
  const codexToShare = (): readonly McpServer[] | undefined => {
    if (Date.now() - codexAsked > CODEX_SAID_MS) {
      codexAsked = Date.now();
      void here.servers(undefined).then((all) => (codexSaid = all.filter((x) => x.runtime === 'codex')), () => (codexSaid ??= []));
    }
    return codexSaid;
  };
  const devices = new DeviceSync({
    file,
    on: shares,
    self: () => others()?.self(),
    exchange: async () => others()?.exchange(),
    arrived: (urls) => signIns.arrived(urls),
    servers: () => ((codex) => codex && toShare([...claudeServers(undefined, { vars: vars(home), home }), ...codex]))(codexToShare()),
    elsewhere,
  });
  let shared = shares();
  const unwatch = host.store.subscribe(() => {
    const now = shares();
    // Turned off for your computers, and not only the experiment here: each goes on with its own.
    if (shared && !now && host.store.getState().prefs.sameSignInsOnDevices === false) signIns.keepOwnOnly();
    shared = now;
  });
  const sources: CatalogSources = {
    accounts: here.accounts,
    async servers(folder, fresh) {
      const own = await here.servers(folder, fresh);
      return [...own, ...(['claude', 'codex'] as const).flatMap((runtime) => more(runtime, own.filter((s) => s.runtime === runtime), vars(folder ?? home)))];
    },
  };
  const made = start(host, signIns, sources, {
    links: { vars, home, fetchFor: (s) => signIns.fetchFor(s), secretsFor: (s) => signIns.secretsFor(s) },
    // With the same rules as in Settings: what they refuse in Claude Code stays with Codex.
    copiesFor: async (run) => {
      const places = { vars: run.vars, home };
      const own = run.runtime === 'claude' ? claudeServers(run.cwd, places) : underYourClaudeRules(codexServers(run.entries ?? [], run.vars, home), places);
      return [...own, ...more(run.runtime, own, run.vars)];
    },
    ownTools: async (runtime, folder, names) => (await agent()?.mcpCopiedTools?.(folder, names, runtime)) ?? {},
  });
  return { ...made, devices, close: () => (unwatch(), made.close()) };
}

/** Beside the made-up servers, those a test writes in a home of the demo's own. Never yours. */
function demoConnections(host: Host): Running {
  const home = path.join(belugaHome(), 'demo-agents');
  const signIns = new SignIns(new SignInFile(path.join(home, SIGN_IN_FILE)));
  const servers = async (): Promise<McpServer[]> => [...DEMO_SERVERS, ...claudeServers(undefined, { vars: {}, home, managed: path.join(home, 'managed.json') })];
  return start(host, signIns, { servers, accounts: (url) => signIns.accounts(url) }, {
    links: { vars: () => process.env, home, fetchFor: (s) => signIns.fetchFor(s), secretsFor: (s) => signIns.secretsFor(s) },
    // The demo's agents reach no server.
    copiesFor: async () => [],
    ownTools: async (runtime, _folder, names) => demoOwnTools(runtime, names),
    open: demoLinks,
  });
}

const PREPARE_AFTER_MS = 10_000;
const CODEX_SAID_MS = 15 * 60_000;

interface Reached {
  readonly links: McpLinkOptions;
  readonly copiesFor: GatewayDeps['copiesFor'];
  readonly ownTools: GatewayDeps['ownTools'];
  readonly open?: (real: OpenLink) => OpenLink;
}

function start(host: Host, signIns: SignIns, sources: CatalogSources, { links, copiesFor, ownTools, open = (real) => real }: Reached): Running {
  const on = (): boolean => experimentOn(host.store.getState().prefs.experiments, 'mcpGateway');
  const relay = new Relay({ wayTo: (s, lost) => wayTo(s, links, lost), programs: { serve: selfServeCommand(), keys: path.join(belugaHome(), 'run-keys') }, failed: (s, problem) => own.connections?.found(s, problem), mends: (to, { problem }) => (problem === 'needs-auth' ? `Call mcp_sign_in with "${to.name}", then try once more.` : undefined) });
  const gateway = new McpGateway({ on, connections: () => own.connections, accounts: sources.accounts, copiesFor, ownTools, relay, home: links.home });
  const own: OwnConnections = new OwnConnections({
    on,
    watch: (listener) => host.store.subscribe(listener),
    folders: () => host.store.getState().projects.filter((p) => p.root).map((p) => p.root),
    signIns,
    sources,
    open: open(mcpLinks(links)),
    gateway,
  });
  // Not while Beluga itself starts.
  const prepare = setTimeout(() => void own.prepare(), PREPARE_AFTER_MS);
  prepare.unref();
  return {
    own,
    gateway,
    close: () => {
      clearTimeout(prepare);
      own.close();
      relay.kill();
    },
  };
}
