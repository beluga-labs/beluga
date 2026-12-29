import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { ErrorCode, isInitializeRequest, isJSONRPCErrorResponse, isJSONRPCNotification, isJSONRPCRequest, isJSONRPCResultResponse, type JSONRPCMessage, type JSONRPCRequest, type RequestId } from '@modelcontextprotocol/sdk/types.js';
import type { MountedGateway, PassedCalls, ServedServer } from '../../agent/mcp-gateway.js';
import type { ServeCommand } from '../../agent/tool-host.js';
import { ENDED } from '../../mcp-serve.js';
import { allowsTool, type McpServer } from '../domain/server.js';
import type { ServerError } from '../ports/server-link.js';
import type { LostAnswers } from './answer-streams.js';
import type { Way } from './mcp-link.js';

/**
 * Between an agent and a server of yours: every message goes on as it is, both ways, so the agent
 * talks to the server itself (its tools, its instructions, its errors, its questions). Beluga adds
 * its sign-in on the way there, takes its tokens out on the way back, and stops a call that the
 * run's approvals didn't let through.
 *
 * It listens on 127.0.0.1. Each run has a key of its own, good until the run ends. Another program can
 * find that key (an agent has it on its command line, or in a file). So the key counts for one session
 * with each server: the first one, which the agent opens as it starts, before its model can run anything.
 * What a later session calls is asked about, each time.
 *
 * A factory's runs go the same way (factory/tools/service.ts), each to its owner's servers there.
 */

export interface RelayServer {
  readonly name: string;
  readonly server: McpServer;
  /** Why this run can't use it now, asked at each request; undefined: it can. */
  readonly refuses?: () => { readonly status: 403 | 404; readonly words: string } | undefined;
}

/** How a run's agent is told its key: in a header, or in the address, for one that takes nothing else. */
export type KeyIn = 'header' | 'address';

export interface RelayDeps {
  readonly wayTo: (server: McpServer, lost: LostAnswers) => Way;
  /** For servers that are programs. Unset: this relay serves web servers alone. */
  readonly programs?: {
    /** Starts this Beluga's own `mcp-serve`, for an agent that keeps a server as a program. */
    readonly serve: ServeCommand;
    /** Where a run's key is kept for `mcp-serve`: agents may not read there, and a program's variables show in the list of processes. */
    readonly keys: string;
  };
  /** The server refused or failed while an agent used it. */
  readonly failed?: (server: McpServer, problem: ServerError) => void;
  /** How the agent can mend it by itself, said after the error. */
  readonly mends?: (to: RelayServer, problem: ServerError) => string | undefined;
}

interface Mounted {
  readonly list: readonly RelayServer[];
  /** Undefined: this run's agent doesn't tell Beluga which calls passed, so none is checked here. */
  calls?: PassedCalls;
  readonly pipes: Map<string, Pipe>;
  /** The servers whose first session is taken. */
  readonly begun: Set<RelayServer>;
}

/** The way opened for one run. */
export interface MountedRelay extends MountedGateway {
  /** From now on only calls that passed go through. */
  check(calls: PassedCalls): void;
}

const KEY = 'x-beluga-run';
const LOOPBACK = /^(127\.0\.0\.1|localhost|\[::1\])$/;
/** What an agent asks without anyone's yes: what there is, and how. Any other request could be a way around the approvals. */
const FREE = /^(initialize|ping|(tools|resources|resources\/templates|prompts)\/list|resources\/(un)?subscribe|prompts\/get|completion\/complete|logging\/setLevel|tasks\/(get|list|result|cancel))$/;
const ENDED_MS = 200;
/** A Beluga that was stopped at once leaves its runs' keys. They open nothing by then. */
const LEFT_MS = 7 * 86_400_000;
/** A server that forgot the session gets this long to give a new one. */
const HELLO_MS = 30_000;
/** One message at most (an image comes as base64). */
const BODY_MAX = 64 * 1024 * 1024;

export class Relay {
  private readonly runs = new Map<string, Mounted>();
  private readonly files = new Set<string>();
  private listening?: Promise<string>;
  private server?: http.Server;
  private readonly onExit = (): void => this.kill();

  constructor(private readonly deps: RelayDeps) {
    process.once('exit', this.onExit);
  }

