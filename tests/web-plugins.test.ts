import { mkdtempSync } from 'node:fs';
import { type IncomingMessage, createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket, { WebSocketServer } from 'ws';
import { PluginFrames } from '../src/daemon/web-plugins.js';
import { WebServer } from '../src/daemon/web.js';
import { rewriteHtml, rewriteJs, rewriteLocation } from '../src/plugins/frame-rewrite.js';
import type { Plugins } from '../src/plugins/plugins.js';
import { builtUi } from './web-helpers.js';

/** The way in to plugins' pages and programs where Beluga is served (BLG-2003). */

const KEY = 'a'.repeat(32);
const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const stop of cleanups.splice(0).reverse()) await stop();
});

interface Answer {
  readonly status: number;
  readonly headers: IncomingMessage['headers'];
  readonly body: string;
}

async function rig() {
  const asked: IncomingMessage[] = [];
  const program = createServer((req, res) => {
    asked.push(req);
    res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': 'mine=1; HttpOnly', 'clear-site-data': '"cookies"', 'x-frame-options': 'DENY' });
    res.end('<html><head></head><body><a href="/next">x</a></body></html>');
  });
  const live = new WebSocketServer({ server: program });
  live.on('connection', (ws, req) => (asked.push(req), ws.send('hello')));
  await new Promise<void>((r) => program.listen(0, '127.0.0.1', () => r()));
  cleanups.push(() => (live.close(), program.closeAllConnections(), program.close()));
  const port = (program.address() as AddressInfo).port;
  const session = { open: true };
  const plugins = {
    served: (key: string, file: string) => (key === KEY ? { status: 200, type: 'text/html; charset=utf-8', body: `file ${file}`, csp: "default-src 'none'" } : { status: 404, type: 'text/plain', body: 'off', csp: "default-src 'none'" }),
    modFile: (key: string, file: string) => (key === KEY && file === 'mod.js' ? { type: 'text/javascript', body: Buffer.from('mod') } : undefined),
    programPort: (key: string, name: string, project?: string) => (key === KEY && name === 'board' && project === 'p1' ? { plugin: 'x', port, pages: `http://127.0.0.1:1/${KEY}/1/` } : undefined),
    framesDir: () => mkdtempSync(path.join(os.tmpdir(), 'beluga-frames-')),
  } as unknown as Plugins;
  const frames = new PluginFrames({ plugins: () => plugins, alive: (id) => id === 'me' && session.open });
  const server = new WebServer({ port: 0, root: builtUi(), door: { adopt: () => undefined }, authorize: (req) => (session.open && req.headers.cookie?.includes('ok=1') ? 'me' : undefined), plugins: frames, authedRoutes: [frames.mods] });
  cleanups.push(() => server.close());
  const at = await server.listen();
  const get = (to: string, headers: Record<string, string> = {}): Promise<Answer> =>
    new Promise((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port: at.port, path: to, headers }, (res) => {
        let body = '';
        res.on('data', (d: Buffer) => (body += d.toString())).on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body }));
      });
      req.on('error', reject);
      req.end();
    });
  return { get, asked, port: at.port, ticket: frames.ticket('me'), session, server };
}

