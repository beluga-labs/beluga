import path from 'node:path';
import os from 'node:os';
import { belugaHome } from '../core/home.js';
import type { Session } from '../core/session.js';
import type { Store } from '../core/store.js';
import { experimentOn } from '../shared/experiments.js';
import { claudeServers } from './adapters/claude-servers.js';
import { mcpLinks } from './adapters/mcp-link.js';
import { ownerSources } from './adapters/owner-sources.js';
import { SIGN_IN_FILE, SignInFile } from './adapters/sign-in-file.js';
import type { CatalogSources } from './catalog.js';
import { DEMO_SERVERS, demoLinks } from './demo-connections.js';
import { OwnConnections } from './own-connections.js';
import type { OpenLink } from './ports/server-link.js';
import { SignIns } from './sign-ins.js';

/** Beluga's own connections to your MCP servers, held by the daemon. */

const running = new WeakMap<object, OwnConnections>();

/** Beluga's own connections to your MCP servers (Settings › Experimental). */
export function ownConnectionsOf(session: object): OwnConnections {
  const here = running.get(session);
  if (!here) throw new Error('Beluga’s own connections live in the Beluga desktop app (its daemon).');
  return here;
}

interface Host {
  readonly session: Pick<Session, 'backend' | 'env'>;
  readonly store: Store;
  readonly demo: boolean;
}

export function launchCapabilities(host: Host): () => void {
  const own = host.demo ? demoConnections(host) : yourConnections(host);
  running.set(host.session, own);
  return () => {
    own.close();
    running.delete(host.session);
  };
}

function yourConnections(host: Host): OwnConnections {
  const signIns = new SignIns(new SignInFile(path.join(belugaHome(), SIGN_IN_FILE)));
  const vars = (folder: string): NodeJS.ProcessEnv => ({ ...process.env, ...host.session.env.envFor({ dir: folder }, { claude: true }) });
  const home = os.homedir();
  return ownConnections(host, signIns, ownerSources({ agent: () => host.session.backend, vars, home, accounts: (url) => signIns.accounts(url) }), mcpLinks({ vars, home, fetchFor: (s) => signIns.fetchFor(s), secretsFor: (s) => signIns.secretsFor(s) }));
}

/** Beside the made-up servers, those a test writes in a home of the demo's own. Never yours. */
function demoConnections(host: Host): OwnConnections {
  const home = path.join(belugaHome(), 'demo-agents');
  const signIns = new SignIns(new SignInFile(path.join(home, SIGN_IN_FILE)));
  return ownConnections(host, signIns, {
    servers: async () => [...DEMO_SERVERS, ...claudeServers(undefined, { vars: {}, home, managed: path.join(home, 'managed.json') })],
    accounts: (url) => signIns.accounts(url),
  }, demoLinks(mcpLinks({ vars: () => process.env, home, fetchFor: (s) => signIns.fetchFor(s), secretsFor: (s) => signIns.secretsFor(s) })));
}

function ownConnections(host: Host, signIns: SignIns, sources: CatalogSources, open: OpenLink): OwnConnections {
  return new OwnConnections({
    on: () => experimentOn(host.store.getState().prefs.experiments, 'capabilities'),
    watch: (listener) => host.store.subscribe(listener),
    folders: () => host.store.getState().projects.filter((p) => p.root).map((p) => p.root),
    signIns,
    sources,
    open,
  });
}