  /** Open the way to these servers for one run. close() ends it, with every connection of the run. */
  async mount(list: readonly RelayServer[], calls?: PassedCalls, keyIn: KeyIn = 'header'): Promise<MountedRelay> {
    const base = await this.listen();
    const key = randomBytes(32).toString('hex');
    const run: Mounted = { list, ...(calls ? { calls } : {}), pipes: new Map(), begun: new Set() };
    this.runs.set(key, run);
    const { programs } = this.deps;
    const file = programs && list.some((s) => s.server.reach.kind === 'stdio') ? path.join(programs.keys, randomUUID()) : undefined;
    if (file) {
      const dir = path.dirname(file);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      dropLeft(dir);
      writeFileSync(file, key, { mode: 0o600, flag: 'wx' });
      this.files.add(file);
    }
    const served = (n: number): ServedServer => ({
      ...(keyIn === 'header' ? { url: `${base}/mcp/${n}`, headers: { [KEY]: key } } : { url: `${base}/t/${key}/${n}`, headers: {} }),
      ...(file && programs ? { program: { command: programs.serve.command, args: [...programs.serve.args, 'mcp-serve', String(n)], env: { BELUGA_TOOLS_URL: base, BELUGA_TOOLS_TOKEN_FILE: file } } } : {}),
    });
    return {
      servers: Object.fromEntries(list.map((s, n) => [s.name, served(n)])),
      check: (passed) => void (run.calls = passed),
      agentStarts: () => {
        for (const pipe of run.pipes.values()) pipe.first = false;
        run.begun.clear();
      },
      close: () => {
        this.runs.delete(key);
        if (file) this.forget(file);
        for (const pipe of run.pipes.values()) void pipe.close();
        run.pipes.clear();
      },
    };
  }

  /** End everything now, with every process it started. */
  kill(): void {
    process.off('exit', this.onExit);
    for (const run of this.runs.values()) for (const pipe of run.pipes.values()) pipe.kill();
    this.runs.clear();
    for (const file of this.files) this.forget(file);
    this.server?.closeAllConnections();
    this.server?.close();
    this.server = undefined;
    this.listening = undefined;
  }

  private forget(file: string): void {
    if (this.files.delete(file)) rmSync(file, { force: true });
  }

  private listen(): Promise<string> {
    this.listening ??= new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => void this.handle(req, res).catch(() => (res.headersSent ? res.destroy() : res.writeHead(500).end())));
      // An agent's own stream stays open while nothing happens.
      server.requestTimeout = 0;
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.unref();
        this.server = server;
        resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
      });
    });
    return this.listening;
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!fromHere(req)) return void res.writeHead(403).end();
    const [, inAddress, n] = /^\/(?:mcp|t\/([0-9a-f]{64}))\/(\d{1,4})$/.exec(req.url ?? '') ?? [];
    const run = this.runs.get(inAddress ?? keyOf(req) ?? '');
    const to = n === undefined ? undefined : run?.list[Number(n)];
    // Never 401: an agent would look for a sign-in here.
    if (!run || !to) return void res.writeHead(404).end();
    let body: unknown;
    if (req.method === 'POST') {
      try {
        body = JSON.parse(await textOf(req));
      } catch {
        return void res.writeHead(400).end();
      }
    }
    const no = to.refuses?.();
    if (no) return refuse(res, no.status, body, no.words);
    const id = req.headers['mcp-session-id'];
    const known = typeof id === 'string' ? run.pipes.get(id) : undefined;
    if (known) return known.agent.handleRequest(req, res, body);
    if (typeof id === 'string') return refuse(res, 404, body, 'Session not found');
    // A newer client first asks what the server can do, with no session: told no, it says hello as before.
    if (!isInitializeRequest(body)) return refuse(res, 400, body, 'Say initialize first');
    const pipe = new Pipe(to, run, this.deps, !run.begun.has(to));
    run.begun.add(to);
    await pipe.agent.handleRequest(req, res, body);
  }
}

/** One agent's session with one server. */
class Pipe {
  readonly agent: StreamableHTTPServerTransport;
  private way?: Way;
  private hello?: JSONRPCRequest;
  private greeted = false;
  /** The server forgot the session: nothing goes on before it has a new one. */
  private stale = false;
  private over = false;
  private again?: Promise<void>;
  /** Asked by the agent and not answered yet, with the mark its progress comes under. */
  private readonly asked = new Map<RequestId, unknown>();
  /** Answers to what the relay itself asked. */
  private readonly own = new Map<RequestId, (msg: JSONRPCMessage) => void>();

  constructor(
    private readonly to: RelayServer,
    private readonly run: Mounted,
    private readonly deps: RelayDeps,
    /** The agent's own, opened as it started. */
    public first: boolean,
  ) {
    this.agent = new StreamableHTTPServerTransport({
      sessionIdGenerator: randomUUID,
      onsessioninitialized: (id) => void run.pipes.set(id, this),
      onsessionclosed: () => void this.close(),
    });
    this.agent.onmessage = (msg) => void this.toServer(msg);
  }

  async close(): Promise<void> {
    if (!this.end()) return;
    await Promise.allSettled([this.agent.close(), this.way?.close()]);
  }

  kill(): void {
    if (this.end()) this.way?.kill();
  }

