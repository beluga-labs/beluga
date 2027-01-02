import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { WebSocket } from 'ws';
import { WebAccess } from '../src/daemon/web-access.js';
import { FREE_TRIES, IDLE_WITH_PASSWORD_MS, LOCK_AFTER_MS, LOCK_IDLE_MS, WAITS_MS, WebSessions } from '../src/daemon/web-sessions.js';
import { passwordProblem, suggestPassword } from '../src/daemon/web-password.js';
import { PASSWORD, type Reply, builtUi, cheapPassword, get, upgrade } from './web-helpers.js';

/** The password a browser gives besides its link (BLG-1997; docs/security.md, Web access). */

const tempFile = (name: string): string => path.join(mkdtempSync(path.join(os.tmpdir(), 'beluga-web-pw-')), name);
const HOUR = 3_600_000;

describe('the password itself', () => {
  it('keeps a salted hash only, and knows it again after a restart', async () => {
    const file = tempFile('web-password.json');
    const password = cheapPassword(file);
    expect(password.isSet).toBe(false);
    await password.set(PASSWORD);
    const first = readFileSync(file, 'utf8');
    expect(first).not.toContain(PASSWORD);
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    const again = cheapPassword(file);
    expect(await again.verify(PASSWORD)).toBe(true);
    expect(await again.verify(`${PASSWORD} `)).toBe(true);
    expect(await again.verify(PASSWORD.toUpperCase())).toBe(false);
    await again.set(PASSWORD);
    expect(JSON.parse(readFileSync(file, 'utf8')).salt).not.toBe(JSON.parse(first).salt);
  });

  it('opens nothing when its file is damaged, instead of asking for none', async () => {
    const file = tempFile('web-password.json');
    writeFileSync(file, '{"v":1,');
    const password = cheapPassword(file);
    expect(password.isSet).toBe(true);
    expect(await password.verify('')).toBe(false);
    await password.set(PASSWORD);
    expect(await password.verify(PASSWORD)).toBe(true);
  });

  it('refuses weak ones, and suggests ones it takes', () => {
    for (const weak of ['short1!', 'aaaaaaaaaaaa', 'abababababab', 'Password123', '1234567890']) expect(passwordProblem(weak), weak).toBeTruthy();
    expect(passwordProblem(PASSWORD)).toBeUndefined();
    const one = suggestPassword();
    expect(one).toMatch(/^([a-z2-9]{4}-){3}[a-z2-9]{4}$/);
    expect(passwordProblem(one)).toBeUndefined();
  });
});

describe('a browser locks', () => {
  function sessionsAt(): { sessions: WebSessions; file: string; cut: string[]; clock: { now: number }; again: () => WebSessions } {
    const clock = { now: 1_000_000_000 };
    const file = tempFile('web-sessions.json');
    const cut: string[] = [];
    const make = (): WebSessions => new WebSessions({ file, now: () => clock.now, needsPassword: () => true, onRevoke: (id) => cut.push(id) });
    return { sessions: make(), file, cut, clock, again: make };
  }

  it('after half a day away, and a week after the password even in use; looking at it locked never opens it', () => {
    const { sessions, clock, cut } = sessionsAt();
    const { cookie, session } = sessions.admit('x');
    clock.now += LOCK_IDLE_MS - 1;
    expect(sessions.standing(cookie)?.state).toBe('open');
    clock.now += LOCK_IDLE_MS;
    expect(sessions.standing(cookie)?.state).toBe('locked');
    expect(sessions.standing(cookie)?.state).toBe('locked');
    expect(sessions.check(cookie)).toBeUndefined();
    const back = sessions.unlock(session.id)!;
    // A new cookie: the one it had while locked is worth nothing now.
    expect(sessions.standing(cookie)).toBeUndefined();
    // Used every hour all week, its socket is still cut off at the end.
    cut.length = 0;
    for (let t = 0; t < LOCK_AFTER_MS - HOUR; t += HOUR) {
      clock.now += HOUR;
      sessions.check(back.cookie, true);
      sessions.lockDue([session.id]);
    }
    expect(cut).toEqual([]);
    clock.now += HOUR;
    sessions.lockDue([session.id]);
    expect(cut).toEqual([session.id]);
    expect(sessions.standing(back.cookie)?.state).toBe('locked');
    clock.now += IDLE_WITH_PASSWORD_MS + 1;
    expect(sessions.standing(back.cookie)).toBeUndefined();
  });

  it('a tab left open with nobody at it locks after half a day, whatever it asks for by itself', () => {
    const { sessions, clock, cut } = sessionsAt();
    const { cookie, session } = sessions.admit('x');
    for (let t = HOUR; t < LOCK_IDLE_MS; t += HOUR) {
      clock.now += HOUR;
      sessions.check(cookie);
      sessions.lockDue([session.id]);
    }
    expect(cut).toEqual([]);
    clock.now += HOUR;
    sessions.lockDue([session.id]);
    expect(cut).toEqual([session.id]);
  });

  it('waits longer after each wrong password, across restarts, and the right one starts it over', () => {
    const { sessions, clock, again } = sessionsAt();
    const { session } = sessions.admit('x');
    const who = { id: session.id };
    for (let i = 0; i < FREE_TRIES; i++) expect(sessions.tryPassword(who)).toBe(true);
    // Counted before it's checked: one more at the same moment isn't.
    expect(sessions.tryPassword(who)).toBe(false);
    const restarted = again();
    for (const wait of [...WAITS_MS, WAITS_MS.at(-1)!]) {
      expect(restarted.waitFor(who)).toBe(wait);
      clock.now += wait - 1;
      expect(restarted.tryPassword(who)).toBe(false);
      clock.now += 1;
      expect(restarted.tryPassword(who)).toBe(true);
    }
    restarted.unlock(session.id);
    expect(restarted.waitFor(who)).toBe(0);
  });
});