describe('plugins where Beluga is served', () => {
  it('serves nothing without the session: no file, program or mod', async () => {
    const r = await rig();
    for (const to of [`/__plugin/${'0'.repeat(32)}/${KEY}/1/a.html`, `/__plugin/-/${KEY}/1/a.html`, `/__plugin-run/${'0'.repeat(32)}/${KEY}/board/p1/`]) expect((await r.get(to)).status, to).toBe(403);
    expect((await r.get(`/__plugin-mod/${KEY}/1/mod.js`)).status).toBe(401);
    expect((await r.get(`/__plugin-mod/${KEY}/1/mod.js`, { cookie: 'ok=1' })).body).toBe('mod');
    expect((await r.get(`/__plugin/${r.ticket}/${KEY}/1/a.html`)).body).toBe('file a.html');
    r.session.open = false;
    expect((await r.get(`/__plugin/${r.ticket}/${KEY}/1/a.html`)).status).toBe(403);
    expect(r.asked).toHaveLength(0);
  });

  it('reaches only programs Beluga runs for that plugin and project', async () => {
    const r = await rig();
    expect((await r.get(`/__plugin-run/${r.ticket}/${KEY}/board/p1/`)).status).toBe(200);
    for (const to of [`${KEY}/other/p1/`, `${KEY}/board/p2/`, `${KEY}/board/-/`, `${'b'.repeat(32)}/board/p1/`]) expect((await r.get(`/__plugin-run/${r.ticket}/${to}`)).status, to).toBe(502);
    expect(r.asked).toHaveLength(1);
  });

  it('gives no page of them Beluga’s origin, whatever it is', async () => {
    const r = await rig();
    for (const to of [`/__plugin/${r.ticket}/${KEY}/1/a.html`, `/__plugin/${r.ticket}/${'b'.repeat(32)}/1/a.html`, `/__plugin-run/${r.ticket}/${KEY}/board/p1/`, `/__plugin-run/${r.ticket}/${KEY}/none/p1/`]) {
      const policy = String((await r.get(to)).headers['content-security-policy']);
      expect(policy, to).toMatch(/\bsandbox allow-scripts/);
      expect(policy, to).not.toContain('allow-same-origin');
    }
  });

  it('keeps Beluga’s cookie from a program, and the program’s from the browser', async () => {
    const r = await rig();
    const page = `/__plugin-run/${r.ticket}/${KEY}/board/p1/`;
    const first = await r.get(page, { cookie: 'ok=1' });
    expect(r.asked[0]!.headers.cookie).toBeUndefined();
    expect(first.headers['set-cookie']).toBeUndefined();
    expect(first.headers['clear-site-data']).toBeUndefined();
    expect(first.body).toContain(`href="${page}next"`);
    await r.get(page, { cookie: 'ok=1' });
    expect(r.asked[1]!.headers.cookie).toBe('mine=1');
  });

  it('passes a program’s socket on, and ends it with the session', async () => {
    const r = await rig();
    const ws = new WebSocket(`ws://127.0.0.1:${r.port}/__plugin-run/${r.ticket}/${KEY}/board/p1/live`, { origin: 'null' });
    expect(await new Promise((resolve) => ws.once('message', (d) => resolve(d.toString())))).toBe('hello');
    const closed = new Promise((resolve) => ws.once('close', resolve));
    r.server.drop('me');
    await closed;
    const stranger = new WebSocket(`ws://127.0.0.1:${r.port}/__plugin-run/${'0'.repeat(32)}/${KEY}/board/p1/live`, { origin: 'null' });
    expect(await new Promise((resolve) => stranger.once('error', (e) => resolve(e.message)))).toContain('403');
  });
});

describe('a program’s page under a path', () => {
  const at = '/__plugin-run/t/k/board/p1/';
  it('puts the path in front of addresses from the root, and of no others', () => {
    const html = rewriteHtml('<head></head><script type="module" src="/a.js" integrity="sha384-x">import "/b.js"</script><img srcset="/1.png 1x, /2.png 2x"><a href="//x.com/y">', at, '<i>');
    expect(html).toBe(`<head><i></head><script type="module" src="${at}a.js">import "${at}b.js"</script><img srcset="${at}1.png 1x, ${at}2.png 2x"><a href="//x.com/y">`);
    expect(rewriteJs('import a from"/a.js";import("/b.js");fetch("/c")', at)).toBe(`import a from"${at}a.js";import("${at}b.js");fetch("/c")`);
    expect(rewriteLocation('http://127.0.0.1:80/x?y', at, 80)).toBe(`${at}x?y`);
    expect(rewriteLocation('https://example.com/', at, 80)).toBe('https://example.com/');
  });
});
