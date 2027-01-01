import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { windowCss } from '../src/plugins/files.js';
import { readManifest } from '../src/plugins/manifest.js';
import type { PluginsState } from '../src/plugins/model.js';
import { plugins as command } from '../src/cli/plugins.js';
import { Plugins, projectNamed } from '../src/plugins/plugins.js';
import { pluginToolsFor } from '../src/plugins/tools.js';
import { readZip, underMarker } from '../src/plugins/unzip.js';

/** Plugins (docs/plugins.md): what is read from strangers, what you agreed to, and a reload. */

interface Item {
  readonly name: string;
  readonly text?: string;
  readonly mode?: number;
  /** The size the zip says it unpacks to, when it lies. */
  readonly says?: number;
}

/** A zip as any tool writes one. */
function zip(items: readonly Item[]): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let at = 0;
  for (const it of items) {
    const name = Buffer.from(it.name);
    const data = Buffer.from(it.text ?? '');
    const packed = deflateRawSync(data);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(8, 8);
    head.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(crc32(data), 16);
    entry.writeUInt32LE(packed.length, 20);
    entry.writeUInt32LE(it.says ?? data.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(((it.mode ?? 0o100644) << 16) >>> 0, 38);
    entry.writeUInt32LE(at, 42);
    locals.push(head, name, packed);
    central.push(entry, name);
    at += 30 + name.length + packed.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(items.length, 10);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...locals, ...central, end]);
}

const manifest = (more: object = {}): string => JSON.stringify({ id: 'board', name: 'Board', ...more });

