import { randomBytes } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import type { HomeOwner } from '../member-home.js';
import type { SavedTool } from './book.js';

/**
 * The door between a run on a factory and the web tools it may use. A run gets an address on this
 * computer, good for that run alone (`/t/<its token>/<tool>`); the door sends each request on to that
 * one server and adds the sign-in. So no run, command or log there ever has a token, and it is the same
 * for every agent. When the run ends the address is dead, and what still streams stops.
 *
 * Only what MCP over HTTP needs passes, both ways: named headers, never the caller's Authorization and
 * never the server's sign-in questions (the owner signs in from their app, not the run).
 */

const MAX_BODY = 16 * 1024 * 1024;
const TO_SERVER = /^(accept|content-type|last-event-id|mcp-[a-z-]+)$/;
const TO_RUN = /^(content-type|cache-control|retry-after|mcp-[a-z-]+)$/;
const METHODS: ReadonlySet<string> = new Set(['GET', 'POST', 'DELETE']);
const LOOPBACK = /^(127\.0\.0\.1|localhost|\[::1\])$/;

export interface DoorTool {
  readonly owner: HomeOwner;
  readonly tool: SavedTool;
}

export interface DoorDeps {
  /** The headers a request to it carries now: its values and its sign-in. `refused`: the token it just turned down. Undefined: not signed in. */
  readonly headers: (t: DoorTool, refused?: string) => Promise<{ readonly headers: Readonly<Record<string, string>>; readonly bearer?: string } | undefined>;
  /** Still set up and on: one removed or turned off while a run goes on is gone for it too. */
  readonly stands: (t: DoorTool) => boolean;
  /** Its server took none of it: the owner has to sign in. */
  readonly refused: (t: DoorTool) => void;
  /** It answered. */
  readonly answered?: (t: DoorTool) => void;
}

export interface OpenDoor {
  url(name: string): string;
  close(): void;
}

interface Run {
  readonly tools: ReadonlyMap<string, DoorTool>;
  readonly may: (t: DoorTool) => boolean;
  readonly going: Set<() => void>;
}

export class ToolDoor {
  private readonly runs = new Map<string, Run>();
  private listening?: Promise<number>;
  private server?: http.Server;

  constructor(private readonly deps: DoorDeps) {}

  /** `may`: asked at each request (a turn another member joined no longer uses this one's tools). */
  async open(tools: ReadonlyMap<string, DoorTool>, may: (t: DoorTool) => boolean = () => true): Promise<OpenDoor> {
    const port = await this.listen();
    const token = randomBytes(32).toString('hex');
    const run: Run = { tools, may, going: new Set() };
    this.runs.set(token, run);
    return {
      url: (name) => `http://127.0.0.1:${port}/t/${token}/${name}`,
      close: () => {
        this.runs.delete(token);
        for (const stop of [...run.going]) stop();
      },
    };
  }

  stop(): void {
    for (const run of this.runs.values()) for (const stop of [...run.going]) stop();
    this.runs.clear();
    this.server?.close();
    this.server = undefined;
    this.listening = undefined;
  }

  private listen(): Promise<number> {
    this.listening ??= new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        this.handle(req, res).catch(() => (res.headersSent ? res.destroy() : say(res, 502, 'The tool couldn’t be reached.')));
      });
      // A tool may take long to answer, and a stream may be quiet for long.
      server.requestTimeout = 0;
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.unref();
        this.server = server;
        resolve((server.address() as AddressInfo).port);
      });
    });
    return this.listening;
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!fromHere(req)) return say(res, 403, 'Only this computer.');
    const [, token, name] = /^\/t\/([0-9a-f]{64})\/([A-Za-z0-9_-]{1,60})$/.exec(req.url ?? '') ?? [];
    const run = token ? this.runs.get(token) : undefined;
    const t = name ? run?.tools.get(name) : undefined;
    if (!run || !t || !this.deps.stands(t)) return say(res, 404, 'No such tool for this run.');
    if (!run.may(t)) return say(res, 403, 'Another person joined this turn, so their tools are not used in it any more.');
    if (!METHODS.has(req.method ?? '')) return say(res, 405, 'Not allowed.');
    const body = await readBody(req);
    if (!body) return say(res, 413, 'Too big.');
    const first = await this.deps.headers(t);
    if (!first) return this.signIn(t, res);
    let answer = await this.send(run, t, req, body, first.headers, res);
    if (answer?.statusCode === 401) {
      answer.resume();
      const again = first.bearer === undefined ? undefined : await this.deps.headers(t, first.bearer);
      if (!again?.bearer) return this.signIn(t, res);
      answer = await this.send(run, t, req, body, again.headers, res);
      if (answer?.statusCode === 401) {
        answer.resume();
        return this.signIn(t, res);
      }
    }
    if (!answer) return;
    const status = answer.statusCode ?? 502;
    if (status >= 300 && status < 400) {
      answer.resume();
      return say(res, 502, 'The tool’s server sent the request somewhere else. Its address may have changed.');
    }
    this.deps.answered?.(t);
    res.writeHead(status, picked(answer.headers, TO_RUN));
    res.flushHeaders();
    answer.on('error', () => res.destroy());
    answer.on('aborted', () => res.destroy());
    answer.pipe(res);
  }

  private signIn(t: DoorTool, res: http.ServerResponse): void {
    this.deps.refused(t);
    // Not a 401: the agent would try to sign in by itself.
    say(res, 502, `${t.tool.label} needs its owner to sign in, in Beluga.`);
  }

  /** One request to exactly the address that was set up. No redirect is followed: it would take the sign-in along. */
  private send(run: Run, t: DoorTool, req: http.IncomingMessage, body: Buffer, own: Readonly<Record<string, string>>, res: http.ServerResponse): Promise<http.IncomingMessage | undefined> {
    if (t.tool.config.kind !== 'web') return Promise.resolve(void say(res, 404, 'No such tool for this run.'));
    const url = new URL(t.tool.config.url);
    return new Promise((resolve, reject) => {
      const headers = { ...picked(req.headers, TO_SERVER), 'user-agent': 'Beluga', ...own, ...(body.length ? { 'content-length': String(body.length) } : {}) };
      const out = (url.protocol === 'https:' ? https : http).request(url, { method: req.method, headers }, resolve);
      const stop = (): void => {
        run.going.delete(stop);
        out.destroy();
        res.destroy();
      };
      run.going.add(stop);
      out.on('error', reject);
      out.on('close', () => run.going.delete(stop));
      // The agent let go of it.
      res.on('close', () => out.destroy());
      out.end(body);
    });
  }
}

/** A request a program on this computer made: a web page's has an Origin, or a Host that only its name server leads here. */
function fromHere(req: http.IncomingMessage): boolean {
  const host = (req.headers.host ?? '').replace(/:\d+$/, '');
  if (!LOOPBACK.test(host)) return false;
  const { origin } = req.headers;
  if (origin === undefined) return true;
  try {
    return LOOPBACK.test(new URL(origin).hostname);
  } catch {
    return false;
  }
}

const picked = (headers: http.IncomingHttpHeaders, allowed: RegExp): Record<string, string> => Object.fromEntries(Object.entries(headers).flatMap(([k, v]) => (v !== undefined && allowed.test(k) ? [[k, Array.isArray(v) ? v.join(', ') : v]] : [])));

function say(res: http.ServerResponse, status: number, words: string): void {
  if (res.headersSent) return void res.destroy();
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' }).end(words);
}

async function readBody(req: http.IncomingMessage): Promise<Buffer | undefined> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) return undefined;
    parts.push(chunk as Buffer);
  }
  return Buffer.concat(parts);
}
