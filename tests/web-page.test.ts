import { mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { keepWelcomed, keepWindow, pageWith, readWindow } from '../src/daemon/web-page.js';
import { zipSends } from '../src/daemon/web.js';
import { cleanSeed, windowSeed } from '../src/shared/window-seed.js';
import { waitFor } from './helpers.js';

const PREFS = 'beluga.prefs.v1';
const DONE = 'beluga.onboarding.v1';
const script = readFileSync(new URL('../packages/mac/public/web-start.js', import.meta.url), 'utf8');

/** Open the page in a browser with this storage, as the computer's window is now. */
function open(storage: Map<string, string>, window: Record<string, string>): void {
  const html = pageWith('<html><head></head></html>', { version: '1', window });
  const block = /id="beluga-web">(.*?)<\/script>/s.exec(html)![1]!;
  class Socket {}
  runInNewContext(script, {
    document: { getElementById: () => ({ textContent: block }) },
    localStorage: { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => void storage.set(k, v), removeItem: (k: string) => void storage.delete(k) },
    location: { protocol: 'https:', host: 'x' },
    WebSocket: Socket,
  });
}
const prefs = (storage: Map<string, string>): unknown => JSON.parse(storage.get(PREFS)!);

describe('a browser takes the computer’s window choices', () => {
  it('follows them until one is changed in the browser, and never shows a welcome done there', () => {
    const storage = new Map([[DONE, '{"how":"started"}']]);
    open(storage, { [PREFS]: '{"accent":"teal","textSize":13}', [DONE]: '{"version":"1","at":1,"how":"finished"}' });
    expect(prefs(storage)).toEqual({ accent: 'teal', textSize: 13 });
    expect(storage.get(DONE)).toContain('finished');
    // Changed here: the text size. On the computer: both.
    storage.set(PREFS, '{"accent":"teal","textSize":16,"sidebar":false}');
    open(storage, { [PREFS]: '{"accent":"rose","textSize":12}' });
    expect(prefs(storage)).toEqual({ accent: 'rose', textSize: 16, sidebar: false });
  });

  it('sends only known keys, without what belongs to one screen', () => {
    const kept: Record<string, string> = { [PREFS]: '{"accent":"teal","sidebarWidth":300}', 'beluga.dictation-history.v1': 'words' };
    expect(windowSeed((k) => kept[k] ?? null)).toEqual({ [PREFS]: '{"accent":"teal"}' });
    expect(cleanSeed({ ...kept, other: 'x', [DONE]: 3 })).toEqual({ [PREFS]: kept[PREFS] });
  });

  it('a welcome done in a browser is done for the next one, and changes nothing else', () => {
    const file = path.join(mkdtempSync(path.join(os.tmpdir(), 'web-window-')), 'web-window.json');
    keepWindow({ [PREFS]: '{"accent":"teal"}', [DONE]: '{"how":"started"}' }, file);
    keepWelcomed('skipped', file, 5);
    expect(readWindow(file)[PREFS]).toBe('{"accent":"teal"}');
    expect(JSON.parse(readWindow(file)[DONE]!)).toMatchObject({ how: 'skipped', at: 5 });
    keepWelcomed('finished', file, 9);
    expect(readWindow(file)[DONE]).toContain('"at":5');
  });

  it('can’t be ended early by a value in it', () => {
    const html = pageWith('<head></head>', { version: '1', window: { [DONE]: '</script><script>alert(1)</script>$&' } });
    expect(html.match(/<script/g)).toHaveLength(1);
    expect((JSON.parse(/id="beluga-web">(.*?)<\/script>/s.exec(html)![1]!) as { window: Record<string, string> }).window[DONE]).toBe('</script><script>alert(1)</script>$&');
  });
});

it('long socket messages go zipped, and every message keeps its place', async () => {
  const sent: Array<string | Buffer> = [];
  const ws = { OPEN: 1, readyState: 1, send: (d: unknown) => void sent.push(d as string | Buffer) };
  zipSends(ws as never, 10);
  const said = ['a', 'b'.repeat(200_000), 'c', 'd'.repeat(20), 'e'];
  for (const text of said) ws.send(text);
  await waitFor(() => sent.length === said.length);
  expect(sent.map((d) => (typeof d === 'string' ? d : gunzipSync(d).toString()))).toEqual(said);
  expect(sent.map((d) => typeof d === 'string')).toEqual([true, false, true, false, true]);
});