let root: string;
let shown: PluginsState;
let plugins: Plugins;
const folder = (name: string, files: Readonly<Record<string, string>>): string => {
  const dir = path.join(root, name);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), text);
  }
  return dir;
};
const make = (more: Partial<ConstructorParameters<typeof Plugins>[0]> = {}): Plugins => new Plugins({ home: path.join(root, 'home'), mine: path.join(root, 'mine'), show: (s) => (shown = s), project: (id) => (id === 'p1' ? { id, name: 'p1', root: path.join(root, 'project') } : undefined), ...more });

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-plugins-')));
  plugins = make();
});
afterEach(() => {
  plugins.stop();
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe('a plugin’s zip', () => {
  it.each([
    ['a path above the folder', { name: '../evil.js', text: 'x' }],
    ['a whole path', { name: '/etc/evil', text: 'x' }],
    ['a Windows path', { name: 'a\\..\\..\\evil', text: 'x' }],
    ['a link', { name: 'link', text: '/etc/passwd', mode: 0o120777 }],
    ['the same file twice, in another case', { name: 'BELUGA-plugin.json', text: 'x' }],
    ['a file bigger than it says', { name: 'bomb', text: 'x'.repeat(5000), says: 10 }],
  ])('refuses %s', (_what, bad) => {
    expect(() => readZip(zip([{ name: 'beluga-plugin.json', text: manifest() }, bad]))).toThrow();
  });

  it('stops at the limits before it unpacks', () => {
    expect(() => readZip(zip([{ name: 'a', text: 'x'.repeat(2000) }]), { files: 10, bytes: 1000 })).toThrow(/too big/);
  });

  it('is found in the one folder a GitHub zip has', () => {
    const files = underMarker(readZip(zip([{ name: 'board-main/' }, { name: 'board-main/beluga-plugin.json', text: manifest() }, { name: '__MACOSX/x', text: '' }])), 'beluga-plugin.json');
    expect(files?.map((f) => f.path)).toEqual(['beluga-plugin.json']);
  });
});

describe('a manifest', () => {
  it('says what is wrong in words, and refuses paths out of the folder', () => {
    const bad = readManifest(manifest({ styles: ['../../x.css'], sidebar: { places: [{ id: 'a', label: 'A', screen: 'nope' }] } }));
    expect(bad.ok).toBe(false);
    expect(readManifest(manifest({ sidebar: { places: [{ id: 'a', label: 'A', screen: 'nope' }] } }))).toMatchObject({ ok: false, problems: [expect.stringContaining('nope')] });
    expect(readManifest(manifest({ api: 99 }))).toMatchObject({ ok: false, problems: [expect.stringContaining('newer Beluga')] });
    expect(readManifest(manifest({ network: ['http://example.com'] })).ok).toBe(false);
  });
});

it('a style sheet for the window reaches nothing outside the plugin', () => {
  const dir = folder('css', { 'a.css': '@import "https://x.test/a.css"; a{background:url(dot.svg)} c{background:url("//x.test/spy")}', 'dot.svg': '<svg/>' });
  const { css, left } = windowCss(dir, 'a.css');
  expect(css).not.toContain('x.test');
  expect(css).toContain('data:image/svg+xml');
  expect(left).toHaveLength(2);
  writeFileSync(path.join(dir, 'b.css'), 'a{background:url(https://x.test/open');
  expect(() => windowCss(dir, 'b.css')).toThrow();
  // An escaped name is the same name to a browser, so none is taken (but a character by its number is).
  for (const bad of ['a{background:u\\rl("https://x.test/a")}', '@im\\port "https://x.test/a";', 'a{background:image-s\\et("https://x.test/a" 1x)}', 'a{background:url(x"); b{background:u\\72l(https://x.test/a)}']) {
    writeFileSync(path.join(dir, 'c.css'), bad);
    expect(() => windowCss(dir, 'c.css'), bad).toThrow(/backslash/);
  }
  writeFileSync(path.join(dir, 'd.css'), 'a::before{content:"\\2022"}');
  expect(windowCss(dir, 'd.css').left).toEqual([]);
});

describe('your plugins', () => {
  it('start off, serve their pages once you say yes, and ask again when a reload wants more', async () => {
    const dir = folder('board', { 'beluga-plugin.json': manifest({ screens: [{ id: 'main', title: 'Main', page: 'ui/main.html' }] }), 'ui/main.html': '<!doctype html><head></head><p>one', '.env': 'KEY=1' });
    await plugins.start();
    await plugins.add(dir);
    expect(shown.items[0]).toMatchObject({ id: 'board', status: 'off' });
    expect(shown.items[0]!.base).toBeUndefined();

    await plugins.allow('board', []);
    const { base } = shown.items[0]!;
    const page = await fetch(`${base}ui/main.html`);
    expect(await page.text()).toContain('beluga.js');
    expect(page.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect((await fetch(`${base}.env`)).status).toBe(404);
    expect((await fetch(`${base}..%2f..%2fhome%2fplugins.json`)).status).toBe(404);

    // The folder changes: a reload serves the new page at a new address, and the old one is gone.
    writeFileSync(path.join(dir, 'ui/main.html'), '<p>two');
    await plugins.reload('board');
    expect(await (await fetch(`${shown.items[0]!.base}ui/main.html`)).text()).toContain('two');
    expect((await fetch(`${base}ui/main.html`)).status).toBe(404);

    // It wants to run code in the window now: nothing of it shows until you agree, to exactly that.
    writeFileSync(path.join(dir, 'beluga-plugin.json'), manifest({ mod: 'mod.js' }));
    await plugins.reload('board');
    expect(shown.items[0]).toMatchObject({ status: 'asks', asks: ['mod'] });
    expect(shown.items[0]!.base).toBeUndefined();
    await expect(plugins.allow('board', [])).rejects.toThrow(/changed what it can do/);
    await plugins.allow('board', ['mod']);
    expect(shown.items[0]!.status).toBe('on');
    expect(Object.values(JSON.parse(readFileSync(path.join(root, 'home/window.json'), 'utf8')) as object)).toEqual([dir]);

    // Kept over a restart, and a broken manifest turns nothing else over.
    plugins.stop();
    writeFileSync(path.join(dir, 'beluga-plugin.json'), '{ nope');
    plugins = make();
    await plugins.start();
    expect(shown.items[0]).toMatchObject({ status: 'broken', problems: [expect.objectContaining({ from: 'beluga-plugin.json' })] });
    expect(JSON.parse(readFileSync(path.join(root, 'home/window.json'), 'utf8'))).toEqual({});
  });

  it.skipIf(process.platform === 'win32')('never serve a file a link leads out to', async () => {
    writeFileSync(path.join(root, 'outside.txt'), 'private');
    const dir = folder('board', { 'beluga-plugin.json': manifest() });
    symlinkSync(path.join(root, 'outside.txt'), path.join(dir, 'in.txt'));
    await plugins.start();
    await plugins.add(dir);
    await plugins.allow('board', []);
    expect((await fetch(`${shown.items[0]!.base}in.txt`)).status).toBe(404);
  });

  it('come from a zip too, and a newer zip takes the old one’s place, and waits for a yes of its own', async () => {
    const file = path.join(root, 'board.zip');
    writeFileSync(file, zip([{ name: 'b/beluga-plugin.json', text: manifest({ version: '1' }) }, { name: 'b/old.txt', text: 'old' }]));
    await plugins.start();
    await plugins.add(file);
    await plugins.allow('board', []);
    writeFileSync(file, zip([{ name: 'b/beluga-plugin.json', text: manifest({ version: '2' }) }]));
    expect(await plugins.add(file)).toEqual({ id: 'board', updated: true });
    expect(shown.items[0]).toMatchObject({ status: 'off', manifest: { version: '2' } });
    await plugins.allow('board', []);
    expect((await fetch(`${shown.items[0]!.base}old.txt`)).status).toBe(404);
  });

  it('come with one example, off, that you copy to change it: with what it kept, and in its place', async () => {
    const example = folder('app/notes', { 'beluga-plugin.json': manifest({ id: 'notes', name: 'Notes' }), 'ui/a.html': 'a' });
    plugins = make({ example });
    await plugins.start();
    expect(shown.items).toEqual([expect.objectContaining({ id: 'notes', status: 'off', source: 'example' })]);
    await expect(plugins.remove('notes')).rejects.toThrow(/comes with Beluga/);
    await plugins.allow('notes', []);
    plugins.store('notes', 'a', { text: 'mine' });

    const made = await plugins.copy('notes');
    expect(shown.items.map((p) => [p.id, p.name, p.status, p.source])).toEqual([['notes', 'Notes', 'off', 'example'], ['my-notes', 'My Notes', 'on', 'folder']]);
    expect(plugins.stored('my-notes')).toEqual({ a: { text: 'mine' } });
    expect(readFileSync(path.join(made.dir, 'AGENTS.md'), 'utf8')).toContain('beluga.storage');

    // A copy that is gone, with what you kept in it, is not written over by the next one.
    await plugins.remove('my-notes');
    rmSync(made.dir, { recursive: true });
    await plugins.allow('notes', []);
    expect((await plugins.copy('notes')).id).toBe('my-notes-2');
    expect(JSON.parse(readFileSync(path.join(root, 'home/data/my-notes/storage.json'), 'utf8'))).toEqual({ a: { text: 'mine' } });

    // An update moves the app: the example is on as before, read from where it is now.
    await plugins.allow('notes', []);
    plugins.stop();
    const moved = folder('app2/notes', { 'beluga-plugin.json': manifest({ id: 'notes', name: 'Notes', version: '2' }) });
    plugins = make({ example: moved });
    await plugins.start();
    expect(shown.items[0]).toMatchObject({ id: 'notes', dir: moved, status: 'on', manifest: { version: '2' } });
  });

  it('keep their data when they go, unless you say it goes too', async () => {
    const dir = folder('board', { 'beluga-plugin.json': manifest() });
    await plugins.start();
    await plugins.add(dir);
    await plugins.allow('board', []);
    plugins.store('board', 'a', 1);
    await plugins.remove('board');
    await plugins.add(dir);
    expect(plugins.kept('board')).toMatchObject({ keys: ['a'] });
    await plugins.remove('board', true);
    await plugins.add(dir);
    expect(plugins.kept('board')).toEqual({ bytes: 0, keys: [] });
  });

  it('run a program for a project on a free port, and stop it when they are turned off', async () => {
    mkdirSync(path.join(root, 'project'));
    const server = `require('http').createServer((q, r) => r.end(process.argv[2])).listen(process.argv[3], '127.0.0.1')`;
    const dir = folder('board', {
      'beluga-plugin.json': manifest({ programs: [{ id: 'web', command: [process.execPath, '${plugin}/server.cjs', '${project}', '${port}'] }, { id: 'bad', command: [process.execPath, '-e', 'console.error("no such thing"); process.exit(3)'], per: 'computer' }] }),
      'server.cjs': server,
    });
    await plugins.start();
    await plugins.add(dir);
    await expect(plugins.startProgram('board', 'web', 'p1')).rejects.toThrow(/off/);
    await plugins.allow('board', ['programs']);
    const url = await plugins.startProgram('board', 'web', 'p1');
    expect(await (await fetch(url)).text()).toBe(path.join(root, 'project'));
    expect(await plugins.startProgram('board', 'web', 'p1')).toBe(url);
    await expect(plugins.startProgram('board', 'bad')).rejects.toThrow(/exit code 3.*no such thing/);
    await plugins.turnOff('board');
    await expect.poll(() => fetch(url).then(() => 'up', () => 'down'), { timeout: 20_000 }).toBe('down');
  });

  it('start a program for an agent and a script, by the project’s name, and say why when they can’t', { timeout: 60_000 }, async () => {
    const projects = ['My Game', 'twin', 'Twin'].map((name, i) => ({ id: `p${i}`, name, root: path.join(root, `r${i}`) }));
    for (const p of projects) mkdirSync(p.root);
    const web = { id: 'web', command: [process.execPath, '${plugin}/server.cjs', '${port}'] };
    const dir = folder('board', { 'beluga-plugin.json': manifest({ programs: [web] }), 'server.cjs': `require('http').createServer((q, r) => r.end(process.cwd())).listen(process.argv[2], '127.0.0.1')` });
    plugins = make({ project: (which) => projectNamed(projects, which) });
    const tools = pluginToolsFor(plugins, 0);
    const typed = async (line: string, project?: string): Promise<{ exit: unknown; out: string; err: string }> => {
      const said = { out: '', err: '' };
      const book = { state: () => shown, start: (...a: Parameters<Plugins['startProgram']>) => plugins.startProgram(...a) } as unknown as Parameters<typeof command>[0];
      const exit = await command(book, 'start', line, { out: (t: string) => void (said.out += t), err: (t: string) => void (said.err += t) } as Parameters<typeof command>[3], project);
      return { exit, ...said };
    };
    await plugins.start();
    await plugins.add(dir);
    await expect(tools.start('board', undefined, 'my game')).rejects.toThrow(/is off/);
    await plugins.allow('board', ['programs']);

    const { exit, out } = await typed('board', 'my game');
    expect(exit).toBe(0);
    expect(realpathSync(await (await fetch(out.trim())).text())).toBe(projects[0]!.root);
    // It runs already: the same one answers, by name, by id and by folder.
    for (const which of ['My Game', 'p0', projects[0]!.root]) expect(await tools.start('board', 'web', which)).toContain(out.trim());
    expect(shown.items[0]!.programs).toHaveLength(1);

    expect(await typed('board web', 'nowhere')).toMatchObject({ exit: 1, out: '', err: expect.stringContaining('nowhere') });
    await expect(tools.start('board', undefined, 'twin')).rejects.toThrow(/2 projects/);
    await expect(tools.start('board')).rejects.toThrow(/say which/);
    await plugins.pause(true);
    expect(await typed('board', 'My Game')).toMatchObject({ exit: 1, err: expect.stringContaining('paused') });
    await plugins.pause(false);
    // It wants to do more, and has a second program that fails.
    writeFileSync(path.join(dir, 'beluga-plugin.json'), manifest({ programs: [web, { ...web, id: 'bad', command: [process.execPath, '-e', 'console.error("no such thing"); process.exit(3)'] }], mod: 'mod.js' }));
    await plugins.reload('board');
    await expect(tools.start('board', 'web', 'p0')).rejects.toThrow(/waits for a yes/);
    await plugins.allow('board', ['programs', 'mod']);
    await expect(tools.start('board', undefined, 'p0')).rejects.toThrow(/web, bad/);
    expect(await typed('board bad', 'p0')).toMatchObject({ exit: 1, out: '', err: expect.stringContaining('no such thing') });
  });

  it('bring back what ran after a reload, off and on, and a restart: not what was stopped, and one that fails is in nobody’s way', { timeout: 60_000 }, async () => {
    mkdirSync(path.join(root, 'project'));
    mkdirSync(path.join(root, 'second'));
    let tokens = 0;
    const line = { open: async () => ({ url: 'http://127.0.0.1:1/mcp', token: `t${++tokens}` }), closeTokens: () => undefined, drop: () => undefined, call: async () => undefined };
    const projects: Record<string, string> = { p1: 'project', p2: 'second' };
    const project = (id: string): { id: string; name: string; root: string } | undefined => (projects[id] ? { id, name: id, root: path.join(root, projects[id]) } : undefined);
    const web = { id: 'web', command: [process.execPath, '${plugin}/server.cjs', '${port}'] };
    const more = { permissions: ['beluga'], programs: [{ ...web, id: 'frail' }, web, { ...web, id: 'tool', per: 'computer' }] };
    const dir = folder('board', {
      'beluga-plugin.json': manifest(more),
      // Counts its starts, and fails where a file says so.
      'server.cjs': `const fs = require('fs'); const as = process.env.BELUGA_PROJECT || 'computer';
        fs.appendFileSync(__dirname + '/starts.txt', process.argv[2] + '\\n');
        if (fs.existsSync(__dirname + '/fail-' + process.argv[2])) { console.error('no luck'); process.exit(3); }
        require('http').createServer((q, r) => r.end(as + ' ' + process.env.BELUGA_MCP_TOKEN)).listen(process.argv[2], '127.0.0.1')`,
    });
    const now = (): string[] => shown.items[0]!.programs.map((p) => `${p.program} ${p.project ?? ''} ${p.state} ${p.url ?? ''}`).sort();
    const settled = async (want: readonly string[]): Promise<void> => void (await expect.poll(now, { timeout: 20_000 }).toEqual([...want].sort()));
    const startsOn = (port: string): number => readFileSync(path.join(dir, 'starts.txt'), 'utf8').split('\n').filter((l) => l === port).length;

    plugins = make({ line, project });
    await plugins.start();
    await plugins.add(dir);
    await plugins.allow('board', ['beluga', 'programs']);
    const frail = await plugins.startProgram('board', 'frail', 'p1');
    const one = await plugins.startProgram('board', 'web', 'p1');
    const two = await plugins.startProgram('board', 'web', 'p2');
    await plugins.startProgram('board', 'tool');
    plugins.stopProgram('board', 'tool');
    const all = [`frail p1 running ${frail}`, `web p1 running ${one}`, `web p2 running ${two}`];
    await settled(all);

    // Twice at once: one of each runs after it, on the port it had.
    await Promise.all([plugins.reload('board'), plugins.reload('board')]);
    await settled(all);

    // Off, and while it wants more than you said yes to: nothing runs. On again: all of it.
    await plugins.turnOff('board');
    await plugins.reload('board');
    await plugins.allow('board', ['beluga', 'programs']);
    await settled(all);
    writeFileSync(path.join(dir, 'beluga-plugin.json'), manifest({ ...more, mod: 'mod.js' }));
    await plugins.reload('board');
    expect(shown.items[0]).toMatchObject({ status: 'asks', programs: [] });
    await plugins.allow('board', ['beluga', 'programs', 'mod']);
    await settled(all);

    // Beluga quits; one fails from now on, and a project is gone when it opens again.
    plugins.stop();
    await expect.poll(() => Promise.all([frail, one, two].map((u) => fetch(u).then(() => 'up', () => 'down'))), { timeout: 20_000 }).toEqual(['down', 'down', 'down']);
    const port = new URL(frail).port;
    writeFileSync(path.join(dir, `fail-${port}`), '');
    const before = startsOn(port);
    delete projects.p2;
    plugins = make({ line, project });
    await plugins.start();
    expect(shown.items[0]!.programs).toEqual([]);
    const last = tokens;
    plugins.bringBack();
    await settled(['frail p1 failed ', `web p1 running ${one}`]);
    expect(shown.items[0]!.programs.find((p) => p.program === 'frail')!.error).toMatch(/no luck/);
    expect(startsOn(port)).toBe(before + 1);
    expect(await (await fetch(one)).text()).toMatch(new RegExp(`^p1 t(${last + 1}|${last + 2})$`));
  });
});
