import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FileServer, RefTable, allowed } from '../src/companion/files.js';
import { HandedFiles } from '../src/companion/handed.js';
import { OutputView } from '../src/companion/protocol.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'beluga-files-'));
  dirs.push(root);
  const project = path.join(root, 'project');
  const scratch = path.join(project, '.beluga', 'scratch');
  mkdirSync(path.join(project, 'src'), { recursive: true });
  mkdirSync(scratch, { recursive: true });
  writeFileSync(path.join(project, 'src', 'app.ts'), 'export const secret = 1;\n');
  writeFileSync(path.join(project, 'notes.md'), '# not an output\n');
  writeFileSync(path.join(scratch, 'run.log'), 'line one\ntoken=sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789\n');
  writeFileSync(path.join(scratch, 'shot.png'), Buffer.from('89504e470d0a1a0a', 'hex'));
  writeFileSync(path.join(project, '.env'), 'KEY=1\n');
  return { root, project, scratch };
}

let n = 0;
const refs = (): RefTable => new RefTable(() => `test${String(n++).padStart(6, '0')}`);

describe('refs', () => {
  it('hands out stable refs for outputs only', () => {
    const { project, scratch } = fixture();
    const table = refs();
    const log = table.output(path.join(scratch, 'run.log'), { cwd: project, size: 10, ts: 5 });
    expect(log && OutputView.parse(log)).toEqual(log);
    expect(log).toMatchObject({ name: 'run.log', kind: 'text', size: 10, ts: 5 });
    // The same path keeps its ref (views that didn't change hash the same).
    expect(table.refFor(path.join(scratch, 'run.log'), project)).toBe(log?.ref);
    // Source code, text inside the project outside the output folders, and secrets never get one.
    expect(table.refFor(path.join(project, 'src', 'app.ts'), project)).toBeUndefined();
    expect(table.refFor(path.join(project, 'notes.md'), project)).toBeUndefined();
    expect(table.refFor(path.join(project, '.env'), project)).toBeUndefined();
    expect(table.refFor('relative.png')).toBeUndefined();
    // Pictures anywhere.
    expect(table.output(path.join(project, 'src', 'logo.png'), { cwd: project })?.kind).toBe('image');
  });

  it('refuses a link that leads to a secret', () => {
    const { project, scratch } = fixture();
    symlinkSync(path.join(project, '.env'), path.join(scratch, 'env.log'));
    expect(allowed(path.join(scratch, 'env.log'), project)).toBe(false);
    expect(allowed(path.join(scratch, 'run.log'), project)).toBe(true);
  });
});

