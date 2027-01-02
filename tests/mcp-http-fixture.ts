import { randomUUID } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { IncomingMessage, ServerResponse } from 'node:http';

export interface HttpFixture {
  readonly url: string;
  readonly origin: string;
  /** Headers of the requests it got, in order. */
  readonly seen: http.IncomingHttpHeaders[];
  /** Sessions open now. */
  readonly sessions: () => number;
  /** Forget every session, as a restarted server does. */
  readonly restart: () => void;
  readonly close: () => Promise<void>;
}

/** An MCP server over Streamable HTTP. `before` can answer a request itself (a sign-in, a 401): true when it did. `more` adds tools to each session. `instructions`: how to use it, told at `initialize`. */
export async function httpFixture(before?: (req: IncomingMessage, res: ServerResponse, origin: string) => boolean | Promise<boolean>, more?: (server: McpServer, authorization: string | undefined) => void, instructions?: string): Promise<HttpFixture> {
  const open = new Map<string, StreamableHTTPServerTransport>();
  const seen: http.IncomingHttpHeaders[] = [];
  let origin = '';
  const server = http.createServer((req, res) => {
    void (async () => {
      if (await before?.(req, res, origin)) return;
      seen.push(req.headers);
      const id = req.headers['mcp-session-id'];
      const known = typeof id === 'string' ? open.get(id) : undefined;
      if (known) return known.handleRequest(req, res);
      if (id) return void res.writeHead(404).end();
      const transport: StreamableHTTPServerTransport = new StreamableHTTPServerTransport({ sessionIdGenerator: randomUUID, onsessioninitialized: (sid) => void open.set(sid, transport), onsessionclosed: (sid) => void open.delete(sid) });
      const made = makeServer(req.headers.authorization, instructions);
      more?.(made, req.headers.authorization);
      await made.connect(transport);
      await transport.handleRequest(req, res);
    })().catch(() => res.destroy());
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url: `${origin}/mcp`,
    origin,
    seen,
    sessions: () => open.size,
    restart: () => open.clear(),
    close: () => {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

function makeServer(authorization: string | undefined, instructions: string | undefined): McpServer {
  const server = new McpServer({ name: 'web-fixture', version: '1' }, { instructions });
  const text = (value: string): { content: Array<{ type: 'text'; text: string }> } => ({ content: [{ type: 'text', text: value }] });
  server.registerTool('whoami', { description: 'Who is signed in' }, () => text(authorization ?? 'nobody'));
  server.registerTool('grow', { description: 'Adds a tool' }, () => {
    server.registerTool('late', { description: 'Came later' }, () => text('late'));
    return text('grown');
  });
  return server;
}
