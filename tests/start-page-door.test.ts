import { mkdtempSync } from 'node:fs';
import type { Duplex } from 'node:stream';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { asData, mayBe } from '../packages/start/src/data.js';
import { computerOf, readCode, secretOf, writeCode } from '../src/direct/code.js';
import { Direct } from '../src/direct/direct.js';
import type { SocketLike } from '../src/direct/meeting.js';
import { type Said, dayOf, newEphemeral, newIdentity, random, seal, toHex, topicOf, unseal } from '../src/direct/seal.js';

/** A phone that has only what it scanned, and what a computer may send it (BLG-2009; docs/web.md, "The start page"). */

const WORD = 'AAECAwQFBgcICQoLDA0ODw';
const stops: (() => void)[] = [];
afterEach(() => stops.splice(0).forEach((s) => s()));

/** This computer at one meeting point in memory, with somebody who can leave words there. */
async function computer() {
  const at = new Map<(m: string) => void, readonly string[]>();
  const left: { topic: string; content: string }[] = [];
  const say = (topic: string, content: string): void => {
    left.push({ topic, content });
    for (const [hear, topics] of at) if (topics.includes(topic)) queueMicrotask(() => hear(JSON.stringify(['EVENT', 'b', { tags: [['x', topic]], content }])));
  };
  const direct = new Direct({
    file: path.join(mkdtempSync(path.join(os.tmpdir(), 'beluga-code-')), 'web-direct.json'),
    known: () => true,
    serve: (stream: Duplex) => void stream.destroy(),
    openAround: () => Promise.reject(new Error('none')),
    dial: () => {
      const hear = (data: string): void => socket.onmessage?.({ data });
      const socket: SocketLike = {
        readyState: 1, onopen: null, onmessage: null, onclose: null, onerror: null,
        send: (m) => {
          const [kind, a, b] = JSON.parse(m) as [string, { tags: string[][]; content: string }, { '#x': string[] }];
          if (kind === 'REQ') at.set(hear, b['#x']), queueMicrotask(() => hear('["EOSE","b"]'));
          if (kind === 'EVENT') say(a.tags[0]![1]!, a.content);
        },
        close: () => void at.delete(hear),
      };
      queueMicrotask(() => socket.onopen?.(undefined as never));
      return socket;
    },
    ice: [],
  });
  stops.push(() => direct.stop());
  await direct.expect(WORD, Date.now() + 60_000);
  await direct.start();
  return { direct, left, say };
}
/** Somebody with the code calls. → what the computer answered. */
async function call(c: Awaited<ReturnType<typeof computer>>, word = WORD, signedBy?: Awaited<ReturnType<typeof newIdentity>>) {
  const me = await newIdentity();
  const secret = await secretOf(word);
  const today = dayOf(Date.now());
  const offer = { k: 'offer', n: toHex(random(16)), call: toHex(random(16)), at: Date.now(), sdp: 'none', eph: (await newEphemeral()).pub, key: me.pub } as Said;
  c.say(await topicOf(secret, 'computer', today), await seal(secret, 'computer', signedBy ?? me, offer));
  const mine = await topicOf(secret, 'phone', today);
  for (const until = Date.now() + 700; Date.now() < until; await new Promise((r) => setTimeout(r, 15)))
    for (const l of c.left) {
      const said = l.topic === mine ? await unseal(secret, 'phone', 'own', l.content) : undefined;
      if (said?.k === 'answer' && said.call === (offer as { call: string }).call) return said;
    }
  return undefined;
}

describe('a scanned code', () => {
  it('says the word and which computer, and nothing else reads as one', async () => {
    const code = { kind: 'link', word: WORD, computer: await computerOf((await newIdentity()).pub) } as const;
    const text = writeCode(code);
    expect(readCode(text)).toEqual(code);
    expect(readCode(writeCode({ ...code, kind: 'hand' }))?.kind).toBe('hand');
    for (const bad of ['', text.slice(1), `${text}A`, `B${'A'.repeat(43)}`, `${text.slice(0, 43)}!`]) expect(readCode(bad)).toBeUndefined();
  });

  it('is answered with the key the code names, to whoever signs with the key they say', async () => {
    const c = await computer();
    const answer = await call(c);
    expect(await computerOf(answer!.key!)).toBe(await c.direct.id());
    expect(await call(c, WORD, await newIdentity())).toBeUndefined();
    expect(await call(c, 'BBECAwQFBgcICQoLDA0ODw')).toBeUndefined();
  });

  it('opens nothing once it’s taken back, and a newcomer is nobody’s browser', async () => {
    const c = await computer();
    expect(c.direct.isNew('new:0011')).toBe(true);
    expect(c.direct.isKnown('new:0011')).toBe(false);
    expect(await c.direct.adopt('new:0011', 'mine')).toBeUndefined();
    await c.direct.unexpect(WORD);
    expect(await call(c)).toBeUndefined();
  });
});

describe('what a computer sends the start page', () => {
  it('is never asked for as code, a style or a worker', () => {
    for (const d of ['script', 'style', 'worker', 'sharedworker', 'serviceworker', 'audioworklet', 'paintworklet', 'xslt', 'manifest', 'json', 'report', 'something-new']) expect(mayBe(d)).toBeUndefined();
    for (const d of ['', 'image', 'audio', 'video', 'font']) expect(mayBe(d)).toBe('data');
    for (const d of ['document', 'iframe', 'embed', 'object']) expect(mayBe(d)).toBe('page');
  });

  it('can’t run, opens as a file, and keeps its name', () => {
    const sent = (type: string, more: Record<string, string> = {}) => new Response('x', { headers: { 'content-type': type, 'content-security-policy': "script-src *", 'service-worker-allowed': '/', 'clear-site-data': '"storage"', link: '</x.js>; rel=preload; as=script', ...more } });
    const js = asData(sent('application/javascript'), 'data').headers;
    expect(js.get('content-type')).toContain('text/plain');
    expect([js.get('content-security-policy'), js.get('x-content-type-options')]).toEqual([expect.stringMatching(/^sandbox;/), 'nosniff']);
    for (const gone of ['service-worker-allowed', 'clear-site-data', 'link']) expect(js.has(gone)).toBe(false);
    expect(asData(sent('image/png'), 'data').headers.get('content-type')).toBe('image/png');
    expect(asData(sent('text/html'), 'page').headers.get('content-disposition')).toBe('attachment');
    expect(asData(sent('text/html', { 'content-disposition': 'inline; filename="a.html"' }), 'page').headers.get('content-disposition')).toBe('attachment; filename="a.html"');
    expect(asData(new Response('<script>1</script>', { status: 500, headers: { 'content-type': 'text/html' } }), 'page').headers.get('content-type')).toContain('text/plain');
  });
});
