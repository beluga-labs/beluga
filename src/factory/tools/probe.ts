import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { MemberHome } from '../member-home.js';

/**
 * Whether a tool works there, by really asking it for its tools. What goes wrong is told in Beluga's
 * words only: an error of the server's, or of its program, may hold an address or a key.
 */

const PROBE_MS = 12_000;

/** `web`: its address at the relay. → undefined: it works; else why not. */
export async function probeTool(at: { readonly web: string } | { readonly command: string; readonly args: readonly string[]; readonly env: Readonly<Record<string, string>>; readonly home: MemberHome }, ms = PROBE_MS): Promise<string | undefined> {
  const client = new Client({ name: 'Beluga', version: '1' });
  let late = false;
  const timer = setTimeout(() => {
    late = true;
    void client.close().catch(() => undefined);
  }, ms);
  try {
    if ('web' in at) await client.connect(new StreamableHTTPClientTransport(new URL(at.web)), { timeout: ms });
    else {
      const { env, cwd } = at.home.launchAs({ ...getDefaultEnvironment(), ...at.env });
      await client.connect(new StdioClientTransport({ command: at.command, args: [...at.args], env: Object.fromEntries(Object.entries(env).flatMap(([k, v]) => (v === undefined ? [] : [[k, v]]))), cwd, stderr: 'ignore' }), { timeout: ms });
    }
    if (client.getServerCapabilities()?.tools) await client.listTools(undefined, { timeout: ms });
    return undefined;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return 'Its program isn’t installed there.';
    if (late || /timed? ?out/i.test(err instanceof Error ? err.message : '')) return 'It didn’t answer in time.';
    return 'web' in at ? 'Its server didn’t answer as a tool does.' : 'Its program stopped before it answered.';
  } finally {
    clearTimeout(timer);
    await client.close().catch(() => undefined);
  }
}
