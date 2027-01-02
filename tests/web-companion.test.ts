import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { WebSocket } from 'ws';
import { browserPhone } from '../src/companion/browser-phone.js';
import { phoneMay } from '../src/companion/coverage.js';
import { DeviceBook, deviceId } from '../src/companion/devices.js';
import { RefTable } from '../src/companion/files.js';
import { CompanionHost } from '../src/companion/host.js';
import { COMPANION_PROTO, type MacFrame } from '../src/companion/protocol.js';
import { Store, initialState } from '../src/core/store.js';
import { WEB_ADMIN } from '../src/daemon/server.js';
import { WebAccess } from '../src/daemon/web-access.js';
import { adoptCompanion, companionMedia } from '../src/daemon/web-companion.js';
import { WebSessions } from '../src/daemon/web-sessions.js';
import { generateIdentity } from '../src/net/crypto.js';
import { waitFor } from './helpers.js';
import { PASSWORD, builtUi, cheapPassword, get, upgrade } from './web-helpers.js';

/** Companion in a browser (BLG-2004): who gets in at the web port's door, and what a browser may do once it is a phone. */

const SOCKET = '/companion-link';
const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const stop of cleanups.splice(0).reverse()) await stop();
});

async function rig() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-web-companion-'));
  const identity = generateIdentity();
  const store = new Store(initialState('test room'));
  store.dispatch({ type: 'identity', selfId: identity.peerId, isHost: true });
  const devices = new DeviceBook(path.join(dir, 'devices.json'));
  const refs = new RefTable();
  const called: string[] = [];
  const host = new CompanionHost({
    identity,
    store,
    devices,
    refs,
    call: async (client, method) => (called.push(`${client} ${method}`), { ok: true, value: 'done' }),
    macName: () => 'Kay’s Mac',
    version: '1.0.0',
    thumbsDir: path.join(dir, 'thumbs'),
    uploadsDir: path.join(dir, 'uploads'),
  });
  cleanups.push(() => host.stop());
  const root = builtUi();
  mkdirSync(path.join(root, 'companion'));
  writeFileSync(path.join(root, 'companion', 'index.html'), '<!doctype html><html><head><title>Companion</title></head></html>');
  const password = cheapPassword(path.join(dir, 'web-password.json'));
  const sessions: WebSessions = new WebSessions({ file: path.join(dir, 'web-sessions.json'), onRevoke: (id) => web.cutOff(id), needsPassword: () => password.isSet });
  const web: WebAccess = new WebAccess({ door: { adopt: (ws) => ws.close() }, root, remember: false, password, sessions, companion: { adopt: (ws, who) => adoptCompanion(host, ws, who), media: companionMedia(() => host) } });
  cleanups.push(() => web.close());
  await web.start({ port: 0 });
  const port = Number(new URL(web.status().url!).port);
  const let_in = sessions.admit('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Version/18.0 Mobile/15E148 Safari/604.1');
  const headers = { origin: `http://127.0.0.1:${port}`, cookie: `beluga_session=${let_in.cookie}` };
  return { dir, host, devices, refs, called, web, sessions, port, headers, id: let_in.session.id };
}

/** A linked browser: what it heard, and a call's answer. */
async function link(port: number, headers: Record<string, string>) {
  const { ws, status } = await upgrade(port, headers, SOCKET);
  expect(status).toBe(101);
  const heard: MacFrame[] = [];
  ws!.on('message', (data) => heard.push(JSON.parse(data.toString()) as MacFrame));
  const say = (frame: object): void => ws!.send(JSON.stringify(frame));
  say({ t: 'hello', v: { ...COMPANION_PROTO }, app: 'web', platform: 'ios', topics: [] });
  await waitFor(() => heard.some((f) => f.t === 'welcome'));
  let id = 0;
  const call = async (method: string, ...args: unknown[]) => {
    const mine = ++id;
    say({ t: 'call', id: mine, method, args });
    await waitFor(() => heard.some((f) => f.t === 'result' && f.id === mine));
    return heard.find((f): f is Extract<MacFrame, { t: 'result' }> => f.t === 'result' && f.id === mine)!;
  };
  return { ws: ws as WebSocket, heard, call };
}

