/// <reference path="./modules.d.ts" />
import b4a from 'b4a';
import { MAX_WEB_STREAMS, WEB_WINDOW } from './protocol.js';
import { type MediaSocket, parseHead } from './media-stream.js';

/**
 * Full Beluga on the phone (BLG-2000, docs/companion.md): the computer's own web page in a web view, through the
 * link. A web view can only load addresses, so the link worklet listens on the phone's loopback and hands each
 * connection on as it is, bytes for bytes, to the computer's end of the link (full-door.ts), which answers it with
 * its web port's server. HTTP and the socket both just work, and nothing here reads what passes.
 *
 * Who may connect: only this app's web view. Any app on the phone can reach a loopback port, so a connection's
 * first request must carry a cookie with a random secret made for this run. The web view gets it once, from an
 * address only the app is told (`/enter/<secret>`), and a connection without it never reaches the link. After its
 * first request a connection belongs to whoever made it, so the rest isn't looked at.
 *
 * The link comes and goes (the app in the background, a tunnel in a train). A connection made while it's down waits
 * for it; one that was open ends with it, and the page makes another. Runtime-agnostic, like media-stream.ts.
 */

type Bytes = Uint8Array;

/** The link's side of it (CompanionClient). */
export interface FullLink {
  webOpen(id: number): void;
  webData(id: number, data: Bytes): void;
  webAck(id: number, n: number): void;
  webClose(id: number): void;
}

export interface FullSocket extends MediaSocket {
  pause(): unknown;
  resume(): unknown;
}

export const FULL_COOKIE = 'beluga_full';
/** Read by Beluga's page (packages/mac/src/plugins/served.ts), which puts it in the address of a plugin's frame. */
const FRAMES_COOKIE = 'beluga_frames';
/** daemon/web-plugins.ts FRAMED_HEADER. */
const FRAMED = 'X-Beluga-Framed';
const MAX_HEAD = 32 * 1024;
/** A connection that says nothing isn't kept. */
const HEAD_WAIT_MS = 10_000;
/** Connections that haven't shown this run's secret yet, at once. */
const MAX_STRANGERS = 24;

interface Stream {
  readonly id: number;
  readonly socket: FullSocket;
  /** What it said before the link was there. */
  waiting: Bytes[];
  opened: boolean;
  /** Sent and not acked yet. */
  ahead: number;
  /** Taken from the link and not acked yet. */
  owed: number;
}

