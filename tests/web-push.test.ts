import { createPublicKey, verify } from 'node:crypto';
import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { WebPush, pushService, seal } from '../src/daemon/web-push.js';
import { DeviceBook } from '../src/companion/devices.js';
import { RefTable } from '../src/companion/files.js';
import { CompanionHost } from '../src/companion/host.js';
import type { Nudge } from '../src/companion/push.js';
import { Store, initialState } from '../src/core/store.js';
import { generateIdentity } from '../src/net/crypto.js';
import { WebAccess } from '../src/daemon/web-access.js';
import { type Reply, builtUi, cheapPassword } from './web-helpers.js';

/** Notifications in a browser with the page closed (BLG-2005). */

// RFC 8291, appendix A.
const KEYS = { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' };
const SUB = { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: KEYS };
const nudge: Nudge = { kind: 'needsYou', title: 'Push to main?', body: 'The secret plan', topic: 'conv:ws:1', priority: 'high' };

it('seals a message as RFC 8291’s own example', () => {
  const sealed = seal('When I grow up, I want to be a watermelon', KEYS, Buffer.from('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw', 'base64url'), Buffer.from('DGv6ra1nlYgDCS1FRnbzlw', 'base64url'));
  expect(sealed.toString('base64url')).toBe('DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
});

it('posts only to the browser makers’ services, whatever address a browser names', () => {
  for (const ok of [SUB.endpoint, 'https://web.push.apple.com/Q', 'https://updates.push.services.mozilla.com/wpush/v2/x', 'https://wns2-par02p.notify.windows.com/w/?token=x']) expect(pushService(ok), ok).toBeDefined();
  for (const no of ['http://fcm.googleapis.com/x', 'https://127.0.0.1/x', 'https://fcm.googleapis.com.evil.example/x', 'https://fcm.googleapis.com:8443/x', 'https://a:b@fcm.googleapis.com/x', 'https://notify.windows.com.evil.example/', 'https://evil.example/?fcm.googleapis.com', 'file:///etc/passwd']) expect(pushService(no), no).toBeUndefined();
});

describe('a browser’s notifications', () => {
  async function rig(standing = { now: 'open' as 'open' | 'locked' | 'gone' | 'off' }) {
    const sent: { url: string; init: RequestInit }[] = [];
    const answer = { status: 201 };
    const file = path.join(mkdtempSync(path.join(os.tmpdir(), 'beluga-push-')), 'web-push.json');
    const push = new WebPush({ file, standing: () => standing.now, fetch: (async (url: string, init: RequestInit) => (sent.push({ url, init }), new Response(null, { status: answer.status }))) as typeof fetch });
    return { push, sent, answer, file, standing };
  }
  /** As the page asks: over the web port, with a session's cookie. */
  async function asked(web: WebAccess, cookie: string, body: unknown, origin?: string): Promise<Reply['status']> {
    const at = web.status().url!;
    return (await fetch(`${at}/push`, { method: 'POST', headers: { cookie: `beluga_session=${cookie}`, origin: origin ?? at, 'content-type': 'application/json' }, body: JSON.stringify(body) })).status;
  }

  it('go with the browser: kept for a session that’s let in, from its own page only, and dropped when it’s removed', async () => {
    const web = new WebAccess({ password: cheapPassword(), door: { adopt: () => undefined }, root: builtUi(), remember: false });
    await web.start({ port: 0 });
    try {
      const { cookie, session } = web.sessions.admit('Mozilla/5.0 (iPhone) Safari/1');
      expect(await asked(web, 'nobody', { subscription: SUB })).toBe(401);
      expect(await asked(web, cookie, { subscription: SUB }, 'http://evil.example')).toBe(403);
      expect(await asked(web, cookie, { subscription: { ...SUB, endpoint: 'https://169.254.169.254/latest' } })).toBe(400);
      expect(web.push.to()).toEqual([]);
      expect(await asked(web, cookie, { subscription: SUB })).toBe(200);
      expect(web.push.to()).toMatchObject([{ session: session.id, os: 'iPhone' }]);
      web.revoke(session.id);
      expect(web.push.to()).toEqual([]);
      const again = web.sessions.admit('x');
      await asked(web, again.cookie, { subscription: SUB });
      await asked(web, again.cookie, { off: true });
      expect(web.push.to()).toEqual([]);
    } finally {
      await web.close();
    }
  });

  it('are signed by this Beluga, follow the switches chosen there, say nothing of yours to a locked browser, and end when the browser took them back', async () => {
    const r = await rig();
    const subscribe = (prefs?: object) =>
      r.push.route(() => 's1', () => ({ name: 'Safari on iPhone' }))(
        Object.assign((async function* () {})(), { method: 'POST', headers: { origin: 'https://box.ts.net', host: 'box.ts.net', 'content-type': 'application/json' }, on: (ev: string, fn: (d?: Buffer) => void) => void (ev === 'data' ? fn(Buffer.from(JSON.stringify({ subscription: SUB, ...(prefs ? { prefs } : {}) }))) : ev === 'end' ? setImmediate(fn) : undefined), once: () => undefined }) as never,
        { writeHead: () => undefined, end: () => undefined } as never,
        new URL('http://x/push'),
      );
    await subscribe();
    expect(statSync(r.file).mode & 0o777).toBe(process.platform === 'win32' ? statSync(r.file).mode & 0o777 : 0o600);
    await r.push.tell('s1', nudge, 3);
    const { url, init } = r.sent[0]!;
    expect([url, init.redirect]).toEqual([SUB.endpoint, 'error']);
    const [, token, key] = /^vapid t=([^,]+), k=(.+)$/.exec((init.headers as Record<string, string>).authorization!)!;
    expect(key).toBe(r.push.publicKey);
    const raw = Buffer.from(key!, 'base64url');
    const pub = createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: raw.subarray(1, 33).toString('base64url'), y: raw.subarray(33).toString('base64url') } });
    const [head, claims, signature] = token!.split('.');
    expect(verify('sha256', Buffer.from(`${head}.${claims}`), { key: pub, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature!, 'base64url'))).toBe(true);
    expect(JSON.parse(Buffer.from(claims!, 'base64url').toString())).toMatchObject({ aud: 'https://fcm.googleapis.com' });
    // What it says is sealed, and a locked browser's is the same whatever it's about.
    expect(Buffer.from(init.body as Uint8Array).toString('latin1')).not.toContain('secret');

    // Browser access is off: nothing goes out.
    const before = r.sent.length;
    r.standing.now = 'off';
    await r.push.tell('s1', { kind: 'needsYou', title: 't', body: 'b', priority: 'high' } as never, 1);
    expect(r.sent.length).toBe(before);
    r.standing.now = 'locked';
    for (const body of ['x', 'The secret plan '.repeat(20)]) await r.push.tell('s1', { ...nudge, body }, 3);
    expect((r.sent[1]!.init.body as Uint8Array).length).toBe((r.sent[2]!.init.body as Uint8Array).length);
    r.standing.now = 'open';
    r.sent.length = 1;

    await subscribe({ needsYou: false });
    await r.push.tell('s1', nudge, 1);
    await subscribe({ dnd: {} });
    await r.push.tell('s1', nudge, 1);
    expect(r.sent).toHaveLength(1);

    await subscribe();
    r.answer.status = 410;
    await r.push.tell('s1', nudge, 1);
    expect(r.push.to()).toEqual([]);
    expect(JSON.parse(readFileSync(r.file, 'utf8'))).toMatchObject({ phones: [] });
  });
});

it('a browser with its page closed hears what a phone would, and nothing while you’re at the computer', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-push-host-'));
  const store = new Store(initialState('room'));
  const told: string[] = [];
  const host = new CompanionHost({
    identity: generateIdentity(),
    store,
    devices: new DeviceBook(path.join(dir, 'devices.json')),
    refs: new RefTable(),
    call: async () => ({ ok: true, value: undefined }),
    macName: () => 'Mac',
    version: '1.0.0',
    thumbsDir: dir,
    uploadsDir: dir,
    browserPush: () => ({ to: () => [{ session: 's1', name: 'Safari on iPhone', os: 'iPhone' }], tell: async (session, n) => void told.push(`${session} ${n.title}`) }),
  });
  try {
    await host['tell']([nudge, { ...nudge, kind: 'done', title: 'Done', away: true }], store.getState(), 1_000);
    expect(told).toEqual([]);
    await host['tell']([nudge, { ...nudge, kind: 'done', title: 'Done', away: true }], store.getState(), 10 * 60_000);
    expect(told).toEqual(['s1 Push to main?', 's1 Done']);
  } finally {
    await host.stop();
  }
});
