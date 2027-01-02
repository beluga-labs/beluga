import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { webBuildOf } from '../src/daemon/web-build.js';

/** What the start page's site holds (scripts/publish-start-page.mjs, docs/web.md "Publishing the start page"). */

interface Publisher {
  addBuild(out: string, webRoot: string, version: string): Promise<{ build: string; list: { files: { path: string; url: string; start: boolean }[] } }>;
  prune(out: string, page: readonly string[], keep: number): string[];
}
const script = (): Promise<Publisher> => import('../scripts/publish-start-page.mjs' as string) as Promise<Publisher>;

const made: string[] = [];
afterEach(() => made.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));
const folder = (files: Record<string, string>): string => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-start-page-'));
  made.push(dir);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), text);
  }
  return dir;
};
/** A built web page whose code is `assets/main-<hash>.js`. */
const web = (hash: string, more: Record<string, string> = {}): string =>
  folder({
    'index.html': `<html><head><script src="/web-start.js"></script><script type="module" src="/assets/main-${hash}.js"></script></head></html>`,
    'web-start.js': 'start()\n',
    [`assets/main-${hash}.js`]: `main ${hash}`,
    'assets/shared-aaaaaaaa.js': 'shared',
    'pdfjs/wasm/reader.wasm': 'wasm',
    'companion/index.html': '<html><head></head></html>',
    'companion/_expo/[id]-cccccccc.js': 'id',
    'call.html': 'a window of the desktop app',
    'sw.js': 'the port’s own',
    ...more,
  });
const has = (out: string, url: string): boolean => {
  try {
    return readFileSync(path.join(out, url)).length > 0;
  } catch {
    return false;
  }
};

describe('the start page’s site', () => {
  it('names a build by what the page is made of, the same on every system', () => {
    const build = webBuildOf(web('11111111'));
    expect(build).toMatch(/^[0-9a-f]{16}$/);
    expect(webBuildOf(web('11111111', { 'web-start.js': 'start()\r\n', 'assets/main-11111111.js.map': '{}', 'call.html': 'another' }))).toBe(build);
    expect(webBuildOf(web('11111111', { 'web-start.js': 'start(1)\n' }))).not.toBe(build);
    expect(webBuildOf(web('22222222'))).not.toBe(build);
    expect(webBuildOf(folder({}))).toBeUndefined();
  });

  it('lists what the page can ask for and nothing else, and sends its small files to the build’s own folder', async () => {
    const { addBuild } = await script();
    const out = folder({});
    const { build, list } = await addBuild(out, web('11111111'), '3.17.0');
    const at = Object.fromEntries(list.files.map((f) => [f.path, f]));
    expect(Object.keys(at).sort()).toEqual(['/', '/assets/main-11111111.js', '/assets/shared-aaaaaaaa.js', '/companion/', '/companion/_expo/[id]-cccccccc.js', '/pdfjs/wasm/reader.wasm', '/web-start.js']);
    expect(at['/web-start.js']).toMatchObject({ url: `/v/${build}/web-start.js`, start: true });
    expect(at['/assets/shared-aaaaaaaa.js']).toMatchObject({ url: '/assets/shared-aaaaaaaa.js', start: false });
    const page = readFileSync(path.join(out, at['/']!.url), 'utf8');
    expect(page).toContain(`<script src="/v/${build}/web-start.js">`);
    expect(page.indexOf('/link.js')).toBeLessThan(page.indexOf('web-start.js'));
  });

  it('drops old versions with what only they need, and keeps all that a kept one needs', async () => {
    const { addBuild, prune } = await script();
    const out = folder({ 'index.html': 'page', 'left.txt': 'by someone' });
    const old = await addBuild(out, web('11111111'), '3.9.0');
    const kept = await addBuild(out, web('22222222'), '3.10.0');
    prune(out, ['index.html'], 1);
    for (const f of kept.list.files) expect(has(out, f.url), f.url).toBe(true);
    for (const url of ['v/3.9.0.json', `v/${old.build}/files.json`, 'assets/main-11111111.js', 'left.txt']) expect(has(out, url), url).toBe(false);
    expect(has(out, 'index.html')).toBe(true);
  });

  it('refuses another content under an address that never changes', async () => {
    const { addBuild } = await script();
    const out = folder({});
    await addBuild(out, web('11111111'), '3.17.0');
    await expect(addBuild(out, web('22222222', { 'assets/shared-aaaaaaaa.js': 'changed' }), '3.18.0')).rejects.toThrow('/assets/shared-aaaaaaaa.js');
    await expect(addBuild(out, web('33333333'), '3.17.0')).rejects.toThrow('raise the version');
  });
});