describe('the file server', () => {
  it('serves text with secrets redacted, full bytes, and thumbnails through the thumbnailer', async () => {
    const { root, project, scratch } = fixture();
    const table = refs();
    const made: string[] = [];
    const server = new FileServer({
      refs: table,
      thumbsDir: path.join(root, 'thumbs'),
      thumbnail: async (src, dest) => {
        made.push(src);
        copyFileSync(src, dest);
      },
    });
    const log = table.refFor(path.join(scratch, 'run.log'), project)!;
    const text = await server.piece(log, 'text', 0);
    expect(text.eof).toBe(true);
    expect(text.mime).toBe('text/plain');
    const words = Buffer.from(text.b64, 'base64').toString('utf8');
    expect(words).toContain('line one');
    expect(words).not.toContain('sk-ant-api03');

    const shot = table.refFor(path.join(scratch, 'shot.png'), project)!;
    const full = await server.piece(shot, 'full', 0);
    expect(full).toMatchObject({ off: 0, eof: true, size: 8, mime: 'image/png' });
    const thumb = await server.piece(shot, 'thumb', 0);
    expect(thumb.mime).toBe('image/jpeg');
    await server.piece(shot, 'thumb', 0);
    // Made once, then cached.
    expect(made).toHaveLength(1);
    await expect(server.piece(log, 'thumb', 0)).rejects.toThrow(/pictures/);
    await expect(server.piece(shot, 'text', 0)).rejects.toThrow(/not text/);
    await expect(server.piece('out:nothing-here', 'full', 0)).rejects.toThrow(/no longer offered/);
  });

  it('never sends a text output raw: only redacted, as text', async () => {
    const { project, scratch } = fixture();
    const table = refs();
    const server = new FileServer({ refs: table, thumbsDir: path.join(project, 'thumbs') });
    writeFileSync(path.join(scratch, 'run.log'), 'token=ghp_abcdefghijklmnopqrstuvwxyz0123456789\n');
    const ref = table.refFor(path.join(scratch, 'run.log'), project)!;
    await expect(server.piece(ref, 'full', 0)).rejects.toThrow(/redacted/);
    const text = Buffer.from((await server.piece(ref, 'text', 0)).b64, 'base64').toString('utf8');
    expect(text).not.toContain('ghp_abcdefghijklmnopqrstuvwxyz0123456789');
  });

  it('checks again when fetched: a file that became a link to a secret is refused', async () => {
    const { project, scratch } = fixture();
    const table = refs();
    const server = new FileServer({ refs: table, thumbsDir: path.join(project, 'thumbs') });
    const p = path.join(scratch, 'later.log');
    writeFileSync(p, 'fine');
    const ref = table.refFor(p, project)!;
    rmSync(p);
    symlinkSync(path.join(project, '.env'), p);
    await expect(server.piece(ref, 'text', 0)).rejects.toThrow(/can't be opened/);
  });
});
describe('a file your agent gave you (B22-133)', () => {
  const given = () => {
    const f = fixture();
    const exe = path.join(f.project, 'builds', 'My Game.exe');
    mkdirSync(path.dirname(exe), { recursive: true });
    writeFileSync(exe, Buffer.from('4d5a900003000000ff', 'hex'));
    const table = refs();
    return { ...f, exe, table, server: new FileServer({ refs: table, thumbsDir: path.join(f.root, 'thumbs') }) };
  };

  it('goes whole and under its own name whatever its type; the same file not given stays here', async () => {
    const { project, exe, table, server } = given();
    expect(table.output(exe, { cwd: project })).toBeUndefined();
    const out = table.output(exe, { cwd: project, size: 9, handed: 'file' })!;
    expect(OutputView.parse(out)).toMatchObject({ name: 'My Game.exe', kind: 'file', size: 9, handed: true });
    expect(Buffer.from((await server.piece(out.ref, 'full', 0)).b64, 'base64').toString('hex')).toBe('4d5a900003000000ff');
  });

  it('never a secret, by its name, its folder or where it leads; text only redacted, even of an unknown type', async () => {
    const { root, project, exe, table, server } = given();
    const files = new HandedFiles(path.join(root, 'handed.json'));
    mkdirSync(path.join(project, '.git'));
    writeFileSync(path.join(project, '.git', 'config'), 'x');
    symlinkSync(path.join(project, '.env'), path.join(project, 'settings.bin'));
    for (const no of ['.env', path.join('.git', 'config'), 'settings.bin']) await expect(files.give('ws:w1', path.join(project, no)), no).rejects.toThrow(/never goes to a phone/);
    await expect(files.give('ws:w1', project)).rejects.toThrow(/folder/);
    // Claude Code's own folder never goes; a worktree it keeps in there is a project like any other.
    expect(table.refFor(path.join(root, '.claude', 'projects', 'chat.jsonl'), undefined, true)).toBeUndefined();
    expect(table.refFor(path.join(root, '.claude', 'worktrees', 'a', 'game.exe'), undefined, true)).toBeDefined();
    expect(table.refFor(path.join(root, '.claude', 'worktrees', 'a', '.claude', 'x.json'), undefined, true)).toBeUndefined();

    const ini = path.join(project, 'setup.ini');
    writeFileSync(ini, 'token=ghp_abcdefghijklmnopqrstuvwxyz0123456789\n');
    expect((await files.give('ws:w1', ini)).text).toBe(true);
    const ref = table.output(ini, { handed: 'text' })!.ref;
    await expect(server.piece(ref, 'full', 0)).rejects.toThrow(/redacted/);
    expect(Buffer.from((await server.piece(ref, 'text', 0)).b64, 'base64').toString()).not.toContain('ghp_');

    // Given as a program, then replaced: looked at again when it's fetched.
    const was = table.output(exe, { handed: 'file' })!.ref;
    writeFileSync(exe, 'token=ghp_abcdefghijklmnopqrstuvwxyz0123456789\n');
    await expect(server.piece(was, 'full', 0)).rejects.toThrow(/redacted/);
    rmSync(exe);
    symlinkSync(path.join(project, '.env'), exe);
    await expect(server.piece(was, 'full', 0)).rejects.toThrow(/can't be opened/);
  });

  it('is an output of its own conversation alone, once, and still there after a restart', async () => {
    const { root, exe, scratch } = given();
    const at = path.join(root, 'handed.json');
    const files = new HandedFiles(at);
    await files.give('ws:w1', exe);
    await files.give('ws:w1', exe);
    const shot = { path: path.join(scratch, 'shot.png'), ts: 1 };
    const again = new HandedFiles(at);
    expect(again.with('ws:w1', [{ path: exe, ts: 2 }, shot])).toEqual([{ path: exe, size: 9, ts: expect.any(Number), handed: 'file' }, shot]);
    expect(again.with('ws:w2', [shot])).toEqual([shot]);
  });
});