/** Compared in full whatever differs first. */
function same(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const cookieOf = (header: string | undefined): string =>
  (header ?? '')
    .split(';')
    .map((c) => c.trim())
    .find((c) => c.startsWith(`${FULL_COOKIE}=`))
    ?.slice(FULL_COOKIE.length + 1) ?? '';

const endOfHead = (bytes: Bytes): number => {
  for (let i = 3; i < bytes.length; i++) if (bytes[i] === 10 && bytes[i - 1] === 13 && bytes[i - 2] === 10 && bytes[i - 3] === 13) return i + 1;
  return -1;
};

/** One more header, after the request's first line. */
const withHeader = (head: Bytes, line: string): Bytes => {
  const at = head.indexOf(10) + 1;
  return b4a.concat([head.subarray(0, at), b4a.from(`${line}\r\n`, 'utf8'), head.subarray(at)]);
};

function answer(socket: FullSocket, status: string, headers: Record<string, string> = {}, body = ''): void {
  const bytes = b4a.from(body, 'utf8');
  const lines = [`HTTP/1.1 ${status}`, ...Object.entries({ 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers }).map(([k, v]) => `${k}: ${v}`), `Content-Length: ${bytes.length}`, 'Connection: close', '', ''];
  socket.write(b4a.concat([b4a.from(lines.join('\r\n'), 'utf8'), bytes]));
  socket.end();
}

export class FullProxy {
  private readonly streams = new Map<number, Stream>();
  private link?: FullLink;
  private nextId = 1;
  private strangers = 0;

  /** `secret`: hex or base64url, made new for each run. `why`: called with a computer's reason for ending a stream. */
  constructor(
    private readonly secret: string,
    private readonly onRefused: (why: string) => void = () => undefined,
    /** Another one, for the frames of plugins (daemon/web-plugins.ts): they have no origin, so they never carry the cookie. Their addresses start with it, and it opens nothing else. */
    private readonly frames = '',
  ) {}

  /** Where the web view starts, under the proxy's origin. */
  get entry(): string {
    return `/enter/${this.secret}`;
  }

  /** The link is open (or gone): what waited goes out; what was open on the last one ends. */
  setLink(link: FullLink | undefined): void {
    this.link = undefined;
    for (const s of [...this.streams.values()]) if (s.opened) this.drop(s);
    this.link = link;
    if (link) for (const s of this.streams.values()) this.open(s, link);
  }

  /** Streams there are now (tests). */
  get size(): number {
    return this.streams.size;
  }

  close(): void {
    this.link = undefined;
    for (const s of [...this.streams.values()]) this.drop(s);
  }

  private forFrames(path: string): boolean {
    const m = /^\/__plugin(?:-run)?\/([^/?#]+)\//.exec(path);
    return this.frames !== '' && !!m && same(m[1]!, this.frames);
  }

  /** A connection on the loopback port. */
  take(socket: FullSocket): void {
    // Any app on the phone can connect: those that haven't said who they are yet are few, and short.
    if (this.strangers >= MAX_STRANGERS) return socket.destroy();
    this.strangers++;
    let counted = true;
    const known = (): void => {
      if (counted) this.strangers--;
      counted = false;
    };
    let head: Bytes = b4a.alloc(0);
    let stream: Stream | undefined;
    let done = false;
    const late = setTimeout(() => finish(), HEAD_WAIT_MS);
    const finish = (): void => {
      if (done || stream) return;
      done = true;
      clearTimeout(late);
      socket.destroy();
    };
    socket.on('error', () => undefined);
    socket.on('close', () => {
      clearTimeout(late);
      known();
      done = true;
      if (stream && this.streams.delete(stream.id) && stream.opened) this.link?.webClose(stream.id);
    });
    socket.on('end', () => socket.end());
    socket.on('data', (data) => {
      if (stream) return this.up(stream, data);
      if (done) return;
      head = head.length ? b4a.concat([head, data]) : data;
      const end = endOfHead(head);
      if (end < 0) {
        if (head.length > MAX_HEAD) finish();
        return;
      }
      clearTimeout(late);
      const req = parseHead(b4a.toString(head.subarray(0, end - 4), 'utf8'));
      if (!req) return finish();
      if (req.path.startsWith('/enter/')) {
        done = true;
        // `/enter/<secret>` to the page; `/enter/<secret>/warm` to the one that only fetches its files.
        const [given, to] = [req.path.slice('/enter/'.length, '/enter/'.length + this.secret.length), req.path.slice('/enter/'.length + this.secret.length)];
        if (req.method !== 'GET' || !same(given, this.secret) || (to !== '' && to !== '/warm')) return answer(socket, '403 Forbidden');
        return answer(socket, '302 Found', { Location: to || '/', 'Set-Cookie': `${FULL_COOKIE}=${this.secret}; Path=/; HttpOnly; SameSite=Strict`, ...(this.frames ? { 'set-cookie': `${FRAMES_COOKIE}=${this.frames}; Path=/; SameSite=Strict` } : {}), 'Referrer-Policy': 'no-referrer' });
      }
      // The computer is told, so this connection is for plugins alone.
      const framed = !same(cookieOf(req.headers.cookie), this.secret) && this.forFrames(req.path);
      if (framed) head = withHeader(head, `${FRAMED}: 1`);
      else if (!same(cookieOf(req.headers.cookie), this.secret)) {
        done = true;
        return answer(socket, '403 Forbidden');
      }
      if (this.streams.size >= MAX_WEB_STREAMS) {
        done = true;
        return answer(socket, '503 Service Unavailable');
      }
      known();
      stream = { id: this.nextId++, socket, waiting: [head], opened: false, ahead: 0, owed: 0 };
      this.streams.set(stream.id, stream);
      if (this.link) this.open(stream, this.link);
      // Nothing more is read before the link is there: it stays in the socket.
      else socket.pause();
    });
    socket.on('drain', () => stream && this.ackTaken(stream));
  }

  private open(s: Stream, link: FullLink): void {
    s.opened = true;
    link.webOpen(s.id);
    const waiting = s.waiting;
    s.waiting = [];
    s.socket.resume();
    for (const data of waiting) this.up(s, data);
  }

  /** From the page to the computer, no further ahead of its acks than a window. */
  private up(s: Stream, data: Bytes): void {
    if (!s.opened || !this.link) return void s.waiting.push(data);
    s.ahead += data.length;
    this.link.webData(s.id, data);
    if (s.ahead >= WEB_WINDOW) s.socket.pause();
  }

  /** The computer took this much. */
  acked(id: number, n: number): void {
    const s = this.streams.get(id);
    if (!s) return;
    const was = s.ahead;
    s.ahead = Math.max(0, s.ahead - n);
    if (was >= WEB_WINDOW && s.ahead < WEB_WINDOW) s.socket.resume();
  }

  /** From the computer to the page: acked once the page takes it. */
  down(id: number, data: Bytes): void {
    const s = this.streams.get(id);
    if (!s) return;
    s.owed += data.length;
    if (s.socket.write(data)) this.ackTaken(s);
  }

  private ackTaken(s: Stream): void {
    if (!s.owed || !s.opened) return;
    for (let n = s.owed; n > 0; n -= WEB_WINDOW) this.link?.webAck(s.id, Math.min(n, WEB_WINDOW));
    s.owed = 0;
  }

  /** The computer ended it (after what it sent last). */
  ended(id: number, why?: string): void {
    const s = this.streams.get(id);
    if (why) this.onRefused(why);
    if (!s) return;
    this.streams.delete(id);
    s.socket.end();
  }

  private drop(s: Stream): void {
    this.streams.delete(s.id);
    s.socket.destroy();
  }
}

