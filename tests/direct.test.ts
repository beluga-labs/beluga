import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { type IncomingMessage, type Server, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import { Direct, type DirectWords } from '../src/direct/direct.js';
import type { Dial, SocketLike } from '../src/direct/meeting.js';
import { type Identity, Lane, type Said, dayOf, newEphemeral, newIdentity, random, readPublic, seal, toHex, topicOf, unseal } from '../src/direct/seal.js';

/** Browsers that come straight to this computer (BLG-2007; docs/web.md, "Straight to your computer"). */

const waitFor = async (ok: () => boolean | Promise<boolean>, ms = 4_000): Promise<void> => {
  for (const until = Date.now() + ms; !(await ok()); await new Promise((r) => setTimeout(r, 10))) if (Date.now() > until) throw new Error('It never came');
};

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const c of cleanup.splice(0).reverse()) await c();
});

/** A meeting point in memory: it passes on what is left at a topic, and can say it again. */
class Point {
  private readonly at = new Map<(m: string) => void, readonly string[]>();
  readonly left: { topic: string; content: string }[] = [];
  dial: Dial = () => {
    const socket: SocketLike = { readyState: 1, onopen: null, onmessage: null, onclose: null, onerror: null, send: (m) => this.take(m, hear), close: () => void this.at.delete(hear) };
    const hear = (data: string): void => socket.onmessage?.({ data });
    queueMicrotask(() => socket.onopen?.(undefined as never));
    return socket;
  };
  private take(m: string, hear: (m: string) => void): void {
    const [kind, , filter] = JSON.parse(m) as [string, unknown, { '#x': string[] }];
    if (kind === 'REQ') {
      this.at.set(hear, filter['#x']);
      return queueMicrotask(() => hear('["EOSE","b"]'));
    }
    if (kind !== 'EVENT') return;
    const event = (JSON.parse(m) as [string, { tags: string[][]; content: string }])[1];
    this.say(event.tags[0]![1]!, event.content);
  }
  say(topic: string, content: string): void {
    this.left.push({ topic, content });
    for (const [hear, topics] of this.at) if (topics.includes(topic)) queueMicrotask(() => hear(JSON.stringify(['EVENT', 'b', { tags: [['x', topic]], content }])));
  }
}

/** This computer, its web port a plain echo that says whose each connection is. */
async function computer(known = { now: true }) {
  const point = new Point();
  const opened = { times: 0, closed: 0 };
  let http: Server | undefined;
  const wss = new WebSocketServer({ noServer: true });
  const inner = createServer((req, res) => res.end(`${whose.get(req.socket)} ${req.url}`));
  const whose = new WeakMap<object, string>();
  const direct = new Direct({
    file: path.join(mkdtempSync(path.join(os.tmpdir(), 'beluga-direct-')), 'web-direct.json'),
    known: () => known.now,
    serve: (stream: Duplex, session) => (whose.set(stream, session), inner.emit('connection', stream)),
    openAround: async () => {
      opened.times++;
      http = createServer((_, res) => res.writeHead(404).end());
      http.on('upgrade', (req: IncomingMessage, socket, head) => void direct.takeAround(req, () => new Promise((r) => wss.handleUpgrade(req, socket, head, r))).then((ok) => ok || socket.destroy()));
      await new Promise<void>((r) => http!.listen(0, '127.0.0.1', r));
      return { url: `http://127.0.0.1:${(http.address() as AddressInfo).port}`, close: () => (opened.closed++, http?.close()) };
    },
    dial: point.dial,
    ice: [],
  });
  await direct.start();
  cleanup.push(() => (direct.stop(), http?.closeAllConnections?.(), http?.close()));
  return { direct, point, opened, known };
}

/** A phone that was let in: it keeps its key, and hears what the computer leaves for it. */
async function phone(c: Awaited<ReturnType<typeof computer>>, session: string) {
  const me = await newIdentity();
  const words = await c.direct.know(session, me.pub);
  const from = await readPublic(words.computer);
  const eph = await newEphemeral();
  const call = toHex(random(16));
  const topic = await topicOf(words.secret, 'computer', dayOf(Date.now()));
  const mine = await topicOf(words.secret, 'phone', dayOf(Date.now()));
  const say = async (said: Said, as: Identity = me): Promise<string> => {
    const sealed = await seal(words.secret, 'computer', as, said);
    c.point.say(topic, sealed);
    return sealed;
  };
  const heard = async (): Promise<Said[]> => (await Promise.all(c.point.left.filter((l) => l.topic === mine).map((l) => unseal(words.secret, 'phone', from, l.content)))).filter((s): s is Said => s !== undefined);
  // No WebRTC offer it can read: what is left is the way around.
  const offer = (): Said => ({ k: 'offer', n: toHex(random(16)), call, at: Date.now(), sdp: 'none', eph: eph.pub });
  const answer = async () => {
    await waitFor(async () => (await heard()).some((s) => s.k === 'way'));
    const all = await heard();
    return { answer: all.find((s) => s.k === 'answer') as Extract<Said, { k: 'answer' }>, way: all.find((s) => s.k === 'way') as Extract<Said, { k: 'way' }> };
  };
  return { me, words: words as DirectWords & { secret: string }, topic, say, heard, offer, answer, eph, call };
}

