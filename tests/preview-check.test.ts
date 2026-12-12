import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { type CheckDeps, checkPreview } from '../src/preview/check.js';
import type { PreviewResult } from '../src/shared/preview/opened.js';
import { previewAddress } from '../packages/mac/src/components/preview/draw-check.js';
import { runToolSuites } from '../src/agent/run-tools.js';
import { ViewShelf } from '../src/agent/view-tools.js';
import { CAPS, COMPUTER_CAPS } from '../src/ipc/protocol.js';
import { ClientRegistry } from '../src/daemon/clients.js';
import type { AgentRunInput, RoomBridge } from '../src/agent/types.js';

/**
 * Your agent checks a preview before it shows it (BLG-1269): built here, drawn off screen in the
 * Mac window, and told whether it draws, why not, and where its picture is.
 */

const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-check-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** A 1×1 PNG. */
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
const built: PreviewResult = { ok: true, id: 'a'.repeat(32), url: `http://127.0.0.1:47791/p/${'a'.repeat(32)}/?v=1`, kind: 'component', version: 1, props: { title: 'Hi' }, component: { name: 'Card', exports: ['Card'], props: [], framework: 'react' } };
const deps = (over: Partial<CheckDeps> = {}): CheckDeps => ({ open: async () => built, pictures: dir, ...over });

describe('checking a preview before showing it', () => {
  it('says plainly when the block doesn’t read', async () => {
    expect(await checkPreview('not a file', deps())).toMatchObject({ ok: false, text: expect.stringContaining('first line must be') });
  });

  it('passes on why it can’t build, with the details, and the way out', async () => {
    const out = await checkPreview('src/Card.tsx', deps({ open: async () => ({ ok: false, kind: 'missing-import', title: 'Card.tsx imports a file that isn’t there', detail: 'x', forClaude: 'could not find ./Nope' }) }));
    expect(out.ok).toBe(false);
    expect(out.text).toContain('could not find ./Nope');
    expect(out.text).toContain('show a screenshot instead');
  });

  it('draws it with the props it was built with, and keeps its picture to look at', async () => {
    let asked: unknown;
    const out = await checkPreview('```beluga-preview\nsrc/Card.tsx\nprops: {"title": "Hi"}\n```', deps({ draw: async (f) => ((asked = f), { drawn: true, height: 180, png: PNG }) }));
    expect(asked).toEqual({ url: built.ok ? built.url : '', props: { title: 'Hi' } });
    expect(out.ok).toBe(true);
    expect(out.text).toContain('It draws (180 px tall)');
    const picture = path.join(dir, 'check-Card.png');
    expect(out.text).toContain(picture);
    expect(readFileSync(picture).subarray(1, 4).toString()).toBe('PNG');
  });

  it('says why it stopped while drawing, in the words the chat would use', async () => {
    const out = await checkPreview('src/Card.tsx', deps({ draw: async () => ({ drawn: false, error: { message: 'useProject outside ProjectProvider' } }) }));
    expect(out.ok).toBe(false);
    expect(out.text).toContain('Card needs to sit inside ProjectProvider');
  });

  it('tells an empty drawing and one that never drew from one that works', async () => {
    expect(await checkPreview('src/Card.tsx', deps({ draw: async () => ({ drawn: true, height: 40 }) }))).toMatchObject({ ok: false, text: expect.stringContaining('nothing visible') });
    expect(await checkPreview('src/Card.tsx', deps({ draw: async () => ({ drawn: false, timedOut: true }) }))).toMatchObject({ ok: false, text: expect.stringContaining('never drew in time') });
  });

  it('with no window to draw it, says it builds and that the rest isn’t known', async () => {
    expect((await checkPreview('src/Card.tsx', deps())).text).toContain('No Beluga window is open');
    expect((await checkPreview('src/Card.tsx', deps({ draw: () => Promise.reject(new Error('No screen can drawPreview right now')) }))).text).toContain('no Beluga window could draw it');
  });
});

describe('who may draw one', () => {
  it('the window draws only previews of this computer’s preview server', () => {
    expect(previewAddress(`http://127.0.0.1:47791/p/${'b'.repeat(32)}/`)).toBeDefined();
    for (const bad of ['https://example.com/p/x/', `http://127.0.0.1:47791/other/`, 'file:///etc/hosts', `http://evil.test/p/${'b'.repeat(32)}/`, 42]) expect(previewAddress(bad)).toBeUndefined();
  });

  it('only this Mac’s own daemon asks: one of your other computers can’t', () => {
    expect(CAPS).toContain('drawPreview');
    expect(COMPUTER_CAPS).not.toContain('drawPreview');
  });

  it('only the Mac app draws one, never a browser that was used more lately', () => {
    const clients = new ClientRegistry();
    const mac = clients.add({ kind: 'mac', version: '1', caps: ['drawPreview', 'notify'], send: () => undefined });
    clients.add({ kind: 'web', version: '1', caps: ['drawPreview', 'notify'], send: () => undefined });
    expect(clients.pickKind('drawPreview', 'mac')?.id).toBe(mac.id);
    expect(new ClientRegistry().pickKind('drawPreview', 'mac')).toBeUndefined();
  });

  it('runs get the tool only with Live previews on (their input carries it)', () => {
    const bridge = {} as RoomBridge;
    const base = { prompt: '', channel: 'c', from: 'me' } as unknown as AgentRunInput;
    expect(Object.keys(runToolSuites(base, bridge, new ViewShelf(), dir))).not.toContain('beluga_preview');
    expect(Object.keys(runToolSuites({ ...base, previewTools: { check: async () => ({ ok: true, text: '' }) } }, bridge, new ViewShelf(), dir))).toContain('beluga_preview');
  });
});
