import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { canClone } from '../src/workspaces/clone-tree.js';
import { statUnder } from '../src/workspaces/index-stat.js';

/**
 * BLG-1061: instant copies on Windows, where a Dev Drive (ReFS) block-clones. What can be checked
 * off Windows: which drives are asked, that each is asked once, and that a file's stat is written
 * down the way Git for Windows reads it. The copy itself is Windows' own (tested there).
 */

describe('canClone on Windows', () => {
  it('asks a drive once whether a copy there takes no space, and never across drives', async () => {
    const asked: string[] = [];
    const probe = async (dir: string) => (asked.push(dir), dir.toLowerCase().startsWith('d:'));
    expect(await canClone('D:\\code\\game', 'D:\\.beluga\\workspaces\\game-1a2b', 'win32', probe)).toEqual({ ok: true });
    expect(await canClone('d:\\code\\other', 'D:\\.beluga\\workspaces\\other-9f9f', 'win32', probe)).toEqual({ ok: true });
    expect(asked).toEqual(['D:\\.beluga\\workspaces\\game-1a2b']);
    expect(await canClone('E:\\code\\game', 'E:\\.beluga\\workspaces\\game-1a2b', 'win32', probe)).toEqual({ ok: false, why: 'its drive can’t make instant copies (a Dev Drive can)' });
    expect(await canClone('F:\\code\\game', 'C:\\Users\\k\\.beluga\\workspaces', 'win32', probe)).toEqual({ ok: false, why: 'the project is on another drive than its worktrees' });
    expect(asked).toEqual(['D:\\.beluga\\workspaces\\game-1a2b', 'E:\\.beluga\\workspaces\\game-1a2b']);
  });
});

describe('statUnder on Windows', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it('writes a file’s stat down as Git for Windows reads it: its creation time as ctime, no inode, device or owner', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'win-stat-'));
    dirs.push(dir);
    writeFileSync(path.join(dir, 'a.cs'), 'class A {}\n');
    const st = statSync(path.join(dir, 'a.cs'), { bigint: true });
    expect(statUnder(dir, 'win32')('a.cs')).toEqual({ size: st.size, mtimeNs: st.mtimeNs, ctimeNs: st.birthtimeNs, ino: 0n, dev: 0n, uid: 0n, gid: 0n, kind: 'file' });
    expect(statUnder(dir, 'darwin')('a.cs')).toMatchObject({ ctimeNs: st.ctimeNs, ino: st.ino, dev: st.dev });
    expect(statUnder(dir, 'win32')('missing')).toBeUndefined();
  });
});
