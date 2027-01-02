import { rmSync } from 'node:fs';
import { request } from 'node:http';
import { type AddressInfo, type Socket, connect, createServer } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { Tunnel } from '../src/net/tunnel.js';
import { PUBLIC_JOIN_LIMITS } from '../src/daemon/reach/public.js';
import { WebAccess, webConfigPath } from '../src/daemon/web-access.js';
import { SECURE_COOKIE } from '../src/daemon/web-join.js';
import { webSessionsPath } from '../src/daemon/web-sessions.js';
import { LINK_TRIES } from '../src/daemon/web-sessions.js';
import { PASSWORD, type Reply, builtUi, cheapPassword, upgrade } from './web-helpers.js';

/** A Cloudflare that opens tunnels on demand: each gets a new name, and can be made to die. */
function fakeCloudflare(): { open: (port: number, onDied: (reason: string) => void) => Promise<Tunnel>; opened: Array<{ port: number; url: string; closed: boolean; die: () => void }> } {
  const opened: Array<{ port: number; url: string; closed: boolean; die: () => void }> = [];
  return {
    opened,
    open: async (port, onDied) => {
      const t = { port, url: `https://quiet-river-${opened.length + 1}.trycloudflare.com`, closed: false, die: () => onDied('cloudflared stopped (code 1)') };
      opened.push(t);
      return { kind: 'cloudflared', publicUrl: t.url, close: () => void (t.closed = true) };
    },
  };
}

/** A request to the web port as Cloudflare's edge hands it over: under the public name, from loopback, saying who the visitor is. */
function via(port: number, method: string, urlPath: string, opts: { host: string; visitor?: string; headers?: Record<string, string>; body?: string }): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const headers = { host: opts.host, ...(opts.visitor ? { 'cf-connecting-ip': opts.visitor, 'x-forwarded-proto': 'https' } : {}), ...opts.headers };
    const req = request({ host: '127.0.0.1', port, path: urlPath, method, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end(opts.body);
  });
}

const join = (port: number, host: string, secret: string, visitor?: string, password: string | undefined = PASSWORD): Promise<Reply> =>
  via(port, 'POST', '/join', { host, ...(visitor ? { visitor } : {}), headers: { origin: host.includes(':') ? `http://${host}` : `https://${host}`, 'content-type': 'application/json' }, body: JSON.stringify({ secret, ...(password ? { password } : {}) }) });

const accesses: WebAccess[] = [];
afterEach(async () => {
  for (const w of accesses.splice(0)) await w.close();
  rmSync(webSessionsPath(), { force: true });
  rmSync(webConfigPath(), { force: true });
});

async function publicAccess(remember = false, withPassword = true): Promise<{ web: WebAccess; port: number; cf: ReturnType<typeof fakeCloudflare>; wrong: string[]; signedIn: string[] }> {
  const cf = fakeCloudflare();
  const password = cheapPassword();
  if (withPassword) await password.set(PASSWORD);
  const wrong: string[] = [];
  const signedIn: string[] = [];
  const web = new WebAccess({ password, onSignIn: (b) => signedIn.push(b.name), onWrong: (what) => wrong.push(what), door: { adopt: (ws) => ws.close() }, root: builtUi(), remember, publicReach: { open: cf.open, reachable: async () => true, retryMs: () => 10 } });
  accesses.push(web);
  await web.start({ port: 0 });
  const port = Number(new URL(web.status().url!).port);
  return { web, port, cf, wrong, signedIn };
}

