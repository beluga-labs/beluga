import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WebAccess, webConfigPath } from '../src/daemon/web-access.js';
import { WebConnect } from '../src/daemon/web-connect.js';
import { handoverPath } from '../src/daemon/web-handover.js';
import { webSessionsPath } from '../src/daemon/web-sessions.js';
import { downloaded } from '../src/net/tunnel.js';
import type { WebConnectState } from '../src/shared/web-connect.js';
import { troubleWords } from '../src/shared/web-connect-words.js';
import { waitFor } from './helpers.js';
import { PASSWORD, type Reply, builtUi, cheapPassword } from './web-helpers.js';

/** Connect a Phone in its browser (BLG-2008): docs/web.md. */

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const folder = (): string => mkdtempSync(path.join(os.tmpdir(), 'beluga-connect-'));
const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const c of cleanup.splice(0).reverse()) await c();
  for (const f of [webSessionsPath(), webConfigPath(), handoverPath()]) rmSync(f, { force: true });
});

const browser = (id: string, os_: string) => ({ id, name: id, browser: 'Safari', os: os_, createdAt: 0, lastSeenAt: 0, locked: false });

function rig(opts: { fails?: number; online?: () => Promise<boolean> } = {}) {
  const clock = { now: 1_000_000 };
  const seen: WebConnectState[] = [];
  const rig = { clock, seen, tries: 0, links: 0, open: false, closed: 0, gone: new Set<string>() };
  const connect: WebConnect = new WebConnect({
    ways: {
      open: async () => {
        rig.tries++;
        connect.step('tunnel');
        if (rig.tries <= (opts.fails ?? 0)) throw new Error('no address');
        connect.step('name');
        rig.open = true;
        connect.forgetWay(true);
        return 'public';
      },
      link: () => ({ url: `https://x/join#${++rig.links}`, expiresAt: clock.now + 600_000 }),
      forPhones: () => rig.open,
      close: () => ((rig.open = false), rig.closed++),
      knows: (id) => !rig.gone.has(id),
      phones: () => [],
      findsUs: () => false,
    },
    publish: (s) => seen.push(s),
    now: () => clock.now,
    online: opts.online ?? (async () => true),
    waitMs: () => 1,
    file: path.join(folder(), 'times.json'),
  });
  cleanup.push(() => connect.close());
  return { ...rig, r: rig, connect };
}

describe('connecting a phone', () => {
  it('tries again by itself until a way in is open, says why, then shows a link that is made new before its time is up', async () => {
    let there = false;
    const { connect, seen, r, clock } = rig({ fails: 2, online: async () => there });
    connect.start();
    expect(connect.start().id).toBe(connect.state.phone!.id);
    await waitFor(() => seen.some((s) => s.way?.trouble?.why === 'offline'));
    expect(r.tries).toBe(1);
    there = true;
    connect.again();
    await waitFor(() => connect.state.phone?.at === 'ready');
    const troubles = seen.flatMap((s) => (s.way?.trouble ? [s.way.trouble] : []));
    expect(troubles.at(-1)).toMatchObject({ why: 'slow', tries: 2 });
    expect(troubleWords(troubles.at(-1)!).said).toBe('Cloudflare is slow right now. Trying again, 3rd try.');
    expect(connect.state.way?.steps.map((s) => [s.step, s.endedAt !== undefined])).toEqual([['tunnel', true], ['name', true]]);
    // Nothing that lets someone in is in what every screen gets.
    expect(JSON.stringify(seen)).not.toContain('join#');
    const first = connect.link()!.url;
    clock.now += 9.5 * 60_000;
    (connect as unknown as { look(): void }).look();
    expect(connect.link()!.url).not.toBe(first);
    expect(connect.state.phone).toMatchObject({ at: 'ready', link: 2 });
  });

  it('follows the phone to its Home Screen, and closes the way in once nobody depends on it', async () => {
    const { connect, r } = rig();
    connect.start();
    await waitFor(() => connect.state.phone?.at === 'ready');
    connect.onLink('asked', 'iPhone');
    connect.onLink('wrong', 'iPhone');
    expect(connect.state.phone).toMatchObject({ at: 'password', os: 'iPhone', wrong: 1 });
    connect.onIn(browser('safari', 'iPhone'));
    connect.sawThrough('safari');
    connect.sawThrough('laptop');
    connect.onDirect('safari', 'up');
    expect(connect.state.phone).toMatchObject({ at: 'in', direct: true });
    connect.onHome('safari');
    expect(connect.state.phone).toMatchObject({ at: 'done', home: true });
    // Another browser came the same way and has no other.
    expect(r.closed).toBe(0);
    connect.onDirect('laptop', 'up');
    expect(r.closed).toBe(1);
  });

  it('closes what it opened when it is stopped before anyone came', async () => {
    const { connect, r } = rig();
    connect.start();
    await waitFor(() => connect.state.phone?.at === 'ready');
    connect.stop();
    expect([r.closed, connect.link(), connect.state]).toEqual([1, undefined, {}]);
  });

  it('never takes a download that broke off for the program', async () => {
    const bin = path.join(folder(), 'cloudflared');
    const some = async (to: string): Promise<string> => (writeFileSync(to, 'half'), new Promise(() => undefined));
    await expect(downloaded(bin, some, () => undefined, 30)).rejects.toThrow('stood still');
    expect(() => readFileSync(bin)).toThrow();
    await downloaded(bin, async (to) => (writeFileSync(to, 'whole'), to), () => undefined);
    expect(readFileSync(bin, 'utf8')).toBe('whole');
  });
});

