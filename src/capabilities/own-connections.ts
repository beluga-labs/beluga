import type { AgentBackend } from '../agent/types.js';
import type { McpServerRow, McpSignIn } from '../shared/mcp.js';
import { type ConnectionTimes, ServerConnections } from './connections.js';
import { hasOwnKey, type McpServer, webAddress } from './domain/server.js';
import type { Health, McpGateway } from './gateway.js';
import type { OpenLink } from './ports/server-link.js';
import type { SignIns } from './sign-ins.js';

/**
 * Your MCP servers as the screens and your agents see them, with Beluga's part in it: the agent's own
 * list, in which a server that goes through Beluga says so, and one sign-in for all your agents and
 * computers. Where Beluga can't sign in to a server, its agent still does.
 */

type Runtime = McpServer['runtime'];
const NO_AGENT = 'Your agent isn’t running here.';
/** How an agent lists its servers and signs in to them (Settings, the chip, mcp_sign_in). */
export type McpBackend = Pick<AgentBackend, 'mcpServers' | 'mcpSignIn' | 'mcpSignedIn' | 'mcpSigningIn'>;

export interface OwnConnectionsDeps {
  readonly on: () => boolean;
  /** Told when `on` may have changed. Returns how to stop. */
  readonly watch: (listener: () => void) => () => void;
  /** Your projects' folders. */
  readonly folders: () => readonly string[];
  readonly signIns: SignIns;
  /** Every copy your agents have for this project's folder, and those of your other computers; unset: only what is yours everywhere. */
  readonly servers: (folder: string | undefined) => Promise<readonly McpServer[]>;
  readonly open: OpenLink;
  readonly times?: Partial<ConnectionTimes>;
  readonly gateway: () => Pick<McpGateway, 'throughBeluga' | 'health'>;
}

export class OwnConnections {
  private running?: ServerConnections;
  private readonly stops: ReadonlyArray<() => void>;
  /** Sign-ins started here, by address: whoever asks after one ended still hears how. */
  private readonly started = new Map<string, Promise<boolean | undefined>>();

  constructor(private readonly deps: OwnConnectionsDeps) {
    this.stops = [
      deps.watch(() => {
        if (this.running && !deps.on()) this.end();
        else if (!this.running && deps.on()) void this.prepare();
      }),
      deps.signIns.onChange((url) => void this.again(url)),
    ];
  }

  /** What your agents' servers are reached through; undefined while it's off. */
  get connections(): ServerConnections | undefined {
    if (!this.deps.on()) return undefined;
    return (this.running ??= new ServerConnections(this.deps.open, this.deps.times ? { times: this.deps.times } : {}));
  }

  /** Connect to the servers that go through Beluga before a chat needs them. */
  async prepare(): Promise<void> {
    if (!this.connections) return;
    await Promise.all((await this.all()).flatMap((s) => this.deps.gateway().throughBeluga(s) ?? []).map((s) => this.deps.gateway().health(s)));
  }

  /** The agent's own way to its servers, with Beluga's in it. `runtime`: whose, when the caller knows. */
  over(agent: McpBackend, runtime?: Runtime): McpBackend {
    const waiting = async (name: string): Promise<Promise<boolean | undefined> | undefined> => {
      const url = addressOf(await this.find(name, runtime));
      return url === undefined ? undefined : this.started.get(url);
    };
    return {
      mcpServers: async (projects, asked) => this.rows((await agent.mcpServers?.(projects, asked)) ?? [], runtimeIn(asked) ?? runtime),
      mcpSignIn: async (projects, name, asked, again) => {
        if (again) return this.signInAgain(name, runtimeIn(asked) ?? runtime, async () => agent.mcpSignIn?.(projects, name, asked, again));
        const own = await this.signIn(name, runtimeIn(asked) ?? runtime);
        if (own && !('error' in own)) return own;
        // Some services only let apps in that they know, and the agent is one: its own sign-in still works.
        const theirs = await agent.mcpSignIn?.(projects, name, asked);
        return theirs && !('error' in theirs) ? theirs : (own ?? theirs ?? { error: NO_AGENT });
      },
      mcpSignedIn: async (name, asked) => (await waiting(name)) ?? agent.mcpSignedIn?.(name, asked),
      mcpSigningIn: (name, asked) => this.isWaiting(name, runtimeIn(asked) ?? runtime) || Boolean(agent.mcpSigningIn?.(name, asked)),
    };
  }

  /** Signed out of this account's server: here, on your other computers and in every agent's run. */
  signOut(account: string): boolean {
    return this.deps.signIns.signOut(account);
  }

  /** Beluga is going away. */
  close(): void {
    for (const stop of this.stops) stop();
    this.end();
  }

  private end(): void {
    this.deps.signIns.close();
    this.started.clear();
    this.running?.closeAll();
    this.running = undefined;
  }

  /** Undefined: this one isn't Beluga's to sign in to. */
  private async signIn(name: string, runtime: Runtime | undefined): Promise<McpSignIn | undefined> {
    const server = this.connections && (await this.find(name, runtime));
    const url = addressOf(server);
    if (!server || url === undefined || !mayShare(server)) return undefined;
    this.started.delete(url);
    const res = await this.deps.signIns.start(server, this.deps.signIns.account(url)?.id);
    if ('url' in res) this.started.set(url, this.deps.signIns.done(url));
    return res;
  }