describe('Companion in a browser', () => {
  it('opens its page and its link only for a browser that is let in, from its own page', async () => {
    const { port, headers } = await rig();
    expect((await get(port, '/companion/')).status).toBe(401);
    expect((await upgrade(port, { origin: headers.origin }, SOCKET)).status).toBe(401);
    expect((await upgrade(port, { ...headers, origin: 'https://elsewhere.example' }, SOCKET)).status).toBe(403);
    expect((await get(port, '/companion', headers)).headers.location).toBe('/companion/');
    for (const at of ['/companion/', '/companion/conv/ws:wt-1']) {
      const page = await get(port, at, headers);
      expect(page.status, at).toBe(200);
      expect(page.body.toString(), at).toContain('<title>Companion</title>');
      expect(page.body.toString(), at).toContain('"companion":true');
    }
  });

  it('is a phone with a phone’s limits, and nothing of it stays among the paired ones', async () => {
    const { port, headers, called, devices, id } = await rig();
    const { call, ws } = await link(port, headers);
    const phone = `phone:${deviceId(browserPhone({ session: id, name: 'x' }).cert)}`;
    expect(await call('session.submit', 'hi', { channel: 'room' })).toMatchObject({ ok: true });
    expect(called).toEqual([`${phone} session.submit`]);
    for (const method of ['companion.pair.start', 'companion.devices.full', 'web.link', 'plugins.add']) expect(await call(method), method).toMatchObject({ ok: false });
    expect(called).toHaveLength(1);
    expect(devices.size).toBe(0);
    ws.close();
  });

  it('never lets a browser do as a phone what it may not do as a browser', () => {
    expect([...WEB_ADMIN].filter((method) => phoneMay(method))).toEqual([]);
  });

  it('closes at once when the browser is revoked, and when a new password locks it', async () => {
    const first = await rig();
    const one = await link(first.port, first.headers);
    const closed = (ws: WebSocket): Promise<number> => new Promise((resolve) => ws.once('close', resolve));
    const gone = closed(one.ws);
    first.web.revoke(first.id);
    expect(await gone).toBe(4401);
    expect((await upgrade(first.port, first.headers, SOCKET)).status).toBe(401);

    const second = await rig();
    const two = await link(second.port, second.headers);
    const locked = closed(two.ws);
    await second.web.setPassword(PASSWORD);
    expect(await locked).toBe(4401);
  });

  it('plays a sound in ranges, hands anything else over only as a download, and a log only redacted', async () => {
    const { port, headers, refs, dir } = await rig();
    const ref = (name: string, body: string): string => {
      writeFileSync(path.join(dir, name), body);
      return refs.refFor(path.join(dir, name), dir)!;
    };
    const at = (r: string, name: string): string => `/companion/media/${encodeURIComponent(r)}/${name}`;
    const sound = ref('rain.mp3', '0123456789');
    const part = await get(port, at(sound, 'media.mp3'), { ...headers, range: 'bytes=2-5' });
    expect([part.status, part.body.toString(), part.headers['content-type']]).toEqual([206, '2345', 'audio/mpeg']);
    const picture = await get(port, at(ref('a.png', '<script>alert(1)</script>'), 'a.png'), headers);
    expect([picture.status, picture.headers['content-type']]).toEqual([200, 'application/octet-stream']);
    expect(String(picture.headers['content-disposition'])).toMatch(/^attachment/);
    expect((await get(port, at(ref('run.log', 'token'), 'run.log'), headers)).status).toBe(404);
    expect((await get(port, at(sound, 'media.mp3'))).status).toBe(401);
  });
});