describe('beluga web --public (BLG-658)', () => {
  it('gives the trycloudflare address and a join link under it; the address alone shows only the Ask page', async () => {
    const { web, port, cf } = await publicAccess();
    const pub = await web.goPublic();
    expect(pub.url).toBe('https://quiet-river-1.trycloudflare.com');
    expect(cf.opened[0]!.port).toBe(port);
    expect(pub.link.url).toMatch(/^https:\/\/quiet-river-1\.trycloudflare\.com\/join#[A-Za-z0-9_-]{16,}$/);
    const host = 'quiet-river-1.trycloudflare.com';

    const ask = await via(port, 'GET', '/', { host, visitor: '203.0.113.9', headers: { accept: 'text/html' } });
    expect(ask.status).toBe(401);
    expect(ask.body.toString()).toContain('Ask for a link to open Beluga');
    expect((await via(port, 'GET', '/assets/index-Ab12Cd34.js', { host, visitor: '203.0.113.9' })).status).toBe(401);
    // Any other name is refused (no tunnel or DNS trick reaches the port under a name it doesn't know).
    expect((await via(port, 'GET', '/', { host: 'evil.example', visitor: '203.0.113.9' })).status).toBe(421);

    const joined = await join(port, host, pub.link.url.split('#')[1]!, '203.0.113.9');
    expect(joined.status).toBe(200);
    const cookie = String(joined.headers['set-cookie']?.[0]);
    expect(cookie.startsWith(`${SECURE_COOKIE}=`)).toBe(true);
    expect(cookie).toContain('Secure');
    const ui = await via(port, 'GET', '/', { host, visitor: '203.0.113.9', headers: { cookie: cookie.split(';')[0]! } });
    expect(ui.status).toBe(200);
    expect(ui.body.toString()).toContain('<title>Beluga</title>');

    expect(web.status().public).toEqual({ state: 'on', url: pub.url });

    web.stopPublic();
    expect(cf.opened[0]!.closed).toBe(true);
    expect(web.status().public).toBeUndefined();
    expect((await via(port, 'GET', '/', { host, visitor: '203.0.113.9' })).status).toBe(421);
    expect(web.on).toBe(true);
  });
});

describe('join limits through the public address (BLG-658)', () => {
  it('allows fewer wrong links per visitor and in all than the local port, and a good link still works', async () => {
    const { web, port } = await publicAccess();
    const pub = await web.goPublic();
    const host = new URL(pub.url).host;
    const wrong = 'A'.repeat(22);
    for (let i = 0; i < PUBLIC_JOIN_LIMITS.perAddress; i++) expect((await join(port, host, wrong, '198.51.100.1')).status).toBe(401);
    const limited = await join(port, host, wrong, '198.51.100.1');
    expect(limited.status).toBe(429);
    expect(limited.headers['retry-after']).toBe('600');
    // Another visitor still gets its own tries (Cloudflare's word for the address, not loopback's).
    expect((await join(port, host, wrong, '198.51.100.2')).status).toBe(401);
    // The local port has its own, looser count.
    expect((await join(port, `127.0.0.1:${port}`, wrong)).status).toBe(401);
    // A good link always works: junk can't lock its owner out.
    expect((await join(port, host, web.sessions.link(pub.url).url.split('#')[1]!, '198.51.100.1')).status).toBe(200);
  });

  it('stops every visitor once the total is reached', async () => {
    const { web, port } = await publicAccess();
    const pub = await web.goPublic();
    const host = new URL(pub.url).host;
    const wrong = 'B'.repeat(22);
    for (let i = 0; i < PUBLIC_JOIN_LIMITS.total; i++) expect((await join(port, host, wrong, `192.0.2.${i}`)).status).toBe(401);
    expect((await join(port, host, wrong, '192.0.2.250')).status).toBe(429);
    // Not the local port: a different limiter.
    expect((await join(port, `127.0.0.1:${port}`, wrong)).status).toBe(401);
  });
});

describe('the password on the public address (BLG-1997)', () => {
  const html = { accept: 'text/html' };

  it('is closed without one: no new link, and one left on from before answers nobody, a browser let in before too', async () => {
    const { web, port } = await publicAccess(false, false);
    await expect(web.goPublic()).rejects.toThrow(/needs a password/);
    const old = web.sessions.admit('x').cookie;
    const pub = await web.goPublic({ remembered: true });
    const host = new URL(pub.url).host;
    const headers = { ...html, cookie: `${SECURE_COOKIE}=${old}` };
    const page = await via(port, 'GET', '/', { host, visitor: '203.0.113.9', headers });
    expect(page.status).toBe(401);
    expect(page.body.toString()).toContain('needs a password first');
    expect((await via(port, 'GET', '/assets/index-Ab12Cd34.js', { host, visitor: '203.0.113.9', headers })).status).toBe(401);
    expect((await join(port, host, pub.link.url.split('#')[1]!, '203.0.113.9')).status).toBe(401);
    expect((await upgrade(port, { host, origin: `https://${host}`, 'x-forwarded-proto': 'https', cookie: headers.cookie })).status).toBe(401);
    // Set: the same browser still has to give it.
    await web.setPassword(PASSWORD);
    expect((await via(port, 'GET', '/', { host, visitor: '203.0.113.9', headers })).body.toString()).toContain('Enter your password');
    expect(() => web.clearPassword()).toThrow(/needs its password/);
  });

  it('asks for it with a good link only, and a link takes five wrong ones, also when they come at once', async () => {
    const { web, port, wrong, signedIn } = await publicAccess();
    const pub = await web.goPublic();
    const host = new URL(pub.url).host;
    const secret = pub.link.url.split('#')[1]!;
    // A wrong link never hears that there is a password.
    expect(JSON.parse((await join(port, host, 'C'.repeat(22), '192.0.2.1')).body.toString())).not.toHaveProperty('password');
    const asked = await join(port, host, secret, '192.0.2.1', '');
    expect(asked.status).toBe(401);
    expect(JSON.parse(asked.body.toString())).toEqual({ password: true });
    const tries = await Promise.all(Array.from({ length: LINK_TRIES * 2 }, (_, i) => join(port, host, secret, `192.0.2.${i}`, `wrong number ${i}`)));
    expect(tries.every((t) => t.status === 401 || t.status === 503)).toBe(true);
    for (let i = 0; i < LINK_TRIES; i++) await join(port, host, secret, '192.0.2.9', 'wrong again');
    expect((await join(port, host, secret, '192.0.2.1')).status).toBe(401);
    expect(wrong).toEqual(['link']);
    expect(signedIn).toEqual([]);
    // The owner makes another: nobody is locked out.
    expect((await join(port, host, (await web.link(undefined, undefined, undefined, 'public')).url.split('#')[1]!, '192.0.2.1')).status).toBe(200);
    expect(signedIn).toHaveLength(1);
  });

  it('sends plain http to https, and hears nothing else over it', async () => {
    const { web, port } = await publicAccess();
    const pub = await web.goPublic();
    const host = new URL(pub.url).host;
    const plain = { host, headers: { 'x-forwarded-proto': 'http', origin: `http://${host}`, 'content-type': 'application/json' } };
    const moved = await via(port, 'GET', '/join', plain);
    expect([moved.status, moved.headers.location]).toEqual([308, `${pub.url}/join`]);
    const secret = pub.link.url.split('#')[1]!;
    expect((await via(port, 'POST', '/join', { ...plain, body: JSON.stringify({ secret, password: PASSWORD }) })).status).toBe(403);
    const ok = await join(port, host, secret, '203.0.113.9');
    expect(ok.status).toBe(200);
    expect(ok.headers['strict-transport-security']).toMatch(/max-age=\d+/);
    const cookie = String(ok.headers['set-cookie']?.[0]).split(';')[0]!;
    expect((await upgrade(port, { host, origin: `http://${host}`, 'x-forwarded-proto': 'http', cookie })).status).toBe(401);
  });
});

describe('a browser that comes straight to this computer (src/direct)', () => {
  /** A request on a connection that is this browser's, whatever it says. */
  async function straight(web: WebAccess, session: string, method: string, at: string, body = '', headers = ''): Promise<string> {
    const { opts } = web.direct as unknown as { opts: { serve: (s: Socket, id: string) => void } };
    const listener = createServer((s) => opts.serve(s, session));
    await new Promise<void>((r) => listener.listen(0, '127.0.0.1', r));
    try {
      return await new Promise((resolve, reject) => {
        const s = connect((listener.address() as AddressInfo).port, '127.0.0.1', () => s.write(`${method} ${at} HTTP/1.1\r\nHost: long-gone.trycloudflare.com\r\nOrigin: https://long-gone.trycloudflare.com\r\nX-Forwarded-Proto: https\r\nAccept: text/html\r\n${headers}Content-Type: application/json\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`));
        let all = '';
        s.on('data', (d) => (all += d.toString())).on('close', () => resolve(all)).on('error', reject);
      });
    } finally {
      listener.close();
    }
  }

  it('is at the same door: the password when it locked, nothing once it was removed, and no other browser’s key', async () => {
    const { web, port } = await publicAccess();
    const { url, link } = await web.goPublic();
    const host = new URL(url).host;
    const joined = await join(port, host, link.url.split('#')[1]!, '203.0.113.9');
    const cookie = String(joined.headers['set-cookie']).split(';')[0]!;
    const id = web.sessions.list()[0]!.id;
    web.stopPublic();
    expect(await straight(web, id, 'GET', '/')).toMatch(/^HTTP\/1\.1 200[\s\S]*<title>Beluga/);
    // Becoming known is for the page over the public link, never for a connection that is somebody's already, nor for this computer's own address.
    expect(await straight(web, id, 'POST', '/__beluga/direct', '{"key":"AAAA"}')).toMatch(/^HTTP\/1\.1 403/);
    expect((await via(port, 'POST', '/__beluga/direct', { host: `127.0.0.1:${port}`, headers: { cookie: cookie.replace('__Host-', ''), origin: `http://127.0.0.1:${port}`, 'content-type': 'application/json' }, body: '{"key":"AAAA"}' })).status).toBe(403);

    await web.setPassword(PASSWORD);
    const door = await straight(web, id, 'GET', '/');
    expect(door).toMatch(/^HTTP\/1\.1 401/);
    expect(door).toContain('<script src="/link.js">');
    expect(await straight(web, id, 'POST', '/unlock', '{"password":"wrong"}')).toMatch(/^HTTP\/1\.1 401/);
    expect(await straight(web, id, 'POST', '/unlock', JSON.stringify({ password: PASSWORD }))).toMatch(/^HTTP\/1\.1 200/);
    expect(await straight(web, id, 'GET', '/')).toMatch(/^HTTP\/1\.1 200/);

    web.revoke(id);
    expect(await straight(web, id, 'GET', '/')).toMatch(/^HTTP\/1\.1 401[\s\S]*Ask for a link/);
  });

  it('a tunnel opened for plugins’ frames shows nothing else, and only while it’s lent', async () => {
    const { web, port } = await publicAccess();
    const direct = web.direct as unknown as { around: unknown; aroundAt: string; borrowed: unknown };
    Object.assign(direct, { around: { way: Promise.resolve({ url: 'https://lent.trycloudflare.com', close: () => undefined }) }, aroundAt: 'lent.trycloudflare.com', borrowed: { until: Date.now() + 1000, pages: new Set(['https://long-gone.trycloudflare.com']) } });
    for (const at of ['/', '/join', '/icons/icon-192.png', '/ws', '/__plugin/x/y/1/a.html']) expect((await via(port, 'GET', at, { host: 'lent.trycloudflare.com' })).status).toBe(421);
  });
});
