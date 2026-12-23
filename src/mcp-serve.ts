import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';
import { patientFetch } from './capabilities/adapters/careful-fetch.js';

/** Beluga's word that the program behind this one ended (capabilities/adapters/relay.ts). */
export const ENDED = 'notifications/beluga/ended';

/**
 * `beluga mcp-serve <suite>`: one suite of Beluga's tools as a stdio MCP server, for a runtime that
 * mounts servers (agent/tool-host.ts). It only pipes: the tools run in the daemon, for the run the
 * token (BELUGA_TOOLS_TOKEN, never on the command line) names. Or one of your own servers through
 * Beluga (capabilities/adapters/relay.ts), `own`: its tools may work in silence for long, and when it
 * ends, this ends too.
 */
export async function serveStdio(suite: string, url: string, token: string, own = false): Promise<void> {
  const stdio = new StdioServerTransport();
  const remote = new StreamableHTTPClientTransport(new URL(`/mcp/${encodeURIComponent(suite)}`, url), { requestInit: { headers: { authorization: `Bearer ${token}` } }, ...(own ? { fetch: patientFetch() } : {}) });
  let ended!: () => void;
  const over = new Promise<void>((resolve) => (ended = resolve));
  stdio.onmessage = (msg: JSONRPCMessage) => {
    remote.send(msg).catch((err: unknown) => {
      // A request must still get an answer, or the agent waits on it forever.
      if ('id' in msg && 'method' in msg) void stdio.send({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: `Beluga's tools aren't reachable: ${err instanceof Error ? err.message : String(err)}` } });
    });
  };
  remote.onmessage = (msg) => {
    if (own && 'method' in msg && msg.method === ENDED) return ended();
    void stdio.send(msg);
  };
  await remote.start();
  await stdio.start();
  // The agent closed its end, or the server behind this one is gone: nothing more will come.
  await Promise.race([new Promise<void>((resolve) => process.stdin.once('end', resolve).once('close', resolve)), over]);
  await remote.close().catch(() => undefined);
}