const accesses: WebAccess[] = [];
afterEach(async () => {
  for (const w of accesses.splice(0)) await w.close();
});

function post(port: number, urlPath: string, body: unknown, headers: Record<string, string> = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path: urlPath, method: 'POST', headers: { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}`, 'content-type': 'application/json', ...headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end(JSON.stringify(body));
  });
}

describe('on the web port', () => {
  const cookieOf = (r: Reply): string => String(r.headers['set-cookie']?.[0]).split(';')[0]!;
  async function open(): Promise<{ web: WebAccess; port: number; secret: () => string }> {
    const password = cheapPassword();
    const file = tempFile('web-sessions.json');
    const adopted: WebSocket[] = [];
    let web: WebAccess;
    const sessions = new WebSessions({ file, needsPassword: () => password.isSet, onRevoke: (id) => web.cutOff(id) });
    web = new WebAccess({ door: { adopt: (ws) => void adopted.push(ws) }, root: builtUi(), remember: false, password, sessions });
    accesses.push(web);
    await web.start({ port: 0 });
    return { web, port: Number(new URL(web.status().url!).port), secret: () => web.sessions.link('http://h').url.split('#')[1]! };
  }

  it('locks every browser when the password is set, cuts its socket, and serves nothing until it’s typed', async () => {
    const { web, port, secret } = await open();
    const cookie = cookieOf(await post(port, '/join', { secret: secret() }));
    const { ws } = await upgrade(port, { origin: `http://127.0.0.1:${port}`, cookie });
    const closed = new Promise<number>((resolve) => ws!.once('close', resolve));
    await web.setPassword(PASSWORD);
    expect(await closed).toBe(4401);
    expect(web.status().sessions[0]?.locked).toBe(true);
    for (const at of ['/', '/assets/index-Ab12Cd34.js', '/__beluga/endpoint']) expect((await get(port, at, { cookie })).status, at).toBe(401);
    expect((await upgrade(port, { origin: `http://127.0.0.1:${port}`, cookie })).status).toBe(401);
    expect((await post(port, '/unlock', { password: PASSWORD }, { cookie, origin: 'http://evil.example' })).status).toBe(403);
    expect((await post(port, '/unlock', { password: PASSWORD })).status).toBe(401);
    expect((await post(port, '/unlock', { password: 'not this one' }, { cookie })).status).toBe(401);
    const opened = await post(port, '/unlock', { password: PASSWORD }, { cookie });
    expect(opened.status).toBe(200);
    expect((await get(port, '/', { cookie })).status).toBe(401);
    expect((await get(port, '/', { cookie: cookieOf(opened) })).status).toBe(200);
    // The same browser, not a second one.
    expect(web.status().sessions).toHaveLength(1);
  });

  it('makes a browser wait after five wrong ones, however many come at once, and the right one too', async () => {
    const { web, port, secret } = await open();
    await web.setPassword(PASSWORD);
    const cookie = cookieOf(await post(port, '/join', { secret: secret(), password: PASSWORD }));
    web.sessions.lockAll();
    for (let i = 0; i < FREE_TRIES - 1; i++) await post(port, '/unlock', { password: 'wrong one' }, { cookie });
    const last = await Promise.all([1, 2, 3].map(() => post(port, '/unlock', { password: 'wrong one' }, { cookie })));
    expect(last.map((r) => r.status).sort()).toEqual([401, 429, 429]);
    const right = await post(port, '/unlock', { password: PASSWORD }, { cookie });
    expect(right.status).toBe(429);
    expect(Number(right.headers['retry-after'])).toBeGreaterThan(0);
    // A new link with the password opens it at once: whoever has its cookie can't keep you out.
    expect((await post(port, '/join', { secret: secret(), password: PASSWORD }, { cookie })).status).toBe(200);
  });

  it('signs a browser out from the browser, and every browser when the password goes', async () => {
    const { web, port, secret } = await open();
    await web.setPassword(PASSWORD);
    const join = async (): Promise<string> => cookieOf(await post(port, '/join', { secret: secret(), password: PASSWORD }));
    const mine = await join();
    expect((await post(port, '/sign-out', {}, { cookie: mine, origin: 'http://evil.example' })).status).toBe(403);
    expect(String((await post(port, '/sign-out', {}, { cookie: mine })).headers['set-cookie'])).toContain('Max-Age=0');
    expect((await get(port, '/', { cookie: mine })).status).toBe(401);
    const other = await join();
    web.clearPassword();
    expect(web.status().sessions).toEqual([]);
    expect((await get(port, '/', { cookie: other })).status).toBe(401);
  });
});