  /**
   * With another account, where the sign-in is kept now: Beluga's in its own place, else the agent's.
   * Only one of them: the agent's own would change nothing while Beluga's is used.
   */
  private async signInAgain(name: string, runtime: Runtime | undefined, theirs: () => Promise<McpSignIn | undefined>): Promise<McpSignIn> {
    const server = await this.find(name, runtime);
    const url = addressOf(server);
    if (server && url !== undefined) {
      if (this.connections && this.deps.gateway().throughBeluga(server)?.account) return (await this.signIn(name, runtime)) ?? { error: `${server.label} can’t be signed in to from Beluga.` };
      // Asked first: an agent may drop the sign-in it has before it knows that there is none to make.
      const none = await this.deps.signIns.noSignIn(server);
      if (none) return { error: none };
      this.started.delete(url);
    }
    return (await theirs()) ?? { error: NO_AGENT };
  }

  private isWaiting(name: string, runtime: Runtime | undefined): boolean {
    const url = addressOf(this.last.find((s) => isCalled(s, name, runtime)));
    return url !== undefined && this.deps.signIns.isWaiting(url);
  }

  private async rows(rows: readonly McpServerRow[], runtime: Runtime | undefined): Promise<McpServerRow[]> {
    if (!this.connections) return [...rows];
    const all = await this.all();
    const own = rows.map(async (row): Promise<McpServerRow> => {
      const server = row.from === 'claude.ai' || row.status === 'disabled' ? undefined : all.find((s) => s.from !== 'computer' && isCalled(s, row.name, runtime));
      const ours = server && this.deps.gateway().throughBeluga(server);
      if (ours) return withHealth(row, ours, await this.deps.gateway().health(ours));
      return server && mayShare(server) && row.status === 'connected' && !row.canSignIn ? { ...row, canShare: true } : row;
    });
    const seen = new Set<string>();
    const elsewhere = all
      .filter((s) => s.from === 'computer' && !s.off && (runtime === undefined || s.runtime === runtime) && !seen.has(s.name) && Boolean(seen.add(s.name)))
      .map(async (s): Promise<McpServerRow> => {
        const ours = this.deps.gateway().throughBeluga(s) ?? s;
        const health = await this.deps.gateway().health(ours);
        const row: McpServerRow = { name: s.name, label: s.label, from: 'computer', ...(s.where ? { where: s.where } : {}), status: 'pending', canSignIn: false };
        if (health.is === 'failed') return { ...row, status: 'failed', error: health.words };
        return health.is === 'no-tools' ? { ...row, status: 'failed', error: 'It has no tools.' } : { ...withHealth(row, ours, health), beluga: { ...accountOf(ours) } };
      });
    return Promise.all([...own, ...elsewhere]);
  }

  private last: readonly McpServer[] = [];
  private async all(): Promise<readonly McpServer[]> {
    const lists = await Promise.all([undefined, ...this.deps.folders()].map((f) => this.deps.servers(f).catch(() => [])));
    return (this.last = lists.flat());
  }

  private async find(name: string, runtime: Runtime | undefined): Promise<McpServer | undefined> {
    const called = (s: McpServer): boolean => isCalled(s, name, runtime);
    return this.last.find(called) ?? (await this.all()).find(called);
  }

  /** A sign-in there came, went or was refused: what was open with the old one closes, and the new one is ready for the next message. */
  private async again(url: string): Promise<void> {
    if (!this.connections) return;
    for (const s of await this.all()) {
      const ours = addressOf(s) !== undefined && webAddress(addressOf(s)!) === url ? this.deps.gateway().throughBeluga(s) : undefined;
      if (ours) this.connections?.reset(ours);
    }
    await this.prepare();
  }
}

/** The row with Beluga's connection in the place of the agent's own copy, as a run has it. */
function withHealth(row: McpServerRow, server: McpServer, health: Health): McpServerRow {
  const { error: _their, tools: _theirs, canSignInAgain: _again, ...rest } = row;
  if (health.is === 'ok') return { ...rest, status: 'connected', canSignIn: false, canSignInAgain: server.account !== undefined, tools: health.tools, beluga: accountOf(server) };
  if (health.is === 'needs-auth') return { ...rest, status: 'needs-auth', canSignIn: true, beluga: accountOf(server) };
  return { ...row, beluga: { ...accountOf(server), resting: true } };
}

const accountOf = ({ account }: McpServer): NonNullable<McpServerRow['beluga']> => (account ? { account } : {});
const runtimeIn = (asked: string | undefined): Runtime | undefined => (asked === 'claude' || asked === 'codex' ? asked : undefined);
const isCalled = (s: McpServer, name: string, runtime: Runtime | undefined): boolean => s.name === name && (runtime === undefined || s.runtime === runtime);
/** A web server whose sign-in Beluga can keep. A project's own stays with its agent: others may write to its files. */
const mayShare = (s: McpServer): boolean => !s.off && s.from !== 'project' && (s.reach.kind === 'http' || s.reach.kind === 'sse') && !hasOwnKey(s.reach);

function addressOf(server: McpServer | undefined): string | undefined {
  const reach = server?.reach;
  return reach?.kind === 'http' || reach?.kind === 'sse' ? reach.url : undefined;
}
