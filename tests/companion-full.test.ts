import { mkdtempSync } from 'node:fs';
import { type IncomingHttpHeaders, request } from 'node:http';
import { type AddressInfo, type Server, type Socket, createConnection, createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { FullDoor, type FullDoorPort, type FullPhone } from '../src/companion/full-door.js';
import { FullPhones } from '../src/companion/full-phones.js';
import { FULL_COOKIE, type FullLink, FullProxy } from '../src/companion/full-proxy.js';
import { type MacFrame, WEB_WINDOW } from '../src/companion/protocol.js';
import { PluginFrames } from '../src/daemon/web-plugins.js';
import { WebServer } from '../src/daemon/web.js';
import type { Plugins } from '../src/plugins/plugins.js';
import { waitFor } from './helpers.js';
import { BIG_JS, builtUi } from './web-helpers.js';

/** Full Beluga on the phone (BLG-2000): its loopback proxy, the link's two ends and the page's server, without a real link between. */

const SECRET = 'a'.repeat(64);
const FRAMES = 'f'.repeat(64);
const PHONE = '0123456789abcdef';
const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const stop of cleanups.splice(0).reverse()) await stop();
});

interface Rig {
  readonly port: number;
  readonly proxy: FullProxy;
  readonly allowed: { on: boolean };
  readonly heard: string[];
  /** Bytes on their way to the phone that it hasn't acked. */
  readonly ahead: { now: number; max: number };
  readonly refused: string[];
  connect(): void;
  drop(): void;
  /** Take it back, as the host does. */
  revoke(): void;
}

async function rig(opts: { handler?: FullDoorPort['serve'] } = {}): Promise<Rig> {
  const allowed = { on: true };
  const heard: string[] = [];
  const refused: string[] = [];
  const ahead = { now: 0, max: 0 };
  const server = new WebServer({
    root: builtUi(),
    door: {
      adopt: (ws: WebSocket) => {
        ws.on('message', (data) => {
          heard.push(data.toString());
          ws.send(`echo ${data.toString()}`);
        });
      },
    },
    authorize: (req) => server.whoOf(req),
    plugins: new PluginFrames({ plugins: () => ({ served: () => ({ status: 200, type: 'text/plain', body: 'a plugin', csp: "default-src 'none'" }) }) as unknown as Plugins, whoOf: (req) => server.whoOf(req) ?? server.framesOf(req), alive: () => true }),
  });
  cleanups.push(() => server.close());
  const proxy = new FullProxy(SECRET, (why) => refused.push(why), FRAMES);
  let door: FullDoor | undefined;
  const connect = (): void => {
    // Each message a moment later, as over a link.
    const later = (fn: () => void): void => void setImmediate(fn);
    const mine: { up: boolean } = { up: true };
    const phone: FullPhone = {
      deviceId: PHONE,
      send: (f: MacFrame) => later(() => mine.up && (f.t === 'web_ack' ? proxy.acked(f.id, f.n) : f.t === 'web_close' ? proxy.ended(f.id, f.why) : undefined)),
      sendBytes: (id, data) => {
        ahead.now += data.length;
        ahead.max = Math.max(ahead.max, ahead.now);
        const copy = Buffer.from(data);
        later(() => mine.up && proxy.down(id, copy));
      },
    };
    const d = new FullDoor(phone, { allowed: () => allowed.on, serve: opts.handler ?? ((stream, who, frames) => server.take(stream, `phone:${who}`, frames)) });
    door = d;
    const link: FullLink = {
      webOpen: (id, frames) => later(() => d.open(id, frames)),
      webData: (id, data) => later(() => d.data(id, Buffer.from(data))),
      webAck: (id, n) => later(() => {
        ahead.now -= n;
        d.acked(id, n);
      }),
      webClose: (id) => later(() => d.close(id)),
    };
    proxy.setLink(link);
  };
  const listener: Server = createServer((s: Socket) => proxy.take(s as never));
  await new Promise<void>((r) => listener.listen(0, '127.0.0.1', r));
  cleanups.push(() => (proxy.close(), new Promise((r) => listener.close(r))));
  return {
    port: (listener.address() as AddressInfo).port,
    proxy,
    allowed,
    heard,
    ahead,
    refused,
    connect,
    drop: () => {
      proxy.setLink(undefined);
      door?.closeAll();
    },
    revoke: () => {
      allowed.on = false;
      door?.closeAll('off');
    },
  };
}

const COOKIE = `${FULL_COOKIE}=${SECRET}`;
function get(port: number, url: string, headers: Record<string, string> = { cookie: COOKIE }): Promise<{ status: number; headers: IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path: url, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      const parts: Buffer[] = [];
      res.on('data', (c: Buffer) => parts.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(parts).toString() }));
    });
    req.on('error', reject);
    req.end();
  });
}
const socket = (port: number, cookie = COOKIE): WebSocket => new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { cookie, origin: `http://127.0.0.1:${port}` } });

