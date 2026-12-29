import type { McpTools } from '../agent/types.js';
import type { ConnectionRow } from '../shared/capabilities.js';
import type { OwnConnections } from './own-connections.js';

/**
 * mcp_servers and mcp_sign_in where Beluga connects to your MCP servers: a server that Beluga isn't
 * signed in to is signed in there, once for all your agents and computers, not in one agent's copy.
 */

const WAIT_MS = 45_000;

const lacksSignIn = (r: ConnectionRow): boolean => r.status === 'needs-auth' && r.canSignIn;
const isCalled = (r: ConnectionRow, name: string): boolean => r.name === name || r.sources.some((s) => s.name === name);

export function mendingTools(base: McpTools, own: Pick<OwnConnections, 'view' | 'signIn' | 'signedIn'>, openPage: (url: string) => Promise<void>, waitMs = WAIT_MS): McpTools {
  const rows = async (): Promise<readonly ConnectionRow[]> => (await own.view().catch(() => undefined))?.rows ?? [];
  return {
    async servers() {
      const [said, list] = await Promise.all([base.servers(), rows()]);
      const lines = list.flatMap((r) =>
        lacksSignIn(r) ? [`${r.name}: Beluga needs a sign-in (mcp_sign_in): one for all the user's agents and computers`] : r.sources.every((s) => s.from === 'computer') && r.status !== 'off' ? [`${r.name}: from the user's computer ${r.sources[0]?.where ?? ''}, ${r.status === 'failed' ? `failed${r.error ? ` (${r.error})` : ''}` : 'connected'}`] : [],
      );
      return [said, ...lines].join('\n');
    },
    async signIn(name) {
      const row = (await rows()).find((r) => isCalled(r, name) && (lacksSignIn(r) || r.signingIn));
      if (!row) return base.signIn(name);
      let shown = '';
      if (!row.signingIn) {
        const started = await own.signIn(row.id, row.account?.id);
        if ('error' in started) return { ok: false, text: `Couldn’t start the sign-in to ${row.name}: ${started.error}` };
        if ('url' in started) shown = await openPage(started.url).then(() => 'Opened the page in the user’s browser. ', () => `Couldn’t open the browser: give the user this link to open: ${started.url} `);
      }
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<'waiting'>((resolve) => (timer = setTimeout(() => resolve('waiting'), waitMs)));
      const done = await Promise.race([own.signedIn(row.id), late]).finally(() => clearTimeout(timer));
      if (done === 'waiting') return { ok: true, text: `${shown}Still waiting for the user to finish signing in to ${row.name}: ask them to, then call mcp_sign_in again.` };
      if (!done) return { ok: false, text: `The sign-in to ${row.name} didn’t finish. Call mcp_sign_in again to start over.` };
      return { ok: true, text: `Signed in to ${row.name}, for all the user’s agents and computers. If its tools are here already, try the call again now. Else they load in the next message.` };
    },
  };
}