const text = (s: string): Uint8Array<ArrayBuffer> => new Uint8Array([1, ...new TextEncoder().encode(s)]);
async function goAround(p: Awaited<ReturnType<typeof phone>>) {
  const { answer, way } = await p.answer();
  const lanes = await Lane.pair(p.eph, answer.eph, p.call, answer.id, 'phone');
  const ws = new WebSocket(`${way.url.replace('http', 'ws')}/around/${way.re}`);
  cleanup.push(() => ws.terminate());
  const got = new EventEmitter();
  const all: string[] = [];
  let line = Promise.resolve();
  ws.on('message', (d: Buffer) => (line = line.then(async () => {
    const plain = await lanes.in.open(new Uint8Array(d));
    const said = plain[0] === 1 ? new TextDecoder().decode(plain.subarray(1)) : Buffer.from(plain.subarray(5)).toString();
    all.push(said);
    got.emit('said', said);
  })));
  await new Promise((r) => ws.once('open', r));
  return { ws, all, way, send: async (plain: Uint8Array<ArrayBuffer>) => ws.send(await lanes.out.close(plain)) };
}

describe('finding each other', () => {
  it('hears only the phone it knows, each message once, and answers a repeated call as one', async () => {
    const c = await computer();
    const p = await phone(c, 's1');
    const offer = p.offer();
    await p.say(offer, await newIdentity());
    await new Promise((r) => setTimeout(r, 60));
    expect(await p.heard()).toEqual([]);
    const sealed = await p.say(offer);
    c.point.say(p.topic, sealed);
    await p.say(p.offer());
    const { answer } = await p.answer();
    await p.say(p.offer());
    await waitFor(async () => (await p.heard()).filter((s) => s.k === 'answer').length >= 2);
    expect(new Set((await p.heard()).flatMap((s) => (s.k === 'answer' ? [s.id] : [])))).toEqual(new Set([answer.id]));
    expect(c.opened.times).toBe(1);
  });

  it('a message kept by someone and said again later counts for nothing', async () => {
    const c = await computer();
    const p = await phone(c, 's1');
    await p.say({ ...(p.offer() as Extract<Said, { k: 'offer' }>), at: Date.now() - 3600_000 });
    await new Promise((r) => setTimeout(r, 60));
    expect(await p.heard()).toEqual([]);
  });

  it('tells a phone that was removed, so it can forget everything', async () => {
    const c = await computer();
    const p = await phone(c, 's1');
    c.known.now = false;
    c.direct.sweep();
    await p.say(p.offer());
    await waitFor(async () => (await p.heard()).length > 0);
    // (Once at each meeting point.)
    expect(new Set((await p.heard()).map((s) => s.k))).toEqual(new Set(['gone']));
    expect(c.direct.any).toBe(false);
  });
});

describe('the way around', () => {
  it('is told again to a phone that asks again: the word of it may have got lost', async () => {
    const c = await computer();
    const p = await phone(c, 's1');
    await p.say(p.offer());
    const { way } = await p.answer();
    const ways = async () => new Set((await p.heard()).flatMap((s) => (s.k === 'way' ? [`${s.n} ${s.url}`] : [])));
    expect((await ways()).size).toBe(1);
    await p.say({ k: 'around', n: toHex(random(16)), re: way.re, at: Date.now() });
    await waitFor(async () => (await ways()).size === 2);
    expect(c.opened.times).toBe(1);
  });

  it('is the phone’s only once it has said something nobody else could, and then serves it as that browser', async () => {
    const c = await computer();
    const p = await phone(c, 's1');
    await p.say(p.offer());
    const { way } = await p.answer();
    // Whoever carries it sees the address, and tries it first.
    const stranger = new WebSocket(`${way.url.replace('http', 'ws')}/around/${way.re}`);
    await new Promise((r) => stranger.once('open', r));
    const thrown = new Promise((r) => stranger.once('close', r));
    stranger.send(Buffer.from('let me in, I am a phone'));
    await thrown;
    expect(c.direct.isOn('s1')).toBe(false);

    const a = await goAround(p);
    await a.send(text('{"t":"ping"}'));
    await waitFor(() => a.all.includes('{"t":"pong"}'));
    expect(c.direct.isOn('s1')).toBe(true);
    await a.send(text('{"t":"web_open","id":1}'));
    await a.send(new Uint8Array([2, 0, 0, 0, 1, ...new TextEncoder().encode('GET /hi HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n')]));
    await waitFor(() => a.all.join('').includes('s1 /hi'));
    // The same address opens nothing any more.
    const again = new WebSocket(`${way.url.replace('http', 'ws')}/around/${way.re}`);
    await expect(new Promise((_, reject) => again.once('error', reject))).rejects.toThrow();
  });

  it('ends when a message on it was changed, and when the phone is removed', async () => {
    const c = await computer();
    const p = await phone(c, 's1');
    await p.say(p.offer());
    const a = await goAround(p);
    await a.send(text('{"t":"ping"}'));
    await waitFor(() => c.direct.isOn('s1'));
    const closed = new Promise((r) => a.ws.once('close', r));
    a.ws.send(Buffer.alloc(40, 7));
    await closed;
    await waitFor(() => !c.direct.isOn('s1'));
  });
});

it('a phone’s key and secret are kept for the next start, where only this computer can read them', async () => {
  const c = await computer();
  const p = await phone(c, 's1');
  c.direct.settled('s1');
  const { file } = c.direct as unknown as { file: string };
  const again = new Direct({ file, known: () => true, serve: () => undefined, openAround: () => Promise.reject(new Error('no')), dial: c.point.dial, ice: [] });
  cleanup.push(() => (again.stop(), rmSync(file, { force: true })));
  expect([again.findsUs('s1'), again.isKnown('s2')]).toEqual([true, false]);
  expect((await again.words()).computer).toBe(p.words.computer);
});