describe('Full Beluga through the phone’s own port', () => {
  it('serves the page, its files and its socket; nobody without the secret gets past the port', async () => {
    const r = await rig();
    r.connect();
    for (const headers of [{}, { cookie: `${FULL_COOKIE}=${'b'.repeat(64)}` }] as Record<string, string>[]) expect((await get(r.port, '/', headers)).status).toBe(403);
    expect((await get(r.port, '/enter/wrong')).status).toBe(403);
    expect(r.proxy.size).toBe(0);
    const enter = await get(r.port, r.proxy.entry, {});
    expect([enter.status, enter.headers.location]).toEqual([302, '/']);
    expect(String(enter.headers['set-cookie'])).toMatch(/HttpOnly; SameSite=Strict/);
    expect((await get(r.port, '/')).body).toContain('<title>Beluga</title>');
    expect((await get(r.port, '/assets/index-Ab12Cd34.js')).body).toBe(BIG_JS);
    const ws = socket(r.port);
    await new Promise((resolve, reject) => (ws.once('open', resolve), ws.once('error', reject)));
    const answer = new Promise((resolve) => ws.once('message', (d) => resolve(d.toString())));
    ws.send('hi');
    expect(await answer).toBe('echo hi');
    ws.close();
  });

  it('a plugin’s frame, which has no cookie, gets in by its own secret, and to plugins alone', async () => {
    const r = await rig();
    r.connect();
    const page = `/__plugin/${FRAMES}/${'c'.repeat(32)}/1/a.html`;
    expect((await get(r.port, page, {})).body).toBe('a plugin');
    expect((await get(r.port, page.replace(FRAMES, 'e'.repeat(64)), {})).status).toBe(403);
    expect((await get(r.port, `/?${page}`, {})).status).toBe(403);
    // One connection, two requests: the second has no business there.
    const raw = await new Promise<string>((resolve, reject) => {
      const s = createConnection(r.port, '127.0.0.1', () => s.write(`GET ${page} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\nGET /index.html HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n`));
      let all = '';
      s.on('data', (d) => (all += d.toString())).on('close', () => resolve(all)).on('error', reject);
    });
    expect(raw).toContain('a plugin');
    expect(raw).not.toContain('<title>Beluga</title>');
    // Whatever the first one is, and however it ends, the connection is nobody's for the rest: no socket on it.
    for (const odd of ['Host: bad_host', 'Host: 127.0.0.1\r\nExpect: 200-ok']) {
      const said = await new Promise<string>((resolve, reject) => {
        const s = createConnection(r.port, '127.0.0.1', () => s.write(`GET ${page} HTTP/1.1\r\n${odd}\r\n\r\nGET /ws HTTP/1.1\r\nHost: 127.0.0.1:${r.port}\r\nOrigin: http://127.0.0.1:${r.port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`));
        let all = '';
        s.on('data', (d) => (all += d.toString())).on('close', () => resolve(all)).on('error', reject);
      });
      expect(said).not.toContain('101 Switching');
    }
  });

  it('a connection made while the link is down waits for it, and one that was open ends with it', async () => {
    const r = await rig();
    const early = get(r.port, '/');
    r.connect();
    expect((await early).status).toBe(200);
    const ws = socket(r.port);
    await new Promise((resolve) => ws.once('open', resolve));
    const closed = new Promise((resolve) => ws.once('close', resolve));
    ws.on('error', () => undefined);
    r.drop();
    await closed;
    await waitFor(() => r.proxy.size === 0);
  });

  it('a phone that isn’t allowed gets nothing, and one that no longer is loses what it has', async () => {
    const r = await rig();
    r.connect();
    const ws = socket(r.port);
    await new Promise((resolve) => ws.once('open', resolve));
    ws.on('error', () => undefined);
    const closed = new Promise((resolve) => ws.once('close', resolve));
    r.revoke();
    await closed;
    await expect(get(r.port, '/')).rejects.toThrow();
    expect(r.refused).toContain('off');
  });

  it('never runs further ahead of a slow reader than its window, and loses nothing', async () => {
    const size = WEB_WINDOW * 5 + 123;
    const body = Buffer.alloc(size, 'x');
    const r = await rig({
      handler: (stream) => {
        stream.once('data', () => {
          stream.write(`HTTP/1.1 200 OK\r\nContent-Length: ${size}\r\nConnection: close\r\n\r\n`);
          stream.end(body);
        });
      },
    });
    r.connect();
    expect((await get(r.port, '/big')).body.length).toBe(size);
    expect(r.ahead.max).toBeLessThanOrEqual(WEB_WINDOW + 64 * 1024 + 200);
  });
});

it('a phone is let only when you said so, and says so once when it first opens', () => {
  const file = path.join(mkdtempSync(path.join(os.tmpdir(), 'beluga-full-')), 'full-phones.json');
  const phones = new FullPhones(file);
  expect(phones.has(PHONE)).toBe(false);
  expect(phones.firstOpen(PHONE)).toBe(false);
  phones.set(PHONE, true);
  const again = new FullPhones(file);
  expect([again.has(PHONE), again.firstOpen(PHONE), again.firstOpen(PHONE)]).toEqual([true, true, false]);
  again.set(PHONE, false);
  expect(new FullPhones(file).has(PHONE)).toBe(false);
});
