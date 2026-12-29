import type { GatewayRun, MountedGateway, OpenGateway, PassedCalls } from '../agent/mcp-gateway.js';
import type { Relay } from './adapters/relay.js';
import type { ServerConnections } from './connections.js';
import { hasOwnKey, type McpServer, sameServer } from './domain/server.js';
import { ServerError } from './ports/server-link.js';

/**
 * Your agents reach a server through Beluga when you signed in to it through Beluga, or when only
 * another computer of yours has it. In a run, Beluga's connection then takes the place of the agent's
 * own copy, but only while it is healthy: signed in, answering now, and with tools. Otherwise the agent
 * keeps its copy, as it does for every other server. Its settings are never changed.
 */

export interface GatewayDeps {
  readonly on: () => boolean;
  readonly connections: () => ServerConnections | undefined;
  /** Beluga's sign-in for this address, when there is one. */
  readonly account: (url: string) => { readonly id: string; readonly name: string } | undefined;
  /** The servers this run's agent would start itself, with its own limits on them, and those of your other computers. */
  readonly copiesFor: (run: GatewayRun) => Promise<readonly McpServer[]>;
  readonly relay: Pick<Relay, 'mount'>;
  readonly slowMs?: number;
}

/** A run waits this long for a server, all of them at once. */
const SLOW_MS = 5_000;

/** How Beluga's connection to a server is now. Anything but 'ok' leaves the server with its agent. */
export type Health = { readonly is: 'ok'; readonly tools: number } | { readonly is: 'needs-auth' | 'slow' | 'no-tools' } | { readonly is: 'failed'; readonly words: string };

export class McpGateway {
  /** Didn't answer in time: not waited for again until it did. */
  private readonly slow = new Set<string>();

  constructor(private readonly deps: GatewayDeps) {}

  /** For a run of yours, before its agent starts. Undefined: the agent keeps all its servers. */
  readonly open: OpenGateway = async (run: GatewayRun, calls: PassedCalls): Promise<MountedGateway | undefined> => {
    const connections = this.deps.connections();
    if (!this.deps.on() || !connections) return undefined;
    const ours = (await this.deps.copiesFor(run)).flatMap((copy) => this.throughBeluga(copy) ?? []);
    const looked = await Promise.all(ours.map(async (server) => ({ server, health: await this.health(server) })));
    // Turned off meanwhile.
    if (!this.deps.on() || this.deps.connections() !== connections) return undefined;
    const served = looked.filter((l) => l.health.is === 'ok').map(({ server }) => ({ name: server.name, server }));
    return served.length ? this.deps.relay.mount(served, calls) : undefined;
  };

  /** The server as Beluga connects to it; undefined: it is the agent's own business. */
  throughBeluga(copy: McpServer): McpServer | undefined {
    const { reach } = copy;
    if (copy.off || copy.from === 'project' || (reach.kind !== 'http' && reach.kind !== 'sse') || hasOwnKey(reach)) return undefined;
    const account = this.deps.account(reach.url);
    return account ? { ...copy, account: { id: account.id, name: account.name } } : copy.from === 'computer' ? copy : undefined;
  }

  /** Asks it now. A slow one goes on answering behind whoever waited. */
  async health(server: McpServer): Promise<Health> {
    const connections = this.deps.connections();
    if (!connections) return { is: 'slow' };
    const key = sameServer(server);
    const asked = connections.check(server).then((tools): Health => (tools.length ? { is: 'ok', tools: tools.length } : { is: 'no-tools' }), healthIn);
    void asked.then((h) => h.is !== 'slow' && this.slow.delete(key));
    if (this.slow.has(key)) return { is: 'slow' };
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<Health>((resolve) => (timer = setTimeout(() => resolve({ is: 'slow' }), this.deps.slowMs ?? SLOW_MS)));
    const health = await Promise.race([asked, late]).finally(() => clearTimeout(timer));
    if (health.is === 'slow') this.slow.add(key);
    return health;
  }
}

function healthIn(err: unknown): Health {
  if (!(err instanceof ServerError)) return { is: 'failed', words: err instanceof Error ? err.message : String(err) };
  if (err.problem === 'needs-auth') return { is: 'needs-auth' };
  return err.problem === 'timeout' ? { is: 'slow' } : { is: 'failed', words: err.message };
}