describe('an iPhone’s icon', () => {
  async function open() {
    const password = cheapPassword();
    await password.set(PASSWORD);
    const web = new WebAccess({ password, door: { adopt: () => undefined }, root: builtUi(), remember: false });
    cleanup.push(() => web.close());
    await web.start({ port: 0 });
    const url = new URL(web.status().url!);
    const ask = (method: string, at: string, headers: Record<string, string> = {}, body?: object): Promise<Reply> =>
      new Promise((resolve, reject) => {
        const req = request({ host: '127.0.0.1', port: url.port, path: at, method, headers: { host: url.host, 'user-agent': IPHONE, accept: 'text/html', ...(body ? { origin: url.origin, 'content-type': 'application/json' } : {}), ...headers } }, (res) => {
          const parts: Buffer[] = [];
          res.on('data', (c: Buffer) => parts.push(c)).on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(parts) }));
        });
        req.on('error', reject);
        req.end(body && JSON.stringify(body));
      });
    return { web, ask };
  }

  it('carries the sign-in over once, no wider than it was, and goes with it', async () => {
    const { web, ask } = await open();
    const root = (web as unknown as { server: { root: string } }).server.root;
    writeFileSync(path.join(root, 'manifest.webmanifest'), JSON.stringify({ name: 'Beluga', start_url: '/?home' }));
    const { cookie, session } = web.sessions.admit(IPHONE);
    const mine = { cookie: `beluga_session=${cookie}` };
    const tokenOf = async (as = mine): Promise<string> => new URL(`http://x${(JSON.parse((await ask('GET', '/manifest.webmanifest', as)).body.toString()) as { start_url: string }).start_url}`).searchParams.get('hand')!;
    // Nobody else's manifest has one, nor an Android phone's.
    for (const h of [{}, { ...mine, 'user-agent': 'Mozilla/5.0 (Linux; Android 15) Chrome/130 Mobile Safari/537.36' }] as Record<string, string>[]) expect((await ask('GET', '/manifest.webmanifest', h)).body.toString()).not.toContain('hand=');

    const token = await tokenOf();
    expect(readFileSync(handoverPath(), 'utf8')).not.toContain(token);
    expect((await ask('GET', `/?home&hand=${token}`)).body.toString()).toContain('data-mode="hand"');
    const got = await ask('POST', '/home', {}, { token });
    expect(got.status).toBe(200);
    expect((await ask('POST', '/home', {}, { token })).status).toBe(401);
    const app = web.sessions.list().find((s) => s.of === session.id)!;
    expect(app).toMatchObject({ os: 'iPhone', locked: false });
    expect((await ask('GET', '/', { cookie: String(got.headers['set-cookie']).split(';')[0]! })).status).toBe(200);

    // A token from before is worth nothing once the browser is locked beyond asking for the password, or removed.
    const late = await tokenOf();
    web.sessions.lockAll();
    expect((await ask('POST', '/home', {}, { token: late })).status).toBe(200);
    expect(web.sessions.list().filter((s) => !s.locked)).toEqual([]);
    web.revoke(session.id);
    expect(web.sessions.list()).toEqual([]);
    const other = web.sessions.admit(IPHONE);
    const dead = await tokenOf({ cookie: `beluga_session=${other.cookie}` });
    web.revoke(other.session.id);
    expect((await ask('POST', '/home', {}, { token: dead })).status).toBe(401);
  });
});
