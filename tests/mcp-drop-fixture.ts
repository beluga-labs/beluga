import http from 'node:http';
import type { AddressInfo } from 'node:net';

/** How the server loses an answer, by the tool that is called. `fine` and `resumed` don't lose it. */
export const DROPS = ['reset', 'end', 'cut', 'refused', 'gone', 'forgotten'] as const;
export const DROP_TOOLS = [...DROPS, 'resumed', 'fine'].map((name) => ({ name, inputSchema: { type: 'object', properties: {} } }));

export interface DropFixture {
  readonly url: string;
  /** The same tools over the older HTTP+SSE, where every answer comes on one stream. */
  readonly sse: string;
  /** The tools it was asked to run. */
  readonly ran: string[];
  readonly close: () => Promise<void>;
}

type Message = { readonly id?: number | string; readonly method?: string; readonly params?: { readonly name?: string } };

/** An MCP server whose connection drops in the middle of an answer. It has no SDK in it: that one always answers. */
export async function dropFixture(): Promise<DropFixture> {
  const ran: string[] = [];
  /** What an ended stream was about, by the id of its last event. */
  const left = new Map<string, { readonly msg: Message; readonly tool: string }>();
  const sessions = new Map<string, { readonly out: http.ServerResponse; greeted: boolean }>();
  let ids = 0;
  const event = (data: unknown, id?: string): string => `${id ? `id: ${id}\nretry: 10\n` : ''}data: ${data === '' ? '' : JSON.stringify(data)}\n\n`;
  const text = (value: string): unknown => ({ content: [{ type: 'text', text: value }] });
  const answer = ({ id, method, params }: Message): unknown => ({
    jsonrpc: '2.0',
    id,
    result: method === 'initialize' ? { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'drops', version: '1' } } : method === 'tools/list' ? { tools: DROP_TOOLS } : text(params?.name ?? ''),
  });
  const stream = (res: http.ServerResponse): void => res.writeHead(200, { 'content-type': 'text/event-stream' }).flushHeaders();

  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req as AsyncIterable<Buffer>) chunks.push(chunk);
    const msg = JSON.parse(Buffer.concat(chunks).toString() || '{}') as Message;
    const { pathname, searchParams } = new URL(req.url!, 'http://x');
    if (req.method === 'DELETE') return void res.writeHead(200).end();
    if (pathname === '/sse') {
      const id = String(++ids);
      sessions.set(id, { out: res, greeted: false });
      stream(res);
      return void res.write(`event: endpoint\ndata: /post?s=${id}\n\n`);
    }
    if (msg.method === 'tools/call') ran.push(msg.params!.name!);
    if (pathname === '/post') {
      const session = sessions.get(searchParams.get('s')!)!;
      session.greeted ||= msg.method === 'initialize';
      res.writeHead(202).end();
      if (msg.id === undefined) return;
      if (!session.greeted) return void session.out.write(event({ jsonrpc: '2.0', id: msg.id, error: { code: -32_002, message: 'Say hello first' } }));
      if (msg.params?.name === 'reset') return void session.out.destroy();
      if (msg.params?.name === 'forgotten') return;
      return void session.out.write(event(answer(msg)));
    }
    if (req.method === 'GET') {
      const was = left.get(String(req.headers['last-event-id']));
      if (!was || was.tool === 'refused') return void res.writeHead(405).end();
      if (was.tool === 'gone') return void res.writeHead(500).end();
      stream(res);
      return void res.end(was.tool === 'resumed' ? event(answer(was.msg), `${++ids}`) : ': nothing\n\n');
    }
    if (msg.id === undefined) return void res.writeHead(202).end();
    const tool = msg.method === 'tools/call' ? msg.params!.name! : 'fine';
    if (tool === 'fine') return void res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'one' }).end(JSON.stringify(answer(msg)));
    stream(res);
    if (tool === 'reset') return void res.write(': working\n\n', () => res.destroy());
    if (tool === 'end') return void res.end(': working\n\n');
    // Its last event is not whole.
    if (tool === 'cut') return void res.end(event(answer(msg)).slice(0, -9));
    const id = String(++ids);
    left.set(id, { msg, tool });
    res.end(event('', id));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url: `${origin}/mcp`,
    sse: `${origin}/sse`,
    ran,
    close: () => {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
