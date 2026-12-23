import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport, SseError } from '@modelcontextprotocol/sdk/client/sse.js';
import { StreamableHTTPClientTransport, StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { FetchLike, Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { CallToolResultSchema, ErrorCode, McpError, ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { hasOwnKey, type McpServer, type Reach, secretsOf } from '../domain/server.js';
import { type LinkEvents, type OpenLink, ServerError, type ServerLink, type ServerTool, type ToolAnswer } from '../ports/server-link.js';
import { withoutKnown, withoutSecrets } from '../domain/words.js';
import { type LostAnswers, RESUMES, watchRequests, watchSession } from './answer-streams.js';
import { carefulFetch } from './careful-fetch.js';
import { StdioTransport } from './stdio-transport.js';

/** Connects to a server with the MCP SDK: its process, Streamable HTTP or SSE. */

export interface McpLinkOptions {
  /** The variables a server's process gets: Beluga's own environment with the owner's saved ones over it. */
  readonly vars: (folder: string) => Readonly<Record<string, string | undefined>>;
  /** Where a server with no folder of its own runs. */
  readonly home: string;
  /** Beluga's sign-in for a web server, when it has one. */
  readonly fetchFor?: (server: McpServer) => FetchLike | undefined;
  /** The tokens of that sign-in: nothing the server sends may carry them further, to a screen, an agent or a trace. */
  readonly secretsFor?: (server: McpServer) => readonly string[];
}

/** What Codex gives a server besides its own settings: what any program needs, never your keys. */
const FEW = ['HOME', 'LOGNAME', 'PATH', 'SHELL', 'USER', 'LANG', 'LC_ALL', 'TERM', 'TMPDIR', 'TZ', 'APPDATA', 'COMSPEC', 'HOMEDRIVE', 'HOMEPATH', 'LOCALAPPDATA', 'PATHEXT', 'PROCESSOR_ARCHITECTURE', 'PROGRAMDATA', 'PROGRAMFILES', 'SYSTEMDRIVE', 'SYSTEMROOT', 'TEMP', 'TMP', 'USERNAME', 'USERPROFILE', 'WINDIR'];
const PAGES_MAX = 100;
const WORDS_MAX = 300;
/** A web server gets this long to hear that the session is over. */
const GOODBYE_MS = 2_000;
/** The caller's signal is what limits a request: the SDK's own 60 s must not come first. */
const NO_LIMIT = 2 ** 31 - 1;

export type Clean = <T>(value: T) => T;
type WebTransport = StreamableHTTPClientTransport | SSEClientTransport;

export function mcpLinks(opts: McpLinkOptions): OpenLink {
  return async (server, events, signal) => {
    signal.throwIfAborted();
    const { transport, words, clean, kill } = wayTo(server, opts);
    const client = new Client({ name: 'beluga', title: 'Beluga', version: '1' });
    signal.addEventListener('abort', kill, { once: true });
    try {
      await Promise.race([client.connect(transport, { signal, timeout: NO_LIMIT }), aborted(signal)]);
    } catch (err) {
      kill();
      throw words(err, transport);
    } finally {
      signal.removeEventListener('abort', kill);
    }
    return linkOf(client, transport, events, kill, words, clean);
  };
}

/** A way to a server that isn't open yet, with what every use of it needs. */
export interface Way {
  readonly transport: StdioTransport | WebTransport;
  readonly words: (err: unknown, transport?: Transport) => ServerError;
  readonly clean: Clean;
  /** Ends it and all it started, now. */
  readonly kill: () => void;
  /** Says goodbye first. */
  readonly close: () => Promise<void>;
}

/** `lost` hears of a web server's answers that can't come any more. A program's end is its transport's onclose. */
export function wayTo(server: McpServer, opts: McpLinkOptions, lost?: LostAnswers): Way {
  const transport = transportFor(server, opts, lost);
  return {
    transport,
    words: (err, at) => plainError(err, at, hasOwnKey(server.reach), [...secretsOf(server.reach), ...(opts.secretsFor?.(server) ?? [])]),
    // A careless server repeats the token it was sent. Asked for each answer, as a call can bring a new one.
    clean: (value) => withoutKnown(value, opts.secretsFor?.(server) ?? []),
    kill: () => {
      if (transport instanceof StdioTransport) transport.kill();
      else void transport.close().catch(() => undefined);
    },
    close: async () => {
      if (transport instanceof StreamableHTTPClientTransport) await within(GOODBYE_MS, transport.terminateSession());
      await transport.close().catch(() => undefined);
    },
  };
}

function linkOf(client: Client, transport: Transport, events: LinkEvents, kill: () => void, words: (err: unknown, transport?: Transport) => ServerError, clean: Clean): ServerLink {
  client.onclose = () => events.closed();
  client.setNotificationHandler(ToolListChangedNotificationSchema, () => events.toolsChanged());
  const instructions = clean(client.getInstructions());
  return {
    ...(instructions ? { instructions } : {}),
    async tools(signal) {
      if (!client.getServerCapabilities()?.tools) return [];
      const out: ServerTool[] = [];
      try {
        let cursor: string | undefined;
        for (let page = 0; page < PAGES_MAX; page++) {
          const res = await client.listTools(cursor ? { cursor } : {}, { signal, timeout: NO_LIMIT });
          out.push(...(res.tools as ServerTool[]));
          cursor = res.nextCursor;
          if (!cursor) break;
        }
      } catch (err) {
        throw words(err, transport);
      }
      return clean(out);
    },
    async call(tool, args, signal) {
      try {
        // Not client.callTool: it refuses an answer that doesn't fit the tool's own output schema, which is the agent's to judge.
        return clean((await client.request({ method: 'tools/call', params: { name: tool, arguments: { ...args } } }, CallToolResultSchema, { signal, timeout: NO_LIMIT })) as ToolAnswer);
      } catch (err) {
        // The server's own refusal (bad arguments, no such tool) is an answer. The connection is fine.
        if (err instanceof McpError && err.code !== ErrorCode.ConnectionClosed && err.code !== ErrorCode.RequestTimeout && !signal.aborted) return { isError: true, content: [{ type: 'text', text: clean(err.message) }] };
        throw words(err, transport);
      }
    },
    async close() {
      if (transport instanceof StreamableHTTPClientTransport) await within(GOODBYE_MS, transport.terminateSession());
      await client.close().catch(() => undefined);
    },
    kill,
  };
}

function transportFor(server: McpServer, opts: McpLinkOptions, lost?: LostAnswers): StdioTransport | WebTransport {
  const { reach } = server;
  if (reach.kind === 'stdio') {
    const cwd = reach.cwd ?? opts.home;
    return new StdioTransport({ command: reach.command, args: reach.args, cwd, env: processEnv(reach, reach.given ?? opts.vars(cwd)) });
  }
  if (reach.kind === 'unsupported') throw new ServerError('failed', reach.why);
  if (!URL.canParse(reach.url)) throw new ServerError('failed', 'Its address isn’t a web address. Check it in your agent’s settings.');
  const requestInit = { headers: { ...reach.headers } };
  const fetch = opts.fetchFor?.(server) ?? carefulFetch({ own: Object.keys(reach.headers) });
  if (reach.kind === 'sse') return new SSEClientTransport(new URL(reach.url), { requestInit, fetch: lost ? watchSession(fetch, lost) : fetch });
  return new StreamableHTTPClientTransport(new URL(reach.url), { requestInit, fetch: lost ? watchRequests(fetch, lost) : fetch, reconnectionOptions: RESUMES });
}

function processEnv(reach: Extract<Reach, { kind: 'stdio' }>, vars: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const base = Object.entries(vars).filter((e): e is [string, string] => e[1] !== undefined && (reach.inherits === 'all' || FEW.includes(e[0].toUpperCase())));
  return { ...Object.fromEntries(base), ...reach.env };
}

/** The error in words the owner can read: what the server said, with no key in it. */
function plainError(err: unknown, transport: Transport | undefined, ownKey: boolean, secrets: readonly string[]): ServerError {
  if (err instanceof ServerError) return err;
  const code = err instanceof StreamableHTTPError || err instanceof SseError ? err.code : undefined;
  if (err instanceof UnauthorizedError || code === 401) return ownKey ? new ServerError('failed', KEY_REFUSED) : new ServerError('needs-auth', 'It needs you to sign in.');
  const cause = err instanceof Error && err.cause instanceof Error ? err.cause.message : undefined;
  const raw = err instanceof Error ? err.message : String(err);
  const said = transport instanceof StdioTransport ? transport.lastWords : undefined;
  const missing = (err as NodeJS.ErrnoException | undefined)?.code === 'ENOENT' ? 'Its program wasn’t found on this computer.' : undefined;
  const text = missing ?? [raw, cause ?? said].filter(Boolean).join(': ');
  return new ServerError('failed', cut(withoutSecrets(text, secrets)));
}

/** Signing in wouldn't help: every request brings the key in its settings. */
const KEY_REFUSED = 'It refused the key in your agent’s settings (the Authorization header). Change the key there.';

const cut = (text: string): string => (text.length > WORDS_MAX ? `${text.slice(0, WORDS_MAX - 1)}…` : text);
const aborted = (signal: AbortSignal): Promise<never> => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));

async function within(ms: number, work: Promise<unknown>): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([work.catch(() => undefined), new Promise((resolve) => (timer = setTimeout(resolve, ms)))]);
  clearTimeout(timer);
}
