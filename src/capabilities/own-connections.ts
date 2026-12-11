import type { ConnectionRow, ConnectionsView } from '../shared/capabilities.js';
import type { McpSignIn } from '../shared/mcp.js';
import { CapabilityCatalog, type CatalogSources, type Connection } from './catalog.js';
import { type ConnectionTimes, ServerConnections } from './connections.js';
import { webAddress } from './domain/server.js';
import type { OpenLink } from './ports/server-link.js';
import type { SignIns } from './sign-ins.js';

/**
 * Beluga's own connections, as the experiment switches them: nothing exists until it's on, and
 * turning it off ends all of it at once. Sign-ins stay until the owner removes them.
 */
export interface OwnConnectionsDeps {
  /** The experiment is on now. */
  readonly on: () => boolean;
  /** Told when `on` may have changed. Returns how to stop. */
  readonly watch: (listener: () => void) => () => void;
  /** Your projects' folders. */
  readonly folders: () => readonly string[];
  readonly signIns: SignIns;
  readonly sources: CatalogSources;
  readonly open: OpenLink;
  readonly times?: Partial<ConnectionTimes>;
}

interface Running {
  readonly connections: ServerConnections;
  readonly catalog: CapabilityCatalog;
  /** The servers as last listed: what a row's id stands for. */
  list: readonly Connection[];
}

export class OwnConnections {
  private running?: Running;
  private readonly stops: ReadonlyArray<() => void>;

  constructor(private readonly deps: OwnConnectionsDeps) {
    this.stops = [
      deps.watch(() => {
        if (this.running && !deps.on()) this.end();
      }),
      deps.signIns.onChange((url) => this.again(url)),
    ];
  }

  /** The list search and calls work from; undefined while the experiment is off. */
  get catalog(): CapabilityCatalog | undefined {
    return this.start()?.catalog;
  }

  async view(fresh?: boolean): Promise<ConnectionsView> {
    const { signIns } = this.deps;
    const now = this.start();
    const off: ConnectionsView = { on: false, rows: [], signIns: signIns.count, busy: false };
    if (!now) return off;
    const list = await now.catalog.servers(this.deps.folders(), fresh);
    // Turned off meanwhile.
    if (this.running !== now) return { ...off, signIns: signIns.count };
    now.list = list;
    if (fresh) for (const c of list) if (c.state.error) now.connections.reset(c.server);
    void now.catalog.warm(list.filter((c) => !c.server.off));
    const rows = list.map((c) => this.row({ ...c, state: now.connections.state(c.server) }));
    return { on: true, rows, signIns: signIns.count, busy: rows.some((r) => r.status === 'starting' || r.signingIn) };
  }

  async signIn(id: string, account?: string): Promise<McpSignIn> {
    const found = this.find(id);
    if (!found) return { error: 'That server isn’t in the list any more. Check again.' };
    return this.deps.signIns.start(found.server, account);
  }

  cancelSignIn(id: string): void {
    const url = addressOf(this.find(id));
    if (url) this.deps.signIns.cancel(url);
  }

  rename(account: string, name: string): boolean {
    return this.deps.signIns.rename(account, name);
  }

  remove(account: string): boolean {
    return this.deps.signIns.remove(account);
  }

  removeAll(): void {
    this.deps.signIns.removeAll();
  }

  /** Beluga is going away. */
  close(): void {
    for (const stop of this.stops) stop();
    this.end();
  }

  private start(): Running | undefined {
    if (!this.deps.on()) return undefined;
    if (!this.running) {
      const connections = new ServerConnections(this.deps.open, this.deps.times ? { times: this.deps.times } : {});
      this.running = { connections, catalog: new CapabilityCatalog(this.deps.sources, connections), list: [] };
    }
    return this.running;
  }

  private end(): void {
    this.deps.signIns.close();
    this.running?.connections.closeAll();
    this.running = undefined;
  }

  /** A sign-in there came, went or was refused: what was open with the old one closes. */
  private again(url: string): void {
    for (const c of this.running?.list ?? []) if (addressOf(c) && webAddress(addressOf(c)!) === url) this.running!.connections.reset(c.server);
  }

  private find(id: string): Connection | undefined {
    return this.running?.list.find((c) => c.id === id);
  }

  private row(c: Connection): ConnectionRow {
    const { state } = c;
    const url = addressOf(c);
    const signingIn = url !== undefined && this.deps.signIns.isWaiting(url);
    const signInError = url === undefined ? undefined : this.deps.signIns.lastError(url);
    return {
      id: c.id,
      name: c.name,
      sources: c.sources.map(({ runtime, from, where, off }) => ({ runtime, from, ...(where ? { where } : {}), ...(off ? { off } : {}) })),
      ...(c.server.account ? { account: c.server.account } : {}),
      status: state.status === 'idle' ? (state.tools ? 'ready' : 'starting') : state.status,
      ...(c.server.denied ? { denied: true as const } : {}),
      ...(state.status === 'failed' && state.error ? { error: state.error } : {}),
      ...(state.tools && state.status !== 'needs-auth' ? { tools: state.tools.length } : {}),
      canSignIn: url !== undefined && !c.server.off && (state.status === 'needs-auth' || Boolean(c.server.account)),
      ...(signingIn ? { signingIn: true as const } : {}),
      ...(signInError ? { signInError } : {}),
    };
  }
}

function addressOf(c: Connection | undefined): string | undefined {
  const reach = c?.server.reach;
  return reach?.kind === 'http' || reach?.kind === 'sse' ? reach.url : undefined;
}