  private end(): boolean {
    if (this.over) return false;
    this.over = true;
    const { sessionId } = this.agent;
    if (sessionId) this.run.pipes.delete(sessionId);
    return true;
  }

  private async toServer(msg: JSONRPCMessage): Promise<void> {
    // A call without an id is no notification: it would pass by the approvals.
    if (isJSONRPCNotification(msg) && !msg.method.startsWith('notifications/')) return;
    if (isJSONRPCNotification(msg) && msg.method === 'notifications/cancelled') this.asked.delete(msg.params?.requestId as RequestId);
    if (isJSONRPCRequest(msg)) {
      const no = await this.refusal(msg).catch(() => 'Beluga could not ask about it.');
      if (no && msg.method === 'tools/call') return void this.agent.send({ jsonrpc: '2.0', id: msg.id, result: { isError: true, content: [{ type: 'text', text: no }] } }).catch(() => undefined);
      if (no) return this.fail(msg.id, no);
    }
    try {
      if (isJSONRPCRequest(msg)) {
        this.asked.set(msg.id, (msg.params?._meta as { progressToken?: unknown } | undefined)?.progressToken);
        if (msg.method === 'initialize') {
          this.hello = msg;
          await this.open();
        }
      }
      await this.send(msg);
    } catch (err) {
      const problem = this.way?.words(err, this.way.transport);
      if (problem) this.deps.failed?.(this.to.server, problem);
      if (isJSONRPCRequest(msg)) this.fail(msg.id, [problem?.message ?? 'Beluga could not reach the server.', problem && this.deps.mends?.(this.to, problem)].filter(Boolean).join(' '));
    }
  }

  /** Why this one doesn't go on; undefined: it does. */
  private async refusal({ method, params = {} }: JSONRPCRequest): Promise<string | undefined> {
    const { name, server } = this.to;
    const { calls } = this.run;
    if (method === 'tools/call') {
      const { name: tool, arguments: args, _meta: meta } = params as { name?: unknown; arguments?: unknown; _meta?: Record<string, unknown> };
      const id = meta?.['claudecode/toolUseId'];
      if (args !== undefined && (args === null || typeof args !== 'object' || Array.isArray(args))) return 'The arguments of a tool are an object.';
      if (typeof tool !== 'string' || !allowsTool(server, tool)) return `${String(tool)} on ${name} is turned off in your settings.`;
      return !calls || (await calls.may(name, tool, args, typeof id === 'string' ? id : undefined, !this.first)) ? undefined : 'Beluga stopped this call: it did not come through the approvals of this conversation. Call the tool itself.';
    }
    if (method === 'resources/read') {
      const uri = String((params as { uri?: unknown }).uri);
      // An app's page is the server's own, for its own tool.
      if (calls && !uri.startsWith('ui://') && !(await calls.mayRead(name, uri, !this.first))) return 'The owner of this computer said no.';
    } else if (!FREE.test(method)) return `Beluga doesn’t pass on ${method}.`;
    return undefined;
  }

  private async open(): Promise<void> {
    const way: Way = this.deps.wayTo(this.to.server, {
      lost: (id) => {
        // Not made again: the server may have done it.
        const message = 'The connection to the server ended before its answer came. It may have done what you asked.';
        if (this.asked.has(id)) this.fail(id, message);
        else this.own.get(id)?.({ jsonrpc: '2.0', id, error: { code: ErrorCode.ConnectionClosed, message } });
      },
      dropped: () => {
        if (this.way === way && this.greeted) this.stale = true;
      },
    });
    this.way = way;
    way.transport.onmessage = (msg: JSONRPCMessage) => void this.toAgent(msg).catch(() => undefined);
    way.transport.onerror = () => undefined;
    way.transport.onclose = () => {
      if (this.way !== way || this.over) return;
      // A program that ended: what waits for it hears so, and the agent's next message starts a new session.
      const over = (): void => {
        for (const id of [...this.asked.keys()]) this.fail(id, way.words(new Error('The server ended.'), way.transport).message);
        void this.close();
      };
      // Our mcp-serve, which stands for the program, ends first and without a word, as the program did: the agent then starts it again as it would its own copy.
      void this.agent.send({ jsonrpc: '2.0', method: ENDED }).catch(() => undefined).finally(() => setTimeout(over, ENDED_MS));
    };
    await way.transport.start();
  }

  private async send(msg: JSONRPCMessage): Promise<void> {
    if (this.over || !this.way) throw new Error('The connection is closed.');
    // The new session can end as it starts. Once more, then whoever asked hears so.
    for (let n = 0; (this.stale || this.again) && n < 2; n++) await this.renewed();
    if (this.stale) throw new Error('The server ended its new session.');
    const { way } = this;
    try {
      await way.transport.send(msg);
    } catch (err) {
      // The server forgot the session, as after a restart: said hello again, it takes the same message.
      if (!(err instanceof StreamableHTTPError && err.code === 404 && this.greeted)) throw err;
      if (this.way === way) this.stale = true;
      if (this.stale) await this.renewed();
      await this.way.transport.send(msg);
    }
  }

  /** Once for all that wait for it. It failed: whoever comes next tries again. */
  private renewed(): Promise<void> {
    this.again ??= this.renew().finally(() => (this.again = undefined));
    return this.again;
  }

  private async renew(): Promise<void> {
    const old = this.way?.transport;
    // Its end is not the end of the agent's session.
    if (old) old.onclose = () => undefined;
    void old?.close().catch(() => undefined);
    await this.open();
    const id = `beluga-${randomUUID()}`;
    let timer: NodeJS.Timeout | undefined;
    const answered = new Promise<JSONRPCMessage>((resolve, reject) => {
      this.own.set(id, resolve);
      timer = setTimeout(() => reject(new Error('The server did not answer in time.')), HELLO_MS);
    });
    answered.catch(() => undefined);
    try {
      await this.way!.transport.send({ ...this.hello!, id });
      const said = await answered;
      if (!isJSONRPCResultResponse(said)) throw new Error('The server refused a new session.');
      this.settle(said);
    } finally {
      clearTimeout(timer);
      this.own.delete(id);
    }
    this.stale = false;
    await this.way!.transport.send({ jsonrpc: '2.0', method: 'notifications/initialized' }).catch((err: unknown) => {
      this.stale = true;
      throw err;
    });
  }

  private async toAgent(raw: JSONRPCMessage): Promise<void> {
    const msg = this.way ? this.way.clean(raw) : raw;
    if (isJSONRPCResultResponse(msg) || isJSONRPCErrorResponse(msg)) {
      const mine = msg.id === undefined ? undefined : this.own.get(msg.id);
      if (mine) return void (this.own.delete(msg.id!), mine(msg));
      if (msg.id !== undefined) this.asked.delete(msg.id);
      if (msg.id === this.hello?.id && !this.greeted) this.settle(msg);
      return this.agent.send(msg);
    }
    const about = this.about(msg);
    await this.agent.send(msg, about === undefined ? {} : { relatedRequestId: about });
  }

  /** It said hello: from now on it hears which version of the protocol it chose. */
  private settle(msg: JSONRPCMessage): void {
    if (!isJSONRPCResultResponse(msg)) return;
    this.greeted = true;
    const version = (msg.result as { protocolVersion?: unknown }).protocolVersion;
    const { transport } = this.way!;
    if (typeof version === 'string' && 'setProtocolVersion' in transport) transport.setProtocolVersion(version);
  }

  /** The agent's request that a message of the server's own belongs to: it goes out beside its answer. */
  private about(msg: JSONRPCMessage): RequestId | undefined {
    const token = isJSONRPCNotification(msg) && msg.method === 'notifications/progress' ? msg.params?.progressToken : undefined;
    if (token !== undefined) return [...this.asked].find(([, t]) => t === token)?.[0];
    return isJSONRPCRequest(msg) && this.asked.size === 1 ? [...this.asked.keys()][0] : undefined;
  }

  private fail(id: RequestId, message: string): void {
    this.asked.delete(id);
    void this.agent.send({ jsonrpc: '2.0', id, error: { code: ErrorCode.InternalError, message } }).catch(() => undefined);
  }
}

function dropLeft(dir: string): void {
  for (const name of readdirSync(dir)) {
    const file = path.join(dir, name);
    try {
      if (Date.now() - statSync(file).mtimeMs > LEFT_MS) rmSync(file, { force: true });
    } catch {
      // Gone already.
    }
  }
}

/** From a program on this computer: a web page's request has an Origin, or a Host that only its name server leads here. */
function fromHere(req: http.IncomingMessage): boolean {
  if (!LOOPBACK.test((req.headers.host ?? '').replace(/:\d+$/, ''))) return false;
  const { origin } = req.headers;
  return origin === undefined || (URL.canParse(origin) && LOOPBACK.test(new URL(origin).hostname));
}

function keyOf(req: http.IncomingMessage): string | undefined {
  const own = req.headers[KEY];
  // Our own mcp-serve brings it this way. An agent may still send the server's old header there.
  return typeof own === 'string' ? own : /^Bearer ([0-9a-f]{64})$/.exec(req.headers.authorization ?? '')?.[1];
}

function refuse(res: http.ServerResponse, status: number, body: unknown, message: string): void {
  const id = isJSONRPCRequest(body) ? body.id : null;
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id, error: { code: status === 404 ? -32_001 : ErrorCode.InvalidRequest, message } }));
}

async function textOf(req: http.IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > BODY_MAX) throw new Error('too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}
